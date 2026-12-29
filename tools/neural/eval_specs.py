"""How often the spec-field network flags a value on held-out parts at plain design changes (x2, x10, x100).
usage: python3 eval_specs.py <datadir> <weightsdir>"""
import sys, json, zlib, base64, numpy as np
src = open(__file__.rsplit('/', 1)[0] + '/train_specs.py').read(); head = src[:src.index('rng = np.random.default_rng(7)')]
sys.argv = [sys.argv[0], sys.argv[1], sys.argv[2]]; exec(head)
w = json.load(open(sys.argv[2] + '/weights_specs.json'))
Ls = [[np.frombuffer(base64.b64decode(l['q']), np.int8).reshape(l['rows'], l['cols']).astype(float) * np.array(l['scale'])[:, None], np.array(l['b'])] for l in w['layers']]
mean, std = np.array(w['mean']), np.array(w['std'])
held = [r for r in rows if zlib.crc32(r['ref'].encode()) % 5 == 0]
def flag(rs, fac):
    X = (np.array([feat(r, r['def'] * fac) for r in rs]) - mean) / std; _, p = mlp.forward(Ls, X, 'sigmoid'); return p[:, 0] < 0.5
rep = {}
for f in (2, 0.5, 5, 0.2, 10, 0.1, 30, 1/30, 100, 0.01, 1000, 0.001):
    m = flag(held, f); byq = {}
    for r, b in zip(held, m): q = r['qty']; byq.setdefault(q, [0, 0]); byq[q][0] += int(b); byq[q][1] += 1
    rep[f'x{f:.3g}'] = {'flagged': round(float(m.mean()), 3), 'byQuantity': {q: f'{a}/{n}' for q, (a, n) in byq.items() if a}}
print(json.dumps(rep, indent=1)); json.dump(rep, open(sys.argv[2] + '/specs_eval.json', 'w'), indent=1)
