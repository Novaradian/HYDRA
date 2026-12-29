// PDF and screenshot import: a small neural network that judges each part the matcher thinks it sees on a page.
// For every candidate (a part placed on a closed shape of the drawing) it reads 40 numbers: how well the lines fit,
// the part's size against the page's drawing scale, words written inside it, whether pipes leave it at its
// connections, whether it sits in a grid of equal boxes (a table), how far it is from the circuit's middle, and how it
// ranks against the other parts that fit the same shape. It answers the chance that the candidate is a real part of
// the circuit in that pose. The matcher then ranks with it and drops candidates the network is sure are not parts
// (title blocks, tables, balloons, stamps, logos). Trained offline by tools/neural/train_pdfparts.py on HYDRA's own
// circuits and catalogue pages drawn with and without that clutter. Dec 28: it also learns from your corrections in the
// import review and on the imported sheet (neural/learning.ts pdfReview / pdfCheckSheets), through the learning gate.
import { Mlp, type NetDoc } from '../neural/mlp';
import { PDF_NET } from './partnet_weights';
import type { Vec, Seg, Grid } from './vec';
import { inBB, grow, nearest, bbArea } from './vec';
import type { Anchor } from './shapes';
import type { Cand } from './match';

export const PDFNET_IN = 40;
const ATYPES = ['rect', 'circle', 'diamond', 'u', 'loop', 'tri', 'arc'];
const TAG = /^\d{1,2}[A-Z]{1,2}\d{1,3}$/;

/** on by default; the import dialog has a switch for it (kept for the session) */
export const pdfNet = { on: true, tables: true, net: undefined as Mlp | null | undefined, cut: 0.1, weight: 0.3, /** the last page it judged (live map) */ last: null as null | { at: number; candidates: number; dropped: number; kept?: number } };
export function pdfNetOf(): Mlp | null {
  if (pdfNet.net === undefined) { const d = PDF_NET as NetDoc | null; pdfNet.net = d && d.layers ? new Mlp(d) : null; if (d?.meta) { pdfNet.cut = d.meta.cut ?? pdfNet.cut; pdfNet.weight = d.meta.weight ?? pdfNet.weight; } }
  return pdfNet.on ? pdfNet.net : null;
}

export type Ctx = { v: Vec; grid: Grid<Seg>; anchors: Anchor[]; sMed: number; ext: number; inkBB: number[]; medW: number; pts: number[][]; pg: Grid<number>; step: number; apply: (m: number[], x: number, y: number) => number[] };

/** the 40 inputs for every candidate (scored with F, and Ft where F >= 0.75). They are read before the page's drawing
 *  scale is chosen, so the network's answers can steer that choice away from tables and balloons. */
