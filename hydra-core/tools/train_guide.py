"""Train the hydra-core step guide (M5): 14 features -> log10(good first step / diffsol's own first step).
Dense 14-128-128-64-1 tanh network (about 27,000 weights), Adam, L2, early stop on held-out goldens.
usage: python3 train_guide.py guide_data.json out_weights.json [holdout: even|none]"""
import json, sys
import numpy as np

d = json.load(open(sys.argv[1])); rows = np.array(d['rows'], float)
gid = rows[:, 0].astype(int); X = rows[:, 1:15]; h_est = rows[:, 15]; h_good = rows[:, 16]
y = np.log10(np.maximum(h_good, 1e-12) / np.maximum(h_est, 1e-12)).reshape(-1, 1)
hold = sys.argv[3] if len(sys.argv) > 3 else 'even'
te = (gid % 2 == 0) if hold == 'even' else np.zeros(len(gid), bool)
tr = ~te
mean = X[tr].mean(0); std = X[tr].std(0); std[std < 1e-9] = 1.0
Z = (X - mean) / std
rng = np.random.default_rng(7)
sizes = [14, 128, 128, 64, 1]
W = [rng.normal(0, 1 / np.sqrt(a), (b, a)) for a, b in zip(sizes[:-1], sizes[1:])]; B = [np.zeros(b) for b in sizes[1:]]
def fwd(Zb):
    acts = [Zb]
    for k in range(len(W)):
        z = acts[-1] @ W[k].T + B[k]
        acts.append(np.tanh(z) if k < len(W) - 1 else z)
    return acts
mW = [np.zeros_like(w) for w in W]; vW = [np.zeros_like(w) for w in W]; mB = [np.zeros_like(b) for b in B]; vB = [np.zeros_like(b) for b in B]
lr, l2, best, best_state, wait = 1e-3, 1e-3, 1e9, None, 0
def loss(idx): a = fwd(Z[idx]); return float(np.mean((a[-1] - y[idx]) ** 2))
for ep in range(1, 6001):
    idx = np.where(tr)[0]; a = fwd(Z[idx]); g = 2 * (a[-1] - y[idx]) / len(idx)
    for k in reversed(range(len(W))):
        gW = g.T @ a[k] + l2 * W[k]; gB = g.sum(0)
        if k > 0: g = (g @ W[k]) * (1 - a[k] ** 2)
        for P, G, m, v in ((W, gW, mW, vW), (B, gB, mB, vB)):
            m[k] = 0.9 * m[k] + 0.1 * G; v[k] = 0.999 * v[k] + 0.001 * G * G
            P[k] -= lr * (m[k] / (1 - 0.9 ** ep)) / (np.sqrt(v[k] / (1 - 0.999 ** ep)) + 1e-8)
    if ep % 50 == 0:
        val = loss(np.where(te)[0]) if te.any() else loss(np.where(tr)[0])
        if val < best - 1e-5: best, best_state, wait = val, ([w.copy() for w in W], [b.copy() for b in B], ep), 0
        else:
            wait += 1
            if wait > 20: break
W, B, best_ep = best_state
base_tr = float(np.mean(y[tr] ** 2)); base_te = float(np.mean(y[te] ** 2)) if te.any() else float('nan')
out = {'version': 'm5-1', 'share': 0.5, 'mean': mean.tolist(), 'std': std.tolist(), 'lo': X[tr].min(0).tolist(), 'hi': X[tr].max(0).tolist(),
       'layers': [{'w': w.tolist(), 'b': b.tolist()} for w, b in zip(W, B)]}
json.dump(out, open(sys.argv[2], 'w'))
nw = sum(w.size + b.size for w, b in zip(W, B))
print(json.dumps({'rows': int(len(y)), 'train': int(tr.sum()), 'heldOut': int(te.sum()), 'weights': nw, 'bestEpoch': best_ep,
                  'mse_train': loss(np.where(tr)[0]), 'mse_train_if_predict_0': base_tr,
                  'mse_heldout': loss(np.where(te)[0]) if te.any() else None, 'mse_heldout_if_predict_0': base_te}))
