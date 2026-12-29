"""Labels for the line networks from the rows written by tests/sim08/nn_data.ts.
flow direction label: the direction a line keeps over the next 0.1 s of raw flow (0 none, 1 forward, 2 backward):
  the mean raw flow over that window is above the dead band and at least 5 of 6 samples share its sign.
smoothing target: a centred Gaussian average (sigma 25 ms, +-75 ms) of the raw flow, as (target - raw) / s."""
import json, numpy as np, sys

def load(d):
    meta = json.load(open(d + '/lines.json')); C = meta['cols']
    A = np.fromfile(d + '/lines.f32', dtype=np.float32).reshape(-1, C).astype(np.float64)
    return meta, A

def prep(d):
    meta, A = load(d); F, Sm = meta['flowF'], meta['smoothF']
    run, line, t, raw, sm, s = (A[:, i] for i in range(6))
    XF = A[:, 6:6 + F]; XS = A[:, 6 + F:6 + F + Sm]
    hyd = XF[:, 12] > 0.5; dead = np.where(hyd, 0.05 / 60000, 1.185 / 60000)
    yF = np.zeros(len(A), dtype=int); yS = np.zeros(len(A)); valid = np.zeros(len(A), bool)
    key = run * 1e6 + line
    order = np.lexsort((t, key)); ks = key[order]
    cuts = np.flatnonzero(np.diff(ks)) + 1; groups = np.split(order, cuts)
    for g in groups:
        tt, rr = t[g], raw[g]; dd = dead[g[0]]
        # future window (t, t+0.1]
        j = np.searchsorted(tt, tt + 0.1 + 1e-9, side='right')
        for i in range(len(g)):
            fut = rr[i + 1:j[i]]
            if len(fut) < 2: continue  # end of run: no label
            m = fut.mean()
            if abs(m) < dd: yF[g[i]] = 0
            else:
                frac = (np.sign(fut) == np.sign(m)).mean()
                yF[g[i]] = (1 if m > 0 else 2) if frac >= 5 / 6 - 1e-9 else 0
            valid[g[i]] = True
        # smoothing target
        lo = np.searchsorted(tt, tt - 0.075, side='left'); hi = np.searchsorted(tt, tt + 0.075, side='right')
        for i in range(len(g)):
            w = np.exp(-0.5 * ((tt[lo[i]:hi[i]] - tt[i]) / 0.025) ** 2); tg = (w * rr[lo[i]:hi[i]]).sum() / w.sum()
            yS[g[i]] = (tg - rr[i]) / s[g[i]]
    return dict(meta=meta, run=run.astype(int), line=line.astype(int), t=t, raw=raw, sm=sm, s=s, XF=XF, XS=XS, yF=yF, yS=yS, valid=valid, hyd=hyd, dead=dead)

if __name__ == '__main__':
    D = prep(sys.argv[1])
    np.savez_compressed(sys.argv[1] + '/lines_lab.npz', **{k: v for k, v in D.items() if k != 'meta'})
    print('rows', len(D['yF']), 'valid', D['valid'].sum(), 'labels', np.bincount(D['yF'][D['valid']]))
