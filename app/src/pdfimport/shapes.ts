// Closed shapes that symbols are built around: rectangles (valve boxes, cylinder barrels), circles (pumps, motors,
// gauges, check balls), diamonds (filters, coolers), open boxes (tanks), other closed curves (accumulators) and
// triangles. The same finder runs on a PDF page and on every HYDRA part, so they can be compared.
import { type Seg, type Vec, dist, bbOf } from './vec';

export type Anchor = { type: 'rect' | 'circle' | 'diamond' | 'u' | 'loop' | 'tri' | 'arc'; cx: number; cy: number; w: number; h: number; r?: number; open?: number[]; box: number[] };
type OL = { c: number; a: number; b: number; len: number };

// orthogonal pieces merged into long lines: horizontal ones (c = y, a..b = x) and vertical ones (c = x, a..b = y)
export function orthoLines(segs: Seg[], eps: number) {
  const H: OL[] = [], V: OL[] = [];
  for (const s of segs) { if (s.dash || s.curved || s.fill) continue; const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], L = Math.hypot(dx, dy); if (L < eps) continue;
    if (Math.abs(dy) <= Math.max(0.02 * L, eps * 0.3)) H.push({ c: (s.a[1] + s.b[1]) / 2, a: Math.min(s.a[0], s.b[0]), b: Math.max(s.a[0], s.b[0]), len: 0 });
    else if (Math.abs(dx) <= Math.max(0.02 * L, eps * 0.3)) V.push({ c: (s.a[0] + s.b[0]) / 2, a: Math.min(s.a[1], s.b[1]), b: Math.max(s.a[1], s.b[1]), len: 0 }); }
  return { H: mergeOL(H, eps), V: mergeOL(V, eps) };
}
export function mergeOL(L: OL[], eps: number): OL[] {
  L.sort((p, q) => p.c - q.c); const groups: OL[][] = []; let g: OL[] = [];
  for (const l of L) { if (g.length && l.c - g[0].c > eps * 0.5) { groups.push(g); g = []; } g.push(l); } if (g.length) groups.push(g);
  const out: OL[] = [];
  for (const gr of groups) { gr.sort((p, q) => p.a - q.a); let cur: OL | null = null; let cs = 0, cn = 0;
    for (const l of gr) { if (cur && l.a <= cur.b + eps) { cur.b = Math.max(cur.b, l.b); cs += l.c; cn++; } else { if (cur) { cur.c = cs / cn; out.push(cur); } cur = { ...l }; cs = l.c; cn = 1; } }
    if (cur) { cur.c = cs / cn; out.push(cur); } }
  out.forEach(l => { l.len = l.b - l.a; }); return out;
}
const lowerBound = (arr: OL[], c: number) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].c < c) lo = m + 1; else hi = m; } return lo; };

