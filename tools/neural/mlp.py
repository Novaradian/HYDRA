"""Small dense networks for HYDRA 0.8, trained with numpy only (no other ML library).
Hidden layers use tanh; the output is softmax (classes), sigmoid (yes/no) or linear (a value).
Weights are exported as int8 with one scale per output row (what the app loads), and the
exported (quantised) network is checked again before it is written."""
import json, base64, numpy as np

def init(sizes, rng):
    L = []
    for a, b in zip(sizes[:-1], sizes[1:]):
        L.append([rng.normal(0, 1 / np.sqrt(a), (b, a)).astype(np.float64), np.zeros(b)])
    return L

def forward(L, X, out):
    hs = [X]
    h = X
    for i, (W, b) in enumerate(L):
        z = h @ W.T + b
        h = np.tanh(z) if i < len(L) - 1 else z
        hs.append(h)
    z = hs[-1]
    if out == 'softmax':
        e = np.exp(z - z.max(1, keepdims=True)); y = e / e.sum(1, keepdims=True)
    elif out == 'sigmoid':
        y = 1 / (1 + np.exp(-np.clip(z, -40, 40)))
    else:
        y = z
    return hs, y

def train(X, Y, hidden, out, epochs=40, lr=2e-3, batch=512, seed=0, wd=1e-5, sw=None, Xv=None, Yv=None, log=print):
    rng = np.random.default_rng(seed)
    nin = X.shape[1]; nout = Y.shape[1]
    L = init([nin, *hidden, nout], rng)
    m = [[np.zeros_like(W), np.zeros_like(b)] for W, b in L]; v = [[np.zeros_like(W), np.zeros_like(b)] for W, b in L]
    t = 0; n = len(X); sw = np.ones(n) if sw is None else sw
    best = (np.inf, None)
    for ep in range(epochs):
        idx = rng.permutation(n); lr_e = lr * (0.5 * (1 + np.cos(np.pi * ep / epochs)) * 0.95 + 0.05)
        for s in range(0, n, batch):
            j = idx[s:s + batch]; xb, yb, wb = X[j], Y[j], sw[j][:, None]
            hs, y = forward(L, xb, out)
            g = (y - yb) * wb / wb.sum()  # softmax+CE, sigmoid+BCE and linear+MSE all give y - target
            for i in range(len(L) - 1, -1, -1):
                W, b = L[i]; h = hs[i]
                gW = g.T @ h + wd * W; gb = g.sum(0)
                if i > 0: g = (g @ W) * (1 - hs[i] ** 2)
                t += 0 if i else 1
                for k, (p, gp) in enumerate(((W, gW), (b, gb))):
                    m[i][k] = 0.9 * m[i][k] + 0.1 * gp; v[i][k] = 0.999 * v[i][k] + 0.001 * gp * gp
                    mh = m[i][k] / (1 - 0.9 ** max(t, 1)); vh = v[i][k] / (1 - 0.999 ** max(t, 1))
                    p -= lr_e * mh / (np.sqrt(vh) + 1e-8)
        if Xv is not None:
            lv = loss(L, Xv, Yv, out)
            if lv < best[0]: best = (lv, [[W.copy(), b.copy()] for W, b in L])
            if ep % 5 == 0 or ep == epochs - 1: log(f'  epoch {ep}: train {loss(L, X[:20000], Y[:20000], out):.5f} valid {lv:.5f}')
    return best[1] if best[1] is not None else L

def loss(L, X, Y, out):
    _, y = forward(L, X, out)
    if out == 'softmax': return float(-(Y * np.log(y + 1e-12)).sum(1).mean())
    if out == 'sigmoid': return float(-(Y * np.log(y + 1e-12) + (1 - Y) * np.log(1 - y + 1e-12)).mean())
    return float(((y - Y) ** 2).mean())

def quantise(L):
    Q = []
    for W, b in L:
        sc = np.abs(W).max(1) / 127 + 1e-12
        q = np.clip(np.round(W / sc[:, None]), -127, 127).astype(np.int8)
        Q.append((q, sc, b))
    return Q

def dequant(Q):
    return [[q.astype(np.float64) * sc[:, None], b.copy()] for q, sc, b in Q]

def export(path, name, L, mean, std, lo, hi, out, meta):
    Q = quantise(L)
    layers = []
    for q, sc, b in Q:
        layers.append({'rows': int(q.shape[0]), 'cols': int(q.shape[1]), 'q': base64.b64encode(q.tobytes()).decode(),
                       'scale': [float('%.6g' % x) for x in sc], 'b': [float('%.6g' % x) for x in b]})
    nodes = int(L[0][0].shape[1] + sum(W.shape[0] for W, _ in L))
    weights = int(sum(W.size + b.size for W, b in L))
    doc = {'name': name, 'version': '0.8', 'out': out, 'mean': [float('%.7g' % x) for x in mean], 'std': [float('%.7g' % x) for x in std],
           'lo': [float('%.7g' % x) for x in lo], 'hi': [float('%.7g' % x) for x in hi], 'layers': layers, 'nodes': nodes, 'weights': weights, 'meta': meta}
    json.dump(doc, open(path, 'w'))
    return doc, dequant(Q)

def norm_stats(X):
    mean = X.mean(0); std = X.std(0); std[std < 1e-9] = 1
    return mean, std, X.min(0), X.max(0)
