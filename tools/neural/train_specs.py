"""Spec-field network (44-320-160-1): is a number typed into a part's field plausible for that kind of part?
Trained from every number field of the 598 parts: values spread around the part's own default are plausible; values off
by a unit slip (x1000, x100000 bar/Pa, x1e6 m3/cm3 ...), zero or negative where the field cannot be, or outside the
field's limits are not. Fields measured in angle, temperature or percent are left to their limits (no network)."""
import json, sys, zlib, numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import mlp
src, out = sys.argv[1], sys.argv[2]
rows = [r for r in json.load(open(src + '/spec_fields.json')) if r['qty'] not in ('angle', 'temperature', 'percent') and r['def'] > 0]
QN = ['pressure', 'flow', 'force', 'length', 'volume', 'area', 'speed', 'displacement', 'rotation', 'power', 'torque', 'viscosity', 'density', 'time', 'voltage', 'current', 'mass', 'none']
GROUPS = [('pump', 'pump pumpmotor source vacuum compressor vacpump'), ('motor', 'motor rotary drive'), ('cylinder', 'cylinder intensifier'), ('valve', 'valve logic shutoff cartridge'),
          ('pressure', 'pressure regulator'), ('flow', 'flow nozzle'), ('check', 'check'), ('accumulator', 'accumulator receiver charging'),
          ('conditioning', 'filter cooler heater dryer lubricator frl compensator thermal'), ('tank', 'tank silencer exhaust'), ('line', 'connection'), ('sensor', 'gauge sensor switch'), ('electrical', 'fuse coil breaker overload')]
GI = {c: i for i, (_, cs) in enumerate(GROUPS) for c in cs.split()}
SIG = dict(pressure=.35, flow=.45, force=.7, length=.45, volume=.6, area=.5, speed=.5, displacement=.5, rotation=.3, power=.5, torque=.6, viscosity=.3, density=.1, time=.6, voltage=.3, current=.5, mass=.7, none=.6)
STRICT2 = {'pressure', 'rotation', 'density', 'viscosity', 'voltage'}
NF = 44
def feat(r, v):
    x = np.zeros(NF); q = r['qty'] if r['qty'] in QN else 'none'; x[QN.index(q)] = 1
    x[18 + GI.get(r['cls'], 13)] = 1
    x[32 + {'hydraulic': 0, 'pneumatic': 1, 'electrical': 2}.get(r['domain'], 0)] = 1
    av = max(abs(v), 1e-30); d = r['def']
    lr = np.clip(np.log10(av / d), -8, 8); x[35] = lr; x[36] = abs(lr); x[37] = np.clip(np.log10(av), -12, 12) / 4; x[38] = np.log10(d) / 4
    mn, mx = r['min'], r['max']
    if mn is not None and mn > 0: x[39] = np.clip(np.log10(av / mn), -8, 8); x[41] = 1
    if mx is not None and mx > 0: x[40] = np.clip(np.log10(mx / av), -8, 8); x[42] = 1
    x[43] = 1 if v > 0 else (0 if v == 0 else -1)
    return x
def sample(r, rng, n_pos=24, n_neg=24):
    X, Y = [], []; q = r['qty'] if r['qty'] in QN else 'none'; d = r['def']; mn, mx = r['min'], r['max']
    for k in range(n_pos):
        v = d if k < 4 else d * 10 ** rng.normal(0, SIG[q])
        if mn is not None and mn > 0: v = max(v, mn)
        if mx is not None and mx > 0: v = min(v, mx)
        X.append(feat(r, v)); Y.append(1)
    facs = [3, -3, 4, -4, 5, -5, 6, -6] + ([2, -2] if q in STRICT2 else [])
    for k in range(n_neg):
        c = rng.random()
        if c < 0.75: v = d * 10 ** (rng.choice(facs) + rng.normal(0, 0.08))
        elif c < 0.85: v = 0.0 if q != 'force' and q != 'torque' else d * 10 ** rng.choice([4, 5, 6])
        elif c < 0.9 and q not in ('force', 'torque'): v = -d * 10 ** rng.normal(0, 0.3)
        elif mx is not None and mx > 0 and c < 0.95: v = mx * 10 ** (0.3 + rng.random())
        elif mn is not None and mn > 0: v = mn / 10 ** (0.3 + rng.random())
        else: v = d * 10.0 ** float(rng.choice(facs))
        X.append(feat(r, v)); Y.append(0)
    return X, Y
rng = np.random.default_rng(7)
part = np.array([zlib.crc32(r['ref'].encode()) % 5 == 0 for r in rows])  # held-out parts
X, Y, T = [], [], []
for r, te in zip(rows, part):
    x, y = sample(r, rng); X += x; Y += y; T += [te] * len(y)
X = np.array(X); Y = np.array(Y, float)[:, None]; T = np.array(T)
mean, std, lo, hi = mlp.norm_stats(X[~T]); Xn = (X - mean) / std
L = mlp.train(Xn[~T], Y[~T], [320, 160], 'sigmoid', epochs=40, lr=2e-3, Xv=Xn[T], Yv=Y[T])
doc, Lq = mlp.export(out + '/weights_specs.json', 'specs', L, mean, std, lo, hi, 'sigmoid', {'qtys': QN, 'groups': [g for g, _ in GROUPS], 'flagBelow': 0.5})
_, p = mlp.forward(Lq, Xn, 'sigmoid'); p = p[:, 0]
acc = lambda m: round(float(((p[m] > 0.5) == (Y[m, 0] > 0.5)).mean()), 4)
# every default must read as plausible (no false alarm on a part as it comes)
Xd = (np.array([feat(r, r['def']) for r in rows]) - mean) / std; _, pd = mlp.forward(Lq, Xd, 'sigmoid'); pd = pd[:, 0]
# unit slips caught on held-out parts: x1000 and /1000
def caught(fac):
    m = [r for r, te in zip(rows, part) if te]; Xs = (np.array([feat(r, r['def'] * fac) for r in m]) - mean) / std; _, ps = mlp.forward(Lq, Xs, 'sigmoid'); return round(float((ps[:, 0] < 0.5).mean()), 4)
rep = {'fields': len(rows), 'heldOutFields': int(part.sum()), 'trainAccuracy': acc(~T), 'heldOutAccuracy': acc(T),
       'defaultsFlagged': int((pd < 0.5).sum()), 'defaultsFlaggedList': [rows[i]['ref'] + ' ' + rows[i]['key'] for i in np.flatnonzero(pd < 0.5)][:20],
       'heldOutCaught': {f'x{f:g}': caught(f) for f in (1e3, 1e-3, 1e5, 1e-5, 1e6, 1e-6, 2, 0.5)}, 'nodes': doc['nodes'], 'weights': doc['weights']}
print(json.dumps(rep, indent=1)); json.dump(rep, open(out + '/specs_report.json', 'w'), indent=1)
