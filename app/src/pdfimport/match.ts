// Find HYDRA parts in a drawn page: every closed shape on the page is tried against every part whose main shape
// looks the same, in all 8 turns and flips, and scored by how well the two drawings lie on top of each other.
import { type Vec, type Seg, segDist, segsOf, segGrid, samples, nearest, Grid, inBB, grow, bbOf, bbInter, bbArea } from './vec';
import { findShapes, frameSegs, anchorSize, type Anchor } from './shapes';
import { type Tpl, TPL_TOL } from './templates';
import { features, pdfNetOf, pdfNet } from './partnet';

export type Pose = { rot: number; mirror: boolean; s: number; k: number; m: number[] };  // m: template → page (2x3)
export type Cand = Pose & { t: Tpl; F: number; cov: number; prec: number; box: number[]; core: number[]; anchor: number; Ft?: number; key?: number; fx?: Float64Array; pn?: number; pnRaw?: number };
export type Found = Cand & { alts: Cand[]; check: boolean; owned: number[]; baseF?: number; baseFt?: number };
export type MatchOut = { found: Found[]; s: number; anchors: Anchor[]; segs: Seg[]; pts: number[][]; segIdx: number[]; owner: Int32Array; tol: number; step: number; unknown: Anchor[]; /** good fits the part network left out (Dec 28: a part you add there teaches it) */ nnDrop?: Cand[] };

// rotation/flip the way HYDRA places a part (flip first, then turn), as a 2x2 [a,b,c,d]: x' = a x + c y, y' = b x + d y
export function rotM(rot: number, mirror: boolean) { const f = mirror ? -1 : 1;
  switch (((rot % 360) + 360) % 360) { case 90: return [0, f, -1, 0]; case 180: return [-f, 0, 0, -1]; case 270: return [0, -f, 1, 0]; default: return [f, 0, 0, 1]; } }
export const apply = (m: number[], x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export function invert(m: number[]) { const det = m[0] * m[3] - m[1] * m[2]; const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det; return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])]; }
const POSES: [number, boolean][] = [[0, false], [90, false], [180, false], [270, false], [0, true], [90, true], [180, true], [270, true]];
const soft = (d: number, tol: number) => d <= tol ? 1 : d >= 2 * tol ? 0 : 2 - d / tol;
const boxOf = (m: number[], b: number[]) => bbOf([apply(m, b[0], b[1]), apply(m, b[2], b[1]), apply(m, b[2], b[3]), apply(m, b[0], b[3])]);

/** true when two or more lines run fully across the box each way (inside its edges): a block of table cells */
export function tableBlock(A: Anchor, grid: Grid<Seg>, eps: number) {
  const [x0, y0, x1, y1] = A.box; const w = x1 - x0, h = y1 - y0; if (w < 4 * eps || h < 4 * eps) return false;
  const hz = new Map<number, number[][]>(), vt = new Map<number, number[][]>(); const tol = Math.max(eps, 0.02 * Math.min(w, h));
  grid.each([x0 + tol, y0 + tol, x1 - tol, y1 - tol], s => { if (s.dash || s.curved || s.fill) return; const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
    if (Math.abs(dy) <= eps && Math.abs(dx) > eps) { const y = (s.a[1] + s.b[1]) / 2; if (y <= y0 + tol || y >= y1 - tol) return; const k = Math.round(y / tol); (hz.get(k) || hz.set(k, []).get(k)!).push([Math.min(s.a[0], s.b[0]), Math.max(s.a[0], s.b[0])]); }
    else if (Math.abs(dx) <= eps && Math.abs(dy) > eps) { const x = (s.a[0] + s.b[0]) / 2; if (x <= x0 + tol || x >= x1 - tol) return; const k = Math.round(x / tol); (vt.get(k) || vt.set(k, []).get(k)!).push([Math.min(s.a[1], s.b[1]), Math.max(s.a[1], s.b[1])]); } });
  const spans = (m: Map<number, number[][]>, a: number, b: number) => { let n = 0; for (const iv of m.values()) { iv.sort((p, q) => p[0] - q[0]); let reach = a; for (const [p, q] of iv) { if (p > reach + tol) break; if (q > reach) reach = q; }
    if (reach >= b - tol && iv[0][0] > a - 2 * tol && reach < b + 2 * tol) n++; } return n; };
  // table rules stop at the box's edges (a through-rod cylinder's rod runs on past them); two or more each way
  return spans(hz, x0, x1) >= 2 && spans(vt, y0, y1) >= 2;
}
export type MatchOpts = { tpls: Tpl[]; minF?: number; onProgress?: (f: number) => void; scale?: number; prefer?: string };

