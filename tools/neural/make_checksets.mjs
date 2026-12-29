// Writes app/src/neural/checkset.ts: the shipped check rows of the networks that learn in use (neural/learning.ts).
// They come from circuits and pages kept out of training, so a learned update is judged on rows it never saw:
//   flowdir, smooth  tests/sim08/nn_measure.ts with CHECKOUT=<lines.json> (held-out circuits of train_lines.py, 4 copies
//                    each with part values scaled at random): 400 rows each, evenly spaced, and the arrow counts
//   pdfparts         tests/pdf/pdf_nn.ts with PNN_SET=held PNN_DUMP=<dump.tsv> (HYDRA's samples, the m01 press and the
//                    odd catalogue pages, clean and cluttered): every 2nd real part up to 260 and 360 other candidates,
//                    each standing for the candidates of its kind it was sampled from (row weight)
// The value check makes its check rows from the library itself (learning.ts specShipped).
// usage: node tools/neural/make_checksets.mjs <lines.json> <dump.tsv,dump2.tsv|-> <out .ts> [review fixture .json]
// The fixture (tests/sim08/nn_learn.ts) holds other candidates of the same pages that are not in the check set, to
// stand in for a user's review corrections.
import fs from 'node:fs';
const [linesF, dumpF, out, fixF] = process.argv.slice(2);
const pack = (rows, nx) => { const cols = rows.length ? rows[0].length : nx + 1; const A = new Float32Array(rows.length * cols); rows.forEach((r, i) => A.set(r, i * cols)); return { f: Buffer.from(A.buffer).toString('base64'), cols, nx, n: rows.length }; };
const L = JSON.parse(fs.readFileSync(linesF, 'utf8'));
const flow = pack(L.flowdir.rows.map(r => [...r.x, r.label, r.phys]), 14); flow.counts = L.flowdir.counts;
const smooth = pack(L.smooth.rows.map(r => [...r.x, r.tgt, r.raw, r.sm, r.s, r.qn]), 18);
let pdf = null;
if (dumpF && dumpF !== '-') {
  // every real part and every 7th other candidate (a page gives some 500 others per part)
  const pos = [], neg = []; let negSeen = 0;
  for (const f of dumpF.split(',')) { const txt = fs.readFileSync(f, 'utf8'); let i = 0;
    while (i < txt.length) { let j = txt.indexOf('\n', i); if (j < 0) j = txt.length; const ln = txt.slice(i, j); i = j + 1; const p = ln.split('\t'); if (p.length < 4) continue; const y = +p[1];
      if (!y && ++negSeen % 7) continue; const x = p[3].split(',').map(Number); if (x.length !== 40) continue; (y ? pos : neg).push(x); } }
  const pickIdx = (n, k) => n <= k ? Array.from({ length: n }, (_, i) => i) : Array.from({ length: k }, (_, i) => Math.floor(i * n / k));
  const ip = pickIdx(pos.length, 260), ineg = pickIdx(neg.length, 360); const wp = pos.length / ip.length, wn = 7 * neg.length / ineg.length;
  pdf = pack([...ip.map(i => [...pos[i], 1, wp]), ...ineg.map(i => [...neg[i], 0, wn])], 40);
  pdf.source = { parts: pos.length, others: negSeen };
  if (fixF) { const sp = new Set(ip), sn = new Set(ineg); const rest = (a, s, k) => { const r = a.filter((_, i) => !s.has(i)); return pickIdx(r.length, k).map(i => r[i]); };
    fs.writeFileSync(fixF, JSON.stringify({ note: 'PDF candidates of the held-out pages that are not in the shipped check set (tools/neural/make_checksets.mjs)', pos: rest(pos, sp, 60), neg: rest(neg, sn, 400) })); }
}
const src = '// Shipped check rows of the learning networks (written by tools/neural/make_checksets.mjs; do not edit by hand).\n'
  + '// Float32 rows, base64: features, then the answer, then extra numbers (see neural/learning.ts Row).\n'
  + 'export const CHECKSET: any = ' + JSON.stringify({ flowdir: flow, smooth, pdfparts: pdf, circuits: L.circuits }) + ';\n';
fs.writeFileSync(out, src); console.log('wrote', out, src.length, 'bytes', { flow: flow.n, smooth: smooth.n, pdf: pdf?.n, pdfSource: pdf?.source });
