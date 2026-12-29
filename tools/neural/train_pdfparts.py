"""Trains the PDF part network (40-128-64-1, sigmoid): for every candidate part the matcher puts on a drawn page, the
chance that it is a real part of the circuit in that pose. Data: the candidates written by tests/pdf/pdf_nn.ts with
PNN_DUMP on the training pages (random circuits and the even catalogue pages, clean and with title blocks, tables,
balloons and the like), and by tests/pdf/screenshot.ts with SHOT_DUMP on pictures of other random circuits and the same
catalogue pages (light, dark and soft screenshots). One circuit in five is kept out of training (all its PDFs and
pictures) to choose the cut-off and to report.
usage: python3 train_pdfparts.py <out weights .ts> <report .json> <dump.tsv> [more dumps]"""
import os
import json, sys, zlib, numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import mlp
out_ts, out_rep, files = sys.argv[1], sys.argv[2], sys.argv[3:]
# A page gives thousands of candidates and only a few dozen real parts, so every real part is kept and the other
# candidates are sampled (1 in 3 'wrong': right place but other part or pose; 1 in 10 'extra': nothing there), each
# kept one counting for the ones it stands for (row weight = 1 / keep rate) in training and in the dropped counts.
KEEP = {'wrong': 1 / 3, 'extra': 1 / 10}
rs = np.random.default_rng(7)
G, Y, K, X, RW = [], [], [], [], []
for f in files:
    for ln in open(f):
        p = ln.rstrip('\n').split('\t')
        if len(p) < 4: continue
        y = int(p[1]); kr = 1.0 if y else KEEP.get(p[2], 1.0)
        if kr < 1 and rs.random() >= kr: continue
        G.append(p[0]); Y.append(y); K.append(p[2]); RW.append(1 / kr); X.append(np.array(p[3].split(','), dtype=np.float32))
X = np.array(X, dtype=np.float64); Y = np.array(Y, float)[:, None]; G = np.array(G); K = np.array(K); RW = np.array(RW)
page = np.array([g.split('|', 1)[1].rsplit(' ', 0)[0] for g in G])
val = np.array([zlib.crc32(g.encode()) % 5 == 0 for g in page])
tr = ~val
log = lambda *a: print(*a, flush=True)
log('rows kept', len(X), 'standing for', int(RW.sum()), 'positives', int(Y.sum()), 'train', int(tr.sum()), 'valid', int(val.sum()))
mean, std, lo, hi = mlp.norm_stats(X[tr])
Xn = (X - mean) / std
pos = Y[:, 0] > 0.5
w = RW * np.where(pos, max(1.0, RW[tr][~pos[tr]].sum() / max(1, pos[tr].sum()) / 4), 1.0)   # positives count 1/4 of the negatives in total
L = mlp.train(Xn[tr], Y[tr], [128, 64], 'sigmoid', epochs=60, lr=2e-3, sw=w[tr], Xv=Xn[val], Yv=Y[val], log=log)
# the exported (int8) network is the one measured
tmp = '/tmp/_pdfparts.json'
doc, Lq = mlp.export(tmp, 'pdfparts', L, mean, std, lo, hi, 'sigmoid', {})
_, p = mlp.forward(Lq, Xn, 'sigmoid'); p = p[:, 0]
def stats(m, cut):
    P = p[m]; y = pos[m]
    return {'rows': int(m.sum()), 'parts': int(y.sum()), 'partsDropped': int((y & (P < cut)).sum()), 'othersDropped': int(RW[m][~y & (P < cut)].sum()), 'others': int(RW[m][~y].sum()),
            'auc': auc(P, y)}
def auc(P, y):
    o = np.argsort(P); r = np.empty(len(P)); r[o] = np.arange(1, len(P) + 1); npos = y.sum(); nneg = len(y) - npos
    return round(float((r[y].sum() - npos * (npos + 1) / 2) / max(1, npos * nneg)), 4)
# cut-off: the highest one that drops at most 0.5 % of the real parts kept out of training
cut = float(os.environ.get('PDFNET_CUT', '0.01'))   # default 0.01: chosen end to end on cluttered held-out pages (see sim-0.8 README); the search below can only raise it
for c in [0.001, 0.002, 0.003, 0.005, 0.01, 0.02, 0.03, 0.05, 0.08, 0.1, 0.15, 0.2, 0.25, 0.3]:
    s = stats(val, c)
    if s['partsDropped'] <= 0.005 * s['parts']: cut = c
shot = np.array([g.startswith('shot') for g in G])
cutTable = {str(c): {k: (lambda st: [st['partsDropped'], st['parts'], st['othersDropped'], st['others']])(stats(val & mm, c)) for k, mm in (('pdf', ~shot), ('pictures', shot))} for c in [0.001, 0.003, 0.01, 0.03, 0.1]}   # valid: [parts dropped, parts, others dropped, others]
rep = {'cut': cut, 'cutTable': cutTable, 'train': stats(tr, cut), 'valid': stats(val, cut), 'validPdf': stats(val & ~shot, cut), 'validPictures': stats(val & shot, cut), 'nodes': doc['nodes'], 'weights': doc['weights'],
       'byKindValid': {k: {'n': int((val & (K == k)).sum()), 'meanP': round(float(p[val & (K == k)].mean()), 3) if (val & (K == k)).any() else None} for k in ['right', 'twin', 'wrong', 'extra']}}
log(json.dumps(rep, indent=1))
doc['meta'] = {'cut': cut, 'weight': 0.3, 'inputs': 40, 'trainedOn': os.environ.get('PDFNET_TRAINED_ON', 'random circuits + even catalogue pages, clean drawings only, as PDFs and as screenshots'), 'valid': rep['valid']}
json.dump(rep, open(out_rep, 'w'), indent=1)
open(out_ts, 'w').write('// Trained weights of the PDF part network (written by tools/neural/train_pdfparts.py; do not edit by hand).\n'
                        '// 40 inputs (see app/src/pdfimport/partnet.ts), int8 weights with one scale per row.\nexport const PDF_NET: any = ' + json.dumps(doc) + ';\n')