export function matchPage(v: Vec, o: MatchOpts): MatchOut {
  const T0 = Date.now(); const tm: any = {}; let nQuick = 0, nFull = 0;
  const ext = Math.max(v.bb[2] - v.bb[0], v.bb[3] - v.bb[1], 1);
  const eps = Math.max(0.15, ext / 2500);
  const segs0 = segsOf(v).filter(s => !s.fill || s.curved || Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) > 0.3);
  const fr = frameSegs(segs0, v, eps); const segs = segs0.filter((_, i) => !fr.has(i));
  const grid = segGrid(segs, Math.max(1, ext / 300));
  // a box cut right across by several lines in both directions is a block of table cells (title block, parts list), never a
  // part: valves are rows of boxes cut one way only. Skipping those blocks keeps tables from costing minutes.
  const anchors = findShapes(segs, v, { eps, minSide: Math.max(1, ext / 400), maxSide: ext / 3, maxRects: 40000 }).filter(A => A.type !== 'rect' || !pdfNet.tables || !tableBlock(A, grid, eps));
  const step = Math.max(0.12, ext / 3000); const segIdx: number[] = []; const pts = samples(segs, step, segIdx);
  const pg = new Grid<number>(Math.max(1, ext / 300)); pts.forEach((p, i) => pg.add(i, [p[0], p[1], p[0], p[1]]));
  const minF = o.minF ?? 0.62;

  // ---- 1. candidates ----
  const byType = new Map<string, Tpl[]>(); for (const t of o.tpls) if (t.primary) { const k = t.primary.type; (byType.get(k) || byType.set(k, []).get(k)!).push(t); }
  const cands: Cand[] = [];
  // how well part t, put on the page by m, lies on the drawing: share of the part's lines found on the page (cov) and share
  // of the page's lines inside the part's box that the part explains (prec)
  const score = (t: Tpl, m: number[], s: number, quick: boolean): { F: number; cov: number; prec: number } | null => {
    const tol = TPL_TOL * s; const T = quick ? t.quick : t.mid;
    let c = 0; for (const q of T) { const p = apply(m, q[0], q[1]); c += soft(nearest(grid, p[0], p[1], 2 * tol), tol); }
    const cov = c / T.length; if (cov < (quick ? 0.7 : 0.6)) return null;
    const box = grow(boxOf(m, t.bb), tol * 0.5); const inv = invert(m); const inside: number[] = [];
    pg.each(box, i => { const p = pts[i]; if (inBB(box, p[0], p[1])) inside.push(i); });
    const want = quick ? 40 : 400; const stride = Math.max(1, Math.floor(inside.length / want)); let n = 0, h = 0;
    for (let k = 0; k < inside.length; k += stride) { const p = pts[inside[k]]; n++; const q = apply(inv, p[0], p[1]); const d = nearest(t.grid, q[0], q[1], 2 * TPL_TOL); if (d > TPL_TOL && onPortEdge(t, q)) { n--; continue; } h += soft(d, TPL_TOL); }
    const prec = n ? h / n : 0; if (quick && prec < 0.5) return null;
    let F = cov + prec > 0 ? 2 * cov * prec / (cov + prec) : 0;
    if (!quick) { F *= contextFactor(t, m, s); F += letterBonus(t, m, s); }
    return { F, cov, prec };
  };
  // a part's free line ends (box corners, spring tips) should stop on the page too: when the page's lines run on past
  // most of them, the shape is part of something bigger (a title block, a frame, a longer valve)
  const contextFactor = (t: Tpl, m: number[], s: number) => { if (!t.ends.length) return 1; const tol = TPL_TOL * s; let on = 0;
    for (const e of t.ends) { const p1 = apply(m, e[0] + e[2] * 1.6, e[1] + e[3] * 1.6), p2 = apply(m, e[0] + e[2] * 3.2, e[1] + e[3] * 3.2);
      if (nearest(grid, p1[0], p1[1], tol) < tol * 0.6 && nearest(grid, p2[0], p2[1], tol) < tol * 0.6) on++; }
    const fr = on / t.ends.length; return fr <= 0.25 ? 1 : 1 - 0.6 * (fr - 0.25); };
  // letters drawn inside a part (M for an electric motor, P for a pressure switch) count when the page has text at all
  const letterBonus = (t: Tpl, m: number[], s: number) => { if (!t.letters.length || !v.texts.length) return 0; let b = 0;
    for (const L of t.letters) { const p = apply(m, L.x, L.y); b += v.texts.some(x => (x.s.trim() === L.s || v.raster && x.s === '?') && Math.hypot(Math.max(x.x - p[0], 0, p[0] - x.x - x.w), Math.max(x.y - x.h - p[1], 0, p[1] - x.y)) < 2.5 * s) ? 0.02 : -0.05; } return b; };
  // a shape with words written inside it is a table or title block cell, not a part
  const wordy = (core: number[]) => { const b = grow(core, -0.1 * Math.min(core[2] - core[0], core[3] - core[1])); return v.texts.some(x => x.s.trim().length >= 2 && !/^\d?[A-Z]\d?$/.test(x.s.trim()) && inBB(b, x.x + x.w / 2, x.y - x.h / 2)); };
  const tight = (c: Cand) => { const t = c.t, m = c.m, tol = 0.35 * c.s; let h = 0;
    for (const q of t.mid) { const p = apply(m, q[0], q[1]); h += soft(nearest(grid, p[0], p[1], 2 * tol), tol); } const cov = h / t.mid.length;
    const box = grow(c.box, tol); const inv = invert(m); const inside: number[] = []; pg.each(box, i => { const p = pts[i]; if (inBB(box, p[0], p[1])) inside.push(i); });
    const stride = Math.max(1, Math.floor(inside.length / 400)); let n = 0; h = 0;
    for (let k = 0; k < inside.length; k += stride) { const p = pts[inside[k]]; n++; const q = apply(inv, p[0], p[1]); const d = nearest(t.grid, q[0], q[1], 0.7); if (d > 0.35 && onPortEdge(t, q)) { n--; continue; } h += soft(d, 0.35); }
    const prec = n ? h / n : 0; let F = cov + prec > 0 ? 2 * cov * prec / (cov + prec) : 0;
    // dashed lines of the part should be dashed on the page (a filter's dashed line, a cooler's solid one)
    let dm = 0, dn = 0; for (const sg of t.segs) { if (sg.curved || sg.fill) continue; const mx = apply(m, (sg.a[0] + sg.b[0]) / 2, (sg.a[1] + sg.b[1]) / 2); let best: Seg | null = null, bd = tol * 2;
      grid.each([mx[0] - bd, mx[1] - bd, mx[0] + bd, mx[1] + bd], x => { const d = segDist(mx[0], mx[1], x.a, x.b).d; if (d < bd) { bd = d; best = x; } }); if (best) { dn++; if ((best as Seg).dash === sg.dash) dm++; } }
    if (dn) F *= 0.85 + 0.15 * dm / dn;
    // each connection's lead should be on the page
    const ports = t.geom.ports; if (ports.length) { let on = 0; for (const pt of ports) { const r = pt.dir * Math.PI / 180; const q = apply(m, pt.x - Math.cos(r) * 2, pt.y - Math.sin(r) * 2); if (nearest(grid, q[0], q[1], tol * 2) < tol * 1.5) on++; } F *= 0.8 + 0.2 * on / ports.length; }
    return F + letterBonus(t, m, c.s); };
  // page lines running along a side of the part where it has a connection are pipes, not unexplained ink
  const onPortEdge = (t: Tpl, q: number[]) => { const b = t.bb, e = t.pedge, w = 0.9;
    return (e[0] && q[0] < b[0] + w) || (e[1] && q[1] < b[1] + w) || (e[2] && q[0] > b[2] - w) || (e[3] && q[1] > b[3] - w); };
  // the network only judges doubtful shapes: a candidate whose lines fit its symbol this well and whose connections meet