export function features(pool: Cand[], c: Ctx): Float64Array[] {
  const { v, grid, anchors, sMed, ext, inkBB, pts, pg, step, apply } = c;
  // candidates per shape: rank and gap to the best one there
  const byA = new Map<number, Cand[]>(); pool.forEach(p => { const l = byA.get(p.anchor) || byA.set(p.anchor, []).get(p.anchor)!; l.push(p); });
  const val = (p: Cand) => p.F + 0.6 * (p.Ft || 0); byA.forEach(l => l.sort((a, b) => val(b) - val(a)));
  // equal shapes lined up edge to edge: table cells
  const gridness = new Map<number, number>();
  const cellsOf = (ai: number) => { if (gridness.has(ai)) return gridness.get(ai)!; const A = anchors[ai]; let n = 0;
    for (const B of anchors) { if (B === A || B.type !== A.type) continue; if (Math.abs(B.w - A.w) > 0.12 * A.w || Math.abs(B.h - A.h) > 0.12 * A.h) continue;
      const dx = Math.abs(B.cx - A.cx), dy = Math.abs(B.cy - A.cy); if ((dy < 0.1 * A.h && Math.abs(dx - A.w) < 0.15 * A.w) || (dx < 0.1 * A.w && Math.abs(dy - A.h) < 0.15 * A.h)) n++; }
    gridness.set(ai, n); return n; };
  const tagTexts = v.texts.filter(t => TAG.test(t.s.trim()));
  const iw = Math.max(1e-6, inkBB[2] - inkBB[0]), ih = Math.max(1e-6, inkBB[3] - inkBB[1]);
  return pool.map(p => {
    const x = new Float64Array(PDFNET_IN); const t = p.t, s = p.s, tol = s; const A = anchors[p.anchor];
    x[0] = p.F; x[1] = p.cov; x[2] = p.prec; x[3] = p.Ft || 0; x[4] = p.F >= 0.75 ? 1 : 0;
    x[5] = Math.log(s / sMed); x[6] = Math.log(p.k || 1);
    const ai = ATYPES.indexOf(A?.type || 'rect'); if (ai >= 0) x[7 + ai] = 1;
    const ports = t.geom.ports; x[14] = Math.min(8, ports.length) / 8;
    let on = 0; for (const pt of ports) { const r = pt.dir * Math.PI / 180; const q = apply(p.m, pt.x + Math.cos(r) * 3, pt.y + Math.sin(r) * 3); if (nearest(grid, q[0], q[1], tol * 2) < tol * 1.5) on++; }
    x[15] = ports.length ? on / ports.length : 0;
    const box = p.box, core = p.core;
    let nIn = 0, nWord = 0; for (const tx of v.texts) { const cx = tx.x + tx.w / 2, cy = tx.y - tx.h / 2; if (!inBB(grow(box, 0.5 * s), cx, cy)) continue; nIn++; const w = tx.s.trim(); if (w.length >= 3 && !TAG.test(w)) nWord++; }
    x[16] = Math.min(5, nIn) / 5; x[17] = Math.min(5, nWord) / 5;
    let dTag = 30; for (const tx of tagTexts) { const cx = tx.x + tx.w / 2, cy = tx.y - tx.h / 2; const d = Math.hypot(Math.max(box[0] - cx, 0, cx - box[2]), Math.max(box[1] - cy, 0, cy - box[3])) / s; if (d < dTag) dTag = d; }
    x[18] = dTag < 8 ? 1 : 0; x[19] = dTag / 30;
    // ink in the part's box against the part's own ink, and line widths there against the page's
    let nP = 0; const ws: number[] = []; for (const i of pg.query(box)) { const q = pts[i]; if (inBB(box, q[0], q[1])) nP++; }
    grid.each(box, sg => { if (inBB(box, (sg.a[0] + sg.b[0]) / 2, (sg.a[1] + sg.b[1]) / 2)) ws.push(sg.w); });
    x[20] = Math.min(4, nP * step / Math.max(1e-6, t.ink * s));
    ws.sort((a, b) => a - b); const mw = ws.length ? ws[ws.length >> 1] : c.medW; x[21] = Math.max(-2, Math.min(2, Math.log(Math.max(1e-3, mw) / Math.max(1e-3, c.medW))));
    const same = byA.get(p.anchor) || [p]; const rank = same.indexOf(p);
    x[22] = Math.log1p(same.length); x[23] = Math.min(5, Math.max(0, rank)) / 5; x[24] = Math.min(1, val(same[0]) - val(p));
    x[25] = Math.min(6, cellsOf(p.anchor)) / 6;
    // lines that leave the box (pipes) and lines that run past it (frames, table rules)
    const gb = grow(box, 2 * tol); let leave = 0, pass = 0;
    grid.each(gb, sg => { const ia = inBB(box, sg.a[0], sg.a[1]), ib = inBB(box, sg.b[0], sg.b[1]); const oa = !inBB(gb, sg.a[0], sg.a[1]), ob = !inBB(gb, sg.b[0], sg.b[1]);
      if ((ia && ob) || (ib && oa)) leave++; else if (oa && ob) { const L = Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]); if (L > 1.5 * Math.max(box[2] - box[0], box[3] - box[1])) pass++; } });
    x[26] = Math.min(10, leave) / 10; x[27] = Math.min(6, pass) / 6;
    const cx = (core[0] + core[2]) / 2, cy = (core[1] + core[3]) / 2;
    x[28] = (cx - inkBB[0]) / iw; x[29] = (cy - inkBB[1]) / ih;
    x[30] = Math.min(cx - inkBB[0], inkBB[2] - cx, cy - inkBB[1], inkBB[3] - cy) / ext;
    x[31] = Math.log(Math.max(1e-3, s) * 100 / Math.max(1e-3, ext));
    x[32] = Math.log(Math.max(1e-3, t.ink));
    const cls = t.geom.kind === 'conn' ? 0 : t.geom.cls === 'cylinder' ? 1 : t.geom.kind === 'valve' || t.geom.cls === 'valve' ? 2 : /pump|motor/.test(t.geom.cls) ? 3 : 4; x[33 + Math.min(cls, 3)] = cls <= 3 ? 1 : 0;
    x[37] = t.domain === 'electrical' || t.domain === 'electric' ? 1 : 0;
    let dsh = 0; for (const sg of t.segs) if (sg.dash) dsh++; x[38] = t.segs.length ? dsh / t.segs.length : 0;
    // how far the part reaches beyond the shape it was found on (a valve's springs and leads, a pump's shaft)
    x[39] = Math.max(-1, Math.min(3, Math.log(Math.max(1e-6, bbArea(box)) / Math.max(1e-6, bbArea(A ? A.box : core)))));
    return x;
  });
}
