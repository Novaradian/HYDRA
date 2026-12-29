"""Trains the flow-direction (14-192-96-3) and readout-smoothing (18-128-64-1) networks and measures them against the
plain rules on circuits held out of training. Writes weights_flowdir.json, weights_smooth.json and lines_report.json."""
import json, sys, zlib, numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import mlp
d, out = sys.argv[1], sys.argv[2]
Z = np.load(d + '/lines_lab.npz'); meta = json.load(open(d + '/lines.json'))
runs = meta['runs']; rid = Z['run']
scen = np.array([r['id'] for r in runs]); eng = np.array([r['eng'] for r in runs])
test_ids = sorted({s for s in scen if zlib.crc32(s.split('~')[0].encode()) % 4 == 0})
is_test = np.isin(scen[rid], test_ids); v = Z['valid']
tr, te = v & ~is_test, v & is_test
rep = {'testCircuits': test_ids, 'rowsTrain': int(tr.sum()), 'rowsTest': int(te.sum())}
log = lambda *a: print(*a, flush=True)

# ---------------- flow direction ----------------
XF, yF, sm, dead = Z['XF'], Z['yF'], Z['sm'], Z['dead']
phys = np.where(np.abs(sm) < dead, 0, np.where(sm > 0, 1, 2))
mean, std, lo, hi = mlp.norm_stats(XF[tr])
X = (XF - mean) / std; Y = np.eye(3)[yF]
# weight: rows where physics shows an arrow matter (the network only hides arrows)
w = np.where(phys > 0, 1.0, 0.3)
log('flowdir: training on', tr.sum())
L = mlp.train(X[tr], Y[tr], [192, 96], 'softmax', epochs=30, lr=2e-3, sw=w[tr], Xv=X[te], Yv=Y[te], log=log)
doc, Lq = mlp.export(out + '/weights_flowdir.json', 'flowdir', L, mean, std, lo, hi, 'softmax', {'classes': ['none', 'forward', 'backward'], 'hideAbove': 0.6})
def gate(Lw, m):
    _, y = mlp.forward(Lw, X[m], 'softmax'); p = phys[m]; want = np.where(p == 1, 1, 2)
    hide = (p > 0) & (y[:, 0] > 0.6) & (y[:, 0] > y[np.arange(len(p)), want]); g = np.where(hide, 0, p)
    return g, hide
def score(shown, lab, m):
    e = eng[rid[m]]; res = {}
    for name, sel in (('all', np.ones(len(lab), bool)), ('classic', e == 'classic'), ('core', e == 'core')):
        a, l = shown[sel], lab[sel]
        res[name] = {'frames': int(sel.sum()), 'right': round(float((a == l).mean()), 4), 'wrongWay': round(float(((a > 0) & (l > 0) & (a != l)).mean()), 5),
                     'arrowButStops': round(float(((a > 0) & (l == 0)).mean()), 5), 'missedArrow': round(float(((a == 0) & (l > 0)).mean()), 5)}
    return res
for split, m in (('train', tr), ('test', te)):
    g, hide = gate(Lq, m); lab = yF[m]
    rep.setdefault('flowdir', {})[split] = {'physicsOnly': score(phys[m], lab, m), 'withNetwork': score(g, lab, m), 'hiddenShare': round(float(hide.mean()), 4)}
rep['flowdir']['nodes'] = doc['nodes']; rep['flowdir']['weights'] = doc['weights']
log(json.dumps(rep['flowdir']['test'], indent=1))

# ---------------- smoothing ----------------
XS, yS, s, raw = Z['XS'], Z['yS'], Z['s'], Z['raw']
mean, std, lo, hi = mlp.norm_stats(XS[tr]); X2 = (XS - mean) / std
log('smooth: training')
yC = np.clip(yS, -3, 3)
L2 = mlp.train(X2[tr], yC[tr][:, None], [128, 64], 'linear', epochs=30, lr=2e-3, Xv=X2[te], Yv=yC[te][:, None], log=log)
doc2, L2q = mlp.export(out + '/weights_smooth.json', 'smooth', L2, mean, std, lo, hi, 'linear', {'sigmaMs': 25, 'clip': 3})
for split, m in (('train', tr), ('test', te)):
    _, y = mlp.forward(L2q, X2[m], 'linear'); y = np.clip(y[:, 0], -3, 3)
    # errors in flow, as a share of the largest flow that line carries in its run
    key = rid * 100000 + Z['line']; qmax = {}
    for k, q in zip(key[m], np.abs(raw[m])): qmax[k] = max(qmax.get(k, 0), q)
    sc = s[m] / np.maximum(np.array([qmax[k] for k in key[m]]), dead[m] * 10)
    ema = (sm[m] - raw[m]) / s[m] * sc; tgt = yS[m] * sc; y = y * sc; e = eng[rid[m]]
    r = {}
    for name, sel in (('all', np.ones(len(tgt), bool)), ('classic', e == 'classic'), ('core', e == 'core')):
        rms = lambda z: round(float(np.sqrt(np.mean((z[sel] - tgt[sel]) ** 2))), 5)
        r[name] = {'rawRms': rms(np.zeros_like(tgt)), 'average50msRms': rms(ema), 'networkRms': rms(y), 'networkBetterThanAverage': round(float((np.abs(y - tgt) < np.abs(ema - tgt) - 1e-12)[sel].mean()), 3)}
    rep.setdefault('smooth', {})[split] = r
rep['smooth']['nodes'] = doc2['nodes']; rep['smooth']['weights'] = doc2['weights']
log(json.dumps(rep['smooth']['test'], indent=1))
json.dump(rep, open(out + '/lines_report.json', 'w'), indent=1)