// pipes (at least half of them, input 15) is never dropped or ranked down by it (it scored a pump, motor, relief valve and
// gauge near 0 on a plain sample drawing; see sim-0.8 README). Balloons, notes and table cells fit well but no pipe joins them.
// In a picture pipes are read less surely, so there any well-fitting shape is protected (the pipe test cost real parts).
const TRUST_FIT = 0.8;
const stretchable = (t: Tpl) => t.geom.cls === 'cylinder';
  anchors.forEach((A, ai) => {
    const list = byType.get(A.type === 'loop' ? 'loop' : A.type) || [];
    for (const t of list) { const P = t.primary!;
      for (const [rot, mirror] of POSES) {
        const r = rotM(rot, mirror); const swap = rot % 180 !== 0;
        const pw = swap ? P.h : P.w, ph = swap ? P.w : P.h;
        let s: number, k = 1;
        if (A.type === 'circle') s = A.r! / P.r!;
        else { const sw = A.w / pw, sh = A.h / ph;
          if (A.type === 'arc' || A.type === 'tri') { s = Math.max(A.w, A.h) / Math.max(pw, ph); if (Math.abs(Math.log(sw / sh)) > 0.35) continue; }
          else if (Math.abs(Math.log(sw / sh)) <= 0.1) s = Math.sqrt(sw * sh);
          else if (stretchable(t) && Math.abs(Math.log(sw / sh)) < 1.4) { // cylinders are drawn in many lengths: stretch along the barrel
            const long = P.w >= P.h; s = long ? (swap ? sw : sh) : (swap ? sh : sw); k = (long ? (swap ? sh : sw) : (swap ? sw : sh)) / s; }
          else continue; }
        if (!(s > 0.22 && s < 20)) continue;   // below about 1:4.5 a symbol is too small to read: such shapes are dots and letters
        if (A.type === 'u' && P.open && A.open) { const o2 = [r[0] * P.open[0] + r[2] * P.open[1], r[1] * P.open[0] + r[3] * P.open[1]]; if (Math.round(o2[0]) !== A.open[0] || Math.round(o2[1]) !== A.open[1]) continue; }
        // template → page: scale (with barrel stretch in the part's own long direction), turn/flip, then move anchor centre onto the shape
        const kx = P.w >= P.h ? k : 1, ky = P.w >= P.h ? 1 : k;
        const a = r[0] * s * kx, b = r[1] * s * kx, c = r[2] * s * ky, d = r[3] * s * ky;
        const tx = A.cx - (a * P.cx + c * P.cy), ty = A.cy - (b * P.cx + d * P.cy);
        const m = [a, b, c, d, tx, ty];
        nQuick++; if (!score(t, m, s, true)) continue; nFull++;
        const sc = score(t, m, s, false); if (!sc || sc.F < minF) continue;
        cands.push({ rot, mirror, s, k, m, t, ...sc, box: boxOf(m, t.bb), core: boxOf(m, P.box), anchor: ai });
      } }
    if (o.onProgress && ai % 25 === 0) o.onProgress(ai / anchors.length);
  });

  tm.cands = Date.now() - T0; tm.nAnchors = anchors.length; tm.nQuick = nQuick; tm.nFull = nFull; tm.nCands = cands.length;
  // ---- 1b. the part network (partnet.ts) judges every candidate from its fit, words, pipes and surroundings ----
  const net = pdfNetOf(); const hook = (globalThis as any).__pdfPool;
  if (net || hook) { for (const c of cands) c.Ft = c.F >= 0.75 ? tight(c) : 0;
    const inkBB = segs.length ? bbOf(segs.flatMap(s => [s.a, s.b])) : v.bb; const ws = segs.map(s => s.w).sort((a, b) => a - b);
    const st = cands.filter(c => c.F >= 0.85).map(c => c.s).sort((a, b) => a - b); const sMed = st.length ? st[st.length >> 1] : 1;
    const fx = features(cands, { v, grid, anchors, sMed, ext, inkBB, medW: ws.length ? ws[ws.length >> 1] : 0.25, pts, pg, step, apply });
    cands.forEach((c, i) => { c.fx = fx[i]; if (net) { const y = net.run(fx[i]); if (y) { c.pnRaw = y[0]; c.pn = c.F >= TRUST_FIT && (v.raster || fx[i][15] >= 0.5) ? Math.max(y[0], 0.5) : y[0]; } } });
    if (hook) hook(cands, { page: v.page }); tm.nn = Date.now() - T0 - tm.cands; }
  // ---- 2. one drawing scale for the page ----
  // (with the network: only candidates it believes are parts vote, so a table's cells or a row of balloons can't set the scale)
  // (shapes with words written inside are table or title block cells and do not vote either)
  // (nor shapes on the outer edge of the drawing: the zone boxes of a drawing frame look like long parts at a small size)
  const iBB = segs.length ? bbOf(segs.flatMap(s => [s.a, s.b])) : v.bb, eM = 0.025 * Math.min(iBB[2] - iBB[0], iBB[3] - iBB[1]);
  const onEdge = (c: Cand) => c.box[0] < iBB[0] + eM || c.box[1] < iBB[1] + eM || c.box[2] > iBB[2] - eM || c.box[3] > iBB[3] - eM;
  let strong = cands.filter(c => c.F >= 0.8 && (c.pn === undefined || c.pn >= 0.5) && !wordy(c.core) && !onEdge(c)).sort((p, q) => p.s - q.s);
  if (!strong.length) strong = cands.filter(c => c.F >= 0.8).sort((p, q) => p.s - q.s);
  let sStar = o.scale || 0;
  if (!sStar && strong.length) { // the drawing's scale: the size where the most DIFFERENT parts fit well (a frame's
    // repeated border ticks can match one look-alike many times at a wrong size, so repeats count little)
    const ls = strong.map(c => Math.log(c.s)); let bestX = ls[0], bestS = -1;
    // each shape counts once, with the part that fits it best at that size; one part counts for at most 5 shapes
    for (const x of ls) { const byA = new Map<number, Cand>();
      strong.forEach((c, i) => { if (Math.abs(ls[i] - x) > 0.15) return; const e = byA.get(c.anchor); if (!e || c.F > e.F) byA.set(c.anchor, c); });
      const per = new Map<string, number[]>(); byA.forEach(c => { const l = per.get(c.t.ref) || per.set(c.t.ref, []).get(c.t.ref)!; l.push(c.F * c.F * (c.pn ?? 1) * (stretchable(c.t) ? 0.3 : 1)); });   // a cylinder is sized by its barrel's height and stretched to any length, so any box fits one at its own size: weak evidence of the scale
      let sc = 0; per.forEach(l => { l.sort((a, b) => b - a); l.slice(0, 5).forEach(v => sc += v); }); if (sc > bestS) { bestS = sc; bestX = x; } }
    const near = strong.filter((c, i) => Math.abs(ls[i] - bestX) <= 0.15); const tot = near.reduce((x, c) => x + c.F, 0); let acc = 0;
    for (const c of near) { acc += c.F; if (acc >= tot / 2) { sStar = c.s; break; } } }
  if (!sStar) sStar = cands.length ? cands.sort((p, q) => q.F - p.F)[0].s : 1;
  const pool = cands.filter(c => Math.abs(Math.log(c.s / sStar)) <= 0.27 && !wordy(c.core));
  // look-alikes (a filter and a cooler, two 4/3 valves with different centres) differ in small details: score the
  // good ones again with a tight tolerance, dashes and connection leads counted, and rank by both
  for (const c of pool) { if (c.Ft === undefined) c.Ft = c.F >= 0.75 ? tight(c) : 0; c.key = c.F + 0.6 * c.Ft + (o.prefer && c.t.domain === o.prefer ? 0.015 : 0); }
  for (const c of pool) if (c.pn !== undefined) c.key = c.key! + pdfNet.weight * (c.pn - 0.5);
  const nnDrop: Cand[] = [];
  if (net) { const n0 = pool.length; for (let i = pool.length - 1; i >= 0; i--) if (pool[i].pn !== undefined && pool[i].pn! < pdfNet.cut) { if (pool[i].F >= 0.75) nnDrop.push(pool[i]); pool.splice(i, 1); } tm.nnDropped = n0 - pool.length;
    nnDrop.sort((a, b) => b.F - a.F); nnDrop.length = Math.min(nnDrop.length, 120); pdfNet.last = { at: Date.now(), candidates: n0, dropped: n0 - pool.length }; }
  pool.sort((p, q) => q.key! - p.key! || q.t.ink * q.s - p.t.ink * p.s);

  // ---- 3. take the best ones that don't claim the same lines ----
  const owner = new Int32Array(pts.length).fill(-1); const found: Found[] = [];
  const claim = (c: Cand) => { const tol = TPL_TOL * c.s; const inv = invert(c.m); const out: number[] = []; const box = grow(c.box, tol);
    for (const i of pg.query(box)) { const p = pts[i]; if (!inBB(box, p[0], p[1])) continue; const q = apply(inv, p[0], p[1]); if (nearest(c.t.grid, q[0], q[1], 1.5 * TPL_TOL) < 1.5 * TPL_TOL) out.push(i); } return out; };
  const coreOverlap = (a: number[], b: number[]) => bbInter(a, b) / Math.max(1e-9, Math.min(bbArea(a), bbArea(b)));
  for (const c of pool) {
    if (found.some(f => coreOverlap(grow(f.core, 0.05 * Math.max(f.core[2] - f.core[0], f.core[3] - f.core[1])), c.core) > 0.3)) continue;
    const mine = claim(c); if (!mine.length) continue; const taken = mine.filter(i => owner[i] >= 0).length;
    if (taken / mine.length > 0.4) continue;
    const idx = found.length; mine.forEach(i => { if (owner[i] < 0) owner[i] = idx; });
    found.push({ ...c, alts: [], check: c.F < 0.8, owned: mine });
  }
  // a bigger part that explains everything a smaller accepted one does, and more, wins (a pilot-operated check over a plain check)
  for (const c of pool) { if (found.some(f => f.t === c.t && f.anchor === c.anchor && f.rot === c.rot && f.mirror === c.mirror)) continue; if (c.F < 0.82) continue;
    const inside = found.map((f, i) => [f, i] as [Found, number]).filter(([f]) => coreOverlap(f.core, c.core) > 0.3);
    if (!inside.length || inside.some(([f]) => bbInter(f.core, grow(c.box, 0.5)) < 0.95 * bbArea(f.core))) continue;
    // weaker parts lying wholly inside the bigger one's box are pieces of it (a cooler's fan taken for a rotary joint)
    const weak = found.map((f, i) => [f, i] as [Found, number]).filter(([f, i]) => !inside.some(([, j]) => j === i) && f.F < c.F && bbInter(f.core, grow(c.box, 0.5)) >= 0.9 * bbArea(f.core));
    const weakSet = new Set(weak.map(([, i]) => i));
    const ink = inside.reduce((x, [f]) => x + f.owned.length, 0); const mine = claim(c);
    const free = mine.filter(i => owner[i] < 0 || weakSet.has(owner[i])).length; // ink that the bigger part explains and nothing better does
    // measured against the parts first accepted there, so a chain of swaps can't drift to a worse fit
    // (several pieces merged into one part: their fits weighted by their ink)
    const wsum = inside.reduce((x, [f]) => x + Math.max(1, f.owned.length), 0);
    const baseF = inside.reduce((x, [f]) => x + (f.baseF ?? f.F) * Math.max(1, f.owned.length), 0) / wsum, baseFt = inside.reduce((x, [f]) => x + (f.baseFt ?? f.Ft ?? 0) * Math.max(1, f.owned.length), 0) / wsum;
    if (free < Math.max(0.15 * ink, 3 * c.s / step) || c.F < baseF - 0.08 || (c.Ft ?? 0) < baseFt - 0.03) continue;
    const drop = new Set([...inside.map(([, i]) => i), ...weakSet]); const keep = found.filter((_, i) => !drop.has(i)); found.length = 0; found.push(...keep, { ...c, alts: [], check: c.F < 0.8, owned: mine, baseF, baseFt });
    owner.fill(-1); found.forEach((f, i) => f.owned.forEach(j => { if (owner[j] < 0) owner[j] = i; })); }
  // ---- 4. other parts that fit the same place, for the review list ----
  for (const f of found) { const seen = new Set([f.t.ref]);
    for (const c of pool) { if (seen.has(c.t.ref)) continue; if (coreOverlap(c.core, f.core) < 0.6) continue; seen.add(c.t.ref); f.alts.push(c); if (f.alts.length >= 6) break; }
    if (f.alts[0] && f.alts[0].F >= f.F - 0.005) f.check = f.check || false; }
  // ---- 5. closed shapes nobody explained: something on the page HYDRA doesn't know ----
  const unknown: Anchor[] = [];
  for (const A of anchors) { const sz = anchorSize(A); if (sz < 4 * sStar || sz > 80 * sStar || A.type === 'tri') continue;
    if (found.some(f => coreOverlap(f.core, A.box) > 0.2 || bbInter(grow(f.box, sStar), A.box) > 0.8 * bbArea(A.box))) continue;
    if (unknown.some(u => coreOverlap(u.box, A.box) > 0.2)) continue;
    if (v.texts.some(tx => inBB(A.box, tx.x, tx.y))) continue; // a framed label, not a part
    let free = 0, all = 0; for (const i of pg.query(A.box)) { all++; if (owner[i] < 0) free++; } if (all && free / all > 0.8) unknown.push(A); }
  tm.total = Date.now() - T0; (globalThis as any).__pdfTiming = tm;
  if (pdfNet.last && net) pdfNet.last.kept = found.length;
  return { found, s: sStar, anchors, segs, pts, segIdx, owner, tol: TPL_TOL * sStar, step, unknown, nnDrop };
}