export function findShapes(segs: Seg[], v: Vec, o: { eps: number; minSide: number; maxSide: number; maxRects?: number }): Anchor[] {
  const { eps, minSide, maxSide } = o; const out: Anchor[] = [];
  const { H, V } = orthoLines(segs, eps);
  H.sort((p, q) => p.c - q.c); V.sort((p, q) => p.c - q.c);
  // ---- rectangles (also rows of boxes as one rectangle) ----
  const rects = new Set<string>(); const maxR = o.maxRects || 30000;
  for (let i = 0; i < V.length && rects.size < maxR; i++) { const v1 = V[i]; if (v1.len < minSide - eps) continue;
    for (let j = lowerBound(V, v1.c + minSide - eps); j < V.length && V[j].c <= v1.c + maxSide + eps; j++) { const v2 = V[j]; if (v2.len < minSide - eps) continue;
      const oa = Math.max(v1.a, v2.a), ob = Math.min(v1.b, v2.b); if (ob - oa < minSide - eps) continue;
      const ys: number[] = [];
      for (let k = lowerBound(H, oa - eps); k < H.length && H[k].c <= ob + eps; k++) { const h = H[k]; if (h.a <= v1.c + eps && h.b >= v2.c - eps) ys.push(h.c); }
      for (let p = 0; p < ys.length; p++) for (let q = p + 1; q < ys.length; q++) { const hgt = ys[q] - ys[p]; if (hgt < minSide - eps || hgt > maxSide + eps) continue;
        const key = `${Math.round(v1.c / eps)},${Math.round(ys[p] / eps)},${Math.round(v2.c / eps)},${Math.round(ys[q] / eps)}`; if (rects.has(key)) continue; rects.add(key);
        const x1 = v1.c, x2 = v2.c, y1 = ys[p], y2 = ys[q]; out.push({ type: 'rect', cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, w: x2 - x1, h: y2 - y1, box: [x1, y1, x2, y2] }); } } }
  // ---- open boxes (tank): a line with two equal legs on the same side and nothing across the far end ----
  const legs = (Ls: OL[], at: number, from: number, to: number) => Ls.filter(l => Math.abs(l.c - at) <= eps && l.a <= Math.max(from, to) + eps && l.b >= Math.min(from, to) - eps);
  const uOf = (base: OL[], side: OL[], horiz: boolean) => { for (const b of base) { if (b.len < minSide - eps || b.len > maxSide + eps) continue;
    const s0 = lowerBound(side, b.a - eps), cand0: OL[] = [], cand1: OL[] = [];
    for (let k = s0; k < side.length && side[k].c <= b.b + eps; k++) { const l = side[k]; if (Math.abs(l.c - b.a) <= eps) cand0.push(l); else if (Math.abs(l.c - b.b) <= eps) cand1.push(l); }
    for (const dir of [-1, 1]) { // legs going to smaller (-1) or larger (+1) coordinate from the base
      const ok = (l: OL) => dir < 0 ? Math.abs(l.b - b.c) <= eps && l.len >= 0.3 * b.len : Math.abs(l.a - b.c) <= eps && l.len >= 0.3 * b.len;
      const l0 = cand0.find(ok), l1 = cand1.find(ok); if (!l0 || !l1) continue; if (Math.abs(l0.len - l1.len) > 0.25 * Math.max(l0.len, l1.len)) continue;
      const far = dir < 0 ? b.c - Math.min(l0.len, l1.len) : b.c + Math.min(l0.len, l1.len);
      if (legs(base, far, b.a + eps, b.b - eps).some(l => l.a <= b.a + eps && l.b >= b.b - eps)) continue; // closed → a rectangle
      const depth = Math.min(l0.len, l1.len); const box = horiz ? [b.a, Math.min(b.c, far), b.b, Math.max(b.c, far)] : [Math.min(b.c, far), b.a, Math.max(b.c, far), b.b];
      out.push({ type: 'u', cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, w: box[2] - box[0], h: box[3] - box[1], open: horiz ? [0, dir] : [dir, 0], box }); void depth; } } };
  uOf(H, V, true); uOf(V, H, false);
  // open boxes drawn against other lines (a tank whose bottom runs on into a pipe, or whose wall runs on into a frame):
  // two legs that both cross the same base line, with nothing across them for the leg depth
  const uKey = new Set(out.filter(a => a.type === 'u').map(a => a.box.map(x => Math.round(x / eps)).join(',')));
  const uLong = (Ls: OL[], Bs: OL[], horiz: boolean) => { let n = 0;
    for (let i = 0; i < Ls.length && n < 4000; i++) { const l1 = Ls[i]; if (l1.len < minSide * 0.3) continue;
      for (let j = lowerBound(Ls, l1.c + minSide - eps); j < Ls.length && Ls[j].c <= l1.c + maxSide + eps; j++) { const l2 = Ls[j]; if (l2.len < minSide * 0.3) continue;
        const oa = Math.max(l1.a, l2.a), ob = Math.min(l1.b, l2.b); if (ob - oa < -eps) continue; const w = l2.c - l1.c;
        const cs: number[] = []; for (let k = lowerBound(Bs, oa - eps); k < Bs.length && Bs[k].c <= ob + eps; k++) { const b = Bs[k]; if (b.a <= l1.c + eps && b.b >= l2.c - eps) cs.push(b.c); }
        for (const c of cs) for (const dir of [-1, 1]) {
          const e1 = dir < 0 ? c - l1.a : l1.b - c, e2 = dir < 0 ? c - l2.a : l2.b - c; const depth = Math.min(e1, e2);
          if (depth < Math.max(0.3 * w, minSide * 0.5) || depth > maxSide) continue;
          if (cs.some(c2 => dir * (c2 - c) > eps && dir * (c2 - c) <= depth + eps)) continue; // closed → a rectangle
          const far = c + dir * depth; const box = horiz ? [l1.c, Math.min(c, far), l2.c, Math.max(c, far)] : [Math.min(c, far), l1.c, Math.max(c, far), l2.c];
          const key = box.map(x => Math.round(x / eps)).join(','); if (uKey.has(key)) continue; uKey.add(key); n++;
          out.push({ type: 'u', cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, w: box[2] - box[0], h: box[3] - box[1], open: horiz ? [0, dir] : [dir, 0], box }); } } } };
  uLong(V, H, true); uLong(H, V, false);
  // ---- closed curves and polygons from the drawn paths ----
  const curved: number[][][] = []; const openCurves: number[][][] = [];
  v.paths.forEach(p => { if (p.dash) return; const n = p.pts.length; const closed = p.closed || (n > 2 && dist(p.pts[0], p.pts[n - 1]) <= eps);
    if (p.curved) { if (closed) curved.push(p.pts); else openCurves.push(p.pts); return; }
    if (!closed) return; const pts = simplify(p.pts, eps * 0.5); if (pts.length === 3) { const b = bbOf(pts); if (b[2] - b[0] >= eps && b[3] - b[1] >= eps) out.push({ type: 'tri', cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, w: b[2] - b[0], h: b[3] - b[1], box: b }); } });
  // arcs that together close a loop (a circle drawn as two half circles)
  const used = new Set<number>();
  for (let i = 0; i < openCurves.length; i++) { if (used.has(i)) continue; let chain = openCurves[i].slice(); used.add(i); let grew = true;
    while (grew && dist(chain[0], chain[chain.length - 1]) > eps) { grew = false;
      for (let j = 0; j < openCurves.length; j++) { if (used.has(j)) continue; const c = openCurves[j], e = chain[chain.length - 1];
        if (dist(c[0], e) <= eps) { chain = chain.concat(c.slice(1)); used.add(j); grew = true; break; }
        if (dist(c[c.length - 1], e) <= eps) { chain = chain.concat(c.slice(0, -1).reverse()); used.add(j); grew = true; break; } } }
    if (chain.length > 6 && dist(chain[0], chain[chain.length - 1]) <= eps) curved.push(chain);
    else { const b = bbOf(chain); const w = b[2] - b[0], h = b[3] - b[1]; if (Math.max(w, h) >= minSide * 0.6 && Math.max(w, h) <= maxSide) out.push({ type: 'arc', cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, w: Math.max(w, eps), h: Math.max(h, eps), box: b }); } }
  for (const pts of curved) { const b = bbOf(pts); const w = b[2] - b[0], h = b[3] - b[1]; if (Math.max(w, h) < eps * 2) continue;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2; const rs = pts.map(q => Math.hypot(q[0] - cx, q[1] - cy)); const rm = rs.reduce((s, r) => s + r, 0) / rs.length;
    const sd = Math.sqrt(rs.reduce((s, r) => s + (r - rm) * (r - rm), 0) / rs.length);
    if (sd < 0.06 * rm && Math.abs(w - h) < 0.1 * Math.max(w, h)) out.push({ type: 'circle', cx, cy, w, h, r: (w + h) / 4, box: b });
    else out.push({ type: 'loop', cx, cy, w, h, box: b }); }
  // ---- diamonds: four slanted pieces closing a loop ----
  const diag = segs.filter(s => { if (s.dash || s.curved || s.fill) return false; const dx = Math.abs(s.b[0] - s.a[0]), dy = Math.abs(s.b[1] - s.a[1]); const L = Math.hypot(dx, dy); return L >= minSide * 0.35 && dx > 0.45 * L && dy > 0.45 * L; });
  const key = (p: number[]) => `${Math.round(p[0] / eps)},${Math.round(p[1] / eps)}`;
  const near = (p: number[], q: number[]) => dist(p, q) <= eps * 1.5;
  const seen = new Set<string>();
  for (const s of diag) { // s is the top-left edge candidate: from the left vertex up to the top vertex
    const [l, t] = s.a[0] < s.b[0] ? [s.a, s.b] : [s.b, s.a]; if (t[1] >= l[1]) continue;
    const r = [2 * t[0] - l[0], l[1]], bt = [t[0], 2 * l[1] - t[1]];
    const has = (p: number[], q: number[]) => diag.some(d => (near(d.a, p) && near(d.b, q)) || (near(d.a, q) && near(d.b, p)) || (segCovers(d, p, q, eps)));
    if (!has(t, r) || !has(r, bt) || !has(bt, l)) continue;
    const box = [l[0], t[1], r[0], bt[1]]; const k = key([box[0], box[1]]) + key([box[2], box[3]]); if (seen.has(k)) continue; seen.add(k);
    if (box[2] - box[0] >= minSide && box[2] - box[0] <= maxSide) out.push({ type: 'diamond', cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, w: box[2] - box[0], h: box[3] - box[1], box }); }
  return out;
}
// a slanted piece that covers p..q (a diamond edge drawn as part of a longer line)
function segCovers(d: Seg, p: number[], q: number[], eps: number) {
  const on = (x: number[]) => { const dx = d.b[0] - d.a[0], dy = d.b[1] - d.a[1], L2 = dx * dx + dy * dy; const t = ((x[0] - d.a[0]) * dx + (x[1] - d.a[1]) * dy) / L2; if (t < -0.02 || t > 1.02) return false; return Math.hypot(d.a[0] + t * dx - x[0], d.a[1] + t * dy - x[1]) <= eps * 1.5; };
  return on(p) && on(q);
}
// drop points that lie on the line between their neighbours
export function simplify(pts: number[][], eps: number) {
  const out: number[][] = []; const n = pts.length;
  for (let i = 0; i < n; i++) { const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
    const L = dist(a, c); const cr = Math.abs((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / (L || 1); if (cr > eps) out.push(b); }
  return out;
}
export const anchorSize = (a: Anchor) => a.type === 'circle' ? a.r! * 2 : Math.sqrt(Math.max(a.w, 1e-9) * Math.max(a.h, 1e-9));

// The drawing frame, its zone ticks and the title block: a closed rectangle of long lines around most of the page, and
// every straight line hanging off it (both ends on it, or a short tick with a free end). Parts and pipes never touch
// the frame, so this ink is left out before anything is matched.
export function frameSegs(segs: Seg[], v: Vec, eps: number): Set<number> {
  const drop = new Set<number>(); const { H, V } = orthoLines(segs, eps);
  const W = v.bb[2] - v.bb[0], Hh = v.bb[3] - v.bb[1]; if (W <= 0 || Hh <= 0) return drop;
  const tol = 2 * eps; const longH = H.filter(l => l.len > 0.5 * W), longV = V.filter(l => l.len > 0.5 * Hh);
  type L = OL & { h: boolean }; const all: L[] = [...H.map(l => ({ ...l, h: true })), ...V.map(l => ({ ...l, h: false }))];
  const set = new Set<L>();
  const find = (l: OL, h: boolean) => all.find(x => x.h === h && x.c === l.c && x.a === l.a && x.b === l.b)!;
  for (let i = 0; i < longH.length; i++) for (let j = i + 1; j < longH.length; j++) { const t = longH[i], b = longH[j]; if (Math.abs(b.c - t.c) < 0.4 * Hh) continue;
    for (let k = 0; k < longV.length; k++) for (let m = k + 1; m < longV.length; m++) { const l = longV[k], r = longV[m]; if (Math.abs(r.c - l.c) < 0.4 * W) continue;
      const x1 = Math.min(l.c, r.c), x2 = Math.max(l.c, r.c), y1 = Math.min(t.c, b.c), y2 = Math.max(t.c, b.c);
      const spansH = (q: OL) => q.a <= x1 + tol && q.b >= x2 - tol, spansV = (q: OL) => q.a <= y1 + tol && q.b >= y2 - tol;
      if (spansH(t) && spansH(b) && spansV(l) && spansV(r)) { set.add(find(t, true)); set.add(find(b, true)); set.add(find(l, false)); set.add(find(r, false)); } } }
  if (!set.size) return drop;
  const ends = (l: L) => l.h ? [[l.a, l.c], [l.b, l.c]] : [[l.c, l.a], [l.c, l.b]];
  const onLine = (p: number[], q: L) => q.h ? Math.abs(p[1] - q.c) <= tol && p[0] >= q.a - tol && p[0] <= q.b + tol : Math.abs(p[0] - q.c) <= tol && p[1] >= q.a - tol && p[1] <= q.b + tol;
  const ext = Math.max(W, Hh); let grew = true;
  while (grew) { grew = false;
    for (const l of all) { if (set.has(l)) continue; const [p, q] = ends(l);
      const tp = [...set].some(s => onLine(p, s)), tq = [...set].some(s => onLine(q, s));
      if (tp && tq) { set.add(l); grew = true; continue; }
      // a corner of the title block: the far end sits on a line that itself hangs off the frame
      if (tp || tq) { const far = tp ? q : p; const hang = all.some(x => x !== l && !set.has(x) && onLine(far, x) && ends(x).some(e => [...set].some(s2 => onLine(e, s2))));
        if (hang) { set.add(l); grew = true; continue; } }
      if ((tp || tq) && l.len < 0.03 * ext) { const free = tp ? q : p; if (!all.some(x => x !== l && onLine(free, x)) && !segs.some(s => (s.curved || !!s.dash) && (dist(s.a, free) <= tol || dist(s.b, free) <= tol))) { set.add(l); grew = true; } } } }
  segs.forEach((s, i) => { if (s.dash || s.curved || s.fill) return; const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], Ln = Math.hypot(dx, dy);
    const h = Math.abs(dy) <= Math.max(0.02 * Ln, eps * 0.3), vv = Math.abs(dx) <= Math.max(0.02 * Ln, eps * 0.3); if (!h && !vv) return;
    for (const l of set) if (l.h === h && onLine(s.a, l) && onLine(s.b, l)) { drop.add(i); return; } });
  return drop;
}
