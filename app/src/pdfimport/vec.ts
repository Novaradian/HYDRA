// PDF import: the common vector form. Both a PDF page and HYDRA's own part symbols are turned into this, so the same
// shape finder and the same matcher work on both. Units are millimetres, y pointing down (as on a HYDRA sheet).
export type Path = {
  pts: number[][];      // flattened points (curves already turned into short straight pieces)
  closed: boolean;
  curved: boolean;      // made from curves (circles, arcs)
  stroke: boolean;      // drawn as a line
  fill: boolean;        // filled with a dark colour (arrow heads, junction dots)
  w: number;            // line width, mm
  dash: boolean;        // dashed line
};
export type Txt = { s: string; x: number; y: number; h: number; ang: number; w: number };
// raster: read from a picture (screenshot); its texts are word boxes and lone letters ('?') whose letters are unknown
export type Vec = { paths: Path[]; texts: Txt[]; bb: number[]; images: number; imageArea: number; page: [number, number]; raster?: boolean };
export type Seg = { a: number[]; b: number[]; w: number; dash: boolean; fill: boolean; curved: boolean; pi: number };

export const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sd = (px: number, py: number, a: number[], b: number[]) => { const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy; let t = L2 ? ((px - a[0]) * dx + (py - a[1]) * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t; const ex = a[0] + t * dx - px, ey = a[1] + t * dy - py; return Math.sqrt(ex * ex + ey * ey); };
export function segDist(px: number, py: number, a: number[], b: number[]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy; let t = L2 ? ((px - a[0]) * dx + (py - a[1]) * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = a[0] + t * dx, y = a[1] + t * dy; return { d: Math.hypot(px - x, py - y), x, y, t };
}
export function bbOf(pts: number[][]) { let b = [1e18, 1e18, -1e18, -1e18]; for (const p of pts) { if (p[0] < b[0]) b[0] = p[0]; if (p[1] < b[1]) b[1] = p[1]; if (p[0] > b[2]) b[2] = p[0]; if (p[1] > b[3]) b[3] = p[1]; } return b; }
export const bbUnion = (a: number[], b: number[]) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
export const bbArea = (b: number[]) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
export const bbInter = (a: number[], b: number[]) => bbArea([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
export const inBB = (b: number[], x: number, y: number, m = 0) => x >= b[0] - m && x <= b[2] + m && y >= b[1] - m && y <= b[3] + m;
export const grow = (b: number[], m: number) => [b[0] - m, b[1] - m, b[2] + m, b[3] + m];

// every straight piece of every drawn path (filled shapes give their outline)
export function segsOf(v: Vec): Seg[] {
  const out: Seg[] = [];
  v.paths.forEach((p, pi) => { if (!p.stroke && !p.fill) return; const n = p.pts.length;
    for (let i = 1; i < n; i++) out.push({ a: p.pts[i - 1], b: p.pts[i], w: p.w, dash: p.dash, fill: p.fill && !p.stroke, curved: p.curved, pi });
    if (p.closed && n > 2 && dist(p.pts[0], p.pts[n - 1]) > 1e-6) out.push({ a: p.pts[n - 1], b: p.pts[0], w: p.w, dash: p.dash, fill: p.fill && !p.stroke, curved: p.curved, pi }); });
  return out.filter(s => dist(s.a, s.b) > 1e-6);
}

// uniform grid over items with a bounding box: fast "what is near this point"
export class Grid<T> {
  cell: number; map = new Map<number, T[]>();
  constructor(cell: number) { this.cell = Math.max(cell, 1e-3); }
  private key(i: number, j: number) { return (i + 32768) * 65536 + (j + 32768); }
  add(item: T, b: number[]) { const c = this.cell; const i0 = Math.floor(b[0] / c), i1 = Math.floor(b[2] / c), j0 = Math.floor(b[1] / c), j1 = Math.floor(b[3] / c);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = this.key(i, j); let a = this.map.get(k); if (!a) this.map.set(k, a = []); a.push(item); } }
  each(b: number[], fn: (x: T) => void) { const c = this.cell; const i0 = Math.floor(b[0] / c), i1 = Math.floor(b[2] / c), j0 = Math.floor(b[1] / c), j1 = Math.floor(b[3] / c);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const a = this.map.get(this.key(i, j)); if (a) for (let k = 0; k < a.length; k++) fn(a[k]); } }
  query(b: number[], out: Set<T> = new Set()) { const c = this.cell; const i0 = Math.floor(b[0] / c), i1 = Math.floor(b[2] / c), j0 = Math.floor(b[1] / c), j1 = Math.floor(b[3] / c);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const a = this.map.get(this.key(i, j)); if (a) for (const x of a) out.add(x); } return out; }
}
export function segGrid(segs: Seg[], cell: number) { const g = new Grid<Seg>(cell); segs.forEach(s => g.add(s, [Math.min(s.a[0], s.b[0]), Math.min(s.a[1], s.b[1]), Math.max(s.a[0], s.b[0]), Math.max(s.a[1], s.b[1])])); return g; }
// distance from a point to the nearest piece (capped at `max`)
export function nearest(g: Grid<Seg>, x: number, y: number, max: number) {
  let best = max; g.each([x - max, y - max, x + max, y + max], s => { if (best === 0) return; const d = sd(x, y, s.a, s.b); if (d < best) best = d; }); return best;
}
// points along the pieces every `step` mm
export function samples(segs: Seg[], step: number, segIdx?: number[]) {
  const out: number[][] = [];
  segs.forEach((s, k) => { const L = dist(s.a, s.b), n = Math.max(1, Math.round(L / step));
    for (let i = 0; i <= n; i++) { const t = i / n; out.push([s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t]); if (segIdx) segIdx.push(k); } });
  return out;
}

// ---------- curves → points ----------
export function cubic(out: number[][], p0: number[], p1: number[], p2: number[], p3: number[], tol = 0.05) {
  const L = dist(p0, p1) + dist(p1, p2) + dist(p2, p3); const n = Math.max(2, Math.min(64, Math.ceil(Math.sqrt(L / tol) * 1.2)));
  for (let i = 1; i <= n; i++) { const t = i / n, u = 1 - t;
    out.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]); }
}
export function quad(out: number[][], p0: number[], p1: number[], p2: number[], tol = 0.05) {
  cubic(out, p0, [p0[0] + 2 / 3 * (p1[0] - p0[0]), p0[1] + 2 / 3 * (p1[1] - p0[1])], [p2[0] + 2 / 3 * (p1[0] - p2[0]), p2[1] + 2 / 3 * (p1[1] - p2[1])], p2, tol);
}
// SVG elliptical arc (endpoint form) → points
export function arc(out: number[][], p0: number[], rx: number, ry: number, phi: number, large: boolean, sweep: boolean, p1: number[]) {
  if (!rx || !ry) { out.push(p1); return; }
  rx = Math.abs(rx); ry = Math.abs(ry); const c = Math.cos(phi * Math.PI / 180), s = Math.sin(phi * Math.PI / 180);
  const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2, x1 = c * dx + s * dy, y1 = -s * dx + c * dy;
  let lam = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry); if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
  let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1; if (num < 0) num = 0;
  let k = Math.sqrt(num / (rx * rx * y1 * y1 + ry * ry * x1 * x1)); if (large === sweep) k = -k;
  const cx1 = k * rx * y1 / ry, cy1 = -k * ry * x1 / rx; const cx = c * cx1 - s * cy1 + (p0[0] + p1[0]) / 2, cy = s * cx1 + c * cy1 + (p0[1] + p1[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry); let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(2, Math.ceil(Math.abs(dt) / (Math.PI / 16)));
  for (let i = 1; i <= n; i++) { const t = t1 + dt * i / n, ex = rx * Math.cos(t), ey = ry * Math.sin(t); out.push([c * ex - s * ey + cx, s * ex + c * ey + cy]); }
}

// ---------- 2D affine matrices [a b c d e f] (PDF / canvas order) ----------
export type M = number[];
export const I6: M = [1, 0, 0, 1, 0, 0];
export const mul = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
export const ap = (m: M, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const mscale = (m: M) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
