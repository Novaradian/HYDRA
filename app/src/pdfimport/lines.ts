// What is left on the page after the parts are taken out is the lines. They are joined into runs, split where they
// meet, tied to the nearest part connection, and traced into the pipes HYDRA stores.
import { type Vec, dist, segDist, bbOf, Grid } from './vec';
import { type MatchOut, apply } from './match';

export type PortRef = { f: number; key: string; name: string; role: string; x: number; y: number; dir: number[] };
export type LEnd = { port: PortRef } | { node: number } | null;
export type LPipe = { pts: number[][]; dashed: boolean; a: LEnd; b: LEnd; dashLen: number };
export type Lines = { pipes: LPipe[]; nodes: number[][]; ports: PortRef[]; open: number[][]; dropped: number; dots: number[][] };
type Piece = { a: number[]; b: number[]; dashed: boolean; dashLen: number; n: number };

export function portsOf(mo: MatchOut): PortRef[] {
  const out: PortRef[] = [];
  mo.found.forEach((f, fi) => f.t.geom.ports.forEach(p => { const [x, y] = apply(f.m, p.x, p.y); const r = p.dir * Math.PI / 180;
    const d0 = [Math.cos(r), Math.sin(r)]; const d = [f.m[0] * d0[0] + f.m[2] * d0[1], f.m[1] * d0[0] + f.m[3] * d0[1]]; const L = Math.hypot(d[0], d[1]) || 1;
    out.push({ f: fi, key: p.key, name: p.name, role: p.role, x, y, dir: [d[0] / L, d[1] / L] }); }));
  return out;
}

export function traceLines(v: Vec, mo: MatchOut): Lines {
  const s = mo.s, snap = 0.8 * s, ports = portsOf(mo);
  // ---- 1. pieces of line nobody's part explains ----
  const raw: Piece[] = []; const N = mo.pts.length; let i = 0;
  while (i < N) { const k = mo.segIdx[i]; let j = i; while (j < N && mo.segIdx[j] === k) j++; const seg = mo.segs[k];
    if (!seg.curved && !seg.fill) { let r = i;
      while (r < j) { while (r < j && mo.owner[r] >= 0) r++; let e = r; while (e < j && mo.owner[e] < 0) e++;
        if (e - r >= 2) { const a = r === i ? seg.a : mo.pts[r], b = e === j ? seg.b : mo.pts[e - 1]; if (dist(a, b) >= 0.6 * s) raw.push({ a, b, dashed: seg.dash, dashLen: seg.dash ? 2.4 * s : 0, n: 1 }); }
        r = e; } }
    i = j; }
  // ---- 2. join pieces that lie on one straight line (touching, or short dashes drawn one by one) ----
  const ang = (p: Piece) => { let a = Math.atan2(p.b[1] - p.a[1], p.b[0] - p.a[0]); if (a < 0) a += Math.PI; if (a >= Math.PI - 1e-9) a -= Math.PI; return a; };
  const par = raw.map((_, k) => k); const find = (x: number): number => par[x] === x ? x : (par[x] = find(par[x]));
  const g = new Grid<number>(Math.max(snap * 4, 1)); raw.forEach((p, k) => g.add(k, bbOf([p.a, p.b])));
  const len = (p: Piece) => dist(p.a, p.b);
  raw.forEach((p, k) => { const A = ang(p); const bb = bbOf([p.a, p.b]); const q = g.query([bb[0] - 2.5 * s, bb[1] - 2.5 * s, bb[2] + 2.5 * s, bb[3] + 2.5 * s]);
    for (const m of q) { if (m <= k) continue; const o = raw[m]; let d = Math.abs(ang(o) - A); d = Math.min(d, Math.PI - d); if (d > 0.035) continue;
      const off = Math.max(segLine(o.a, p), segLine(o.b, p)); if (off > 0.35 * s) continue;
      const gap = gapAlong(p, o); const short = len(p) < 6 * s && len(o) < 6 * s;
      if (gap <= snap * 0.6 || (short && gap <= 2.5 * s)) par[find(m)] = find(k); } });
  const groups = new Map<number, number[]>(); raw.forEach((_, k) => { const r = find(k); (groups.get(r) || groups.set(r, []).get(r)!).push(k); });
  let segs: Piece[] = [];
  for (const ks of groups.values()) { const p0 = raw[ks[0]]; const dx = p0.b[0] - p0.a[0], dy = p0.b[1] - p0.a[1]; const L = Math.hypot(dx, dy); const u = [dx / L, dy / L];
    let lo = Infinity, hi = -Infinity, lp: number[] = p0.a, hp: number[] = p0.b, dashedStyle = 0, total = 0;
    const proj = ks.flatMap(k => [raw[k].a, raw[k].b]).map(q => [q[0] * u[0] + q[1] * u[1], q] as [number, number[]]);
    for (const [t, q] of proj) { if (t < lo) { lo = t; lp = q; } if (t > hi) { hi = t; hp = q; } }
    ks.forEach(k => { total += len(raw[k]); if (raw[k].dashed) dashedStyle += len(raw[k]); });
    const span = hi - lo; const manual = ks.length >= 3 && total < 0.85 * span; // drawn as separate dashes
    const dashLen = manual ? total / ks.length : dashedStyle ? 2.4 * s : 0;
    segs.push({ a: lp, b: hp, dashed: manual || dashedStyle > 0.5 * total, dashLen, n: ks.length }); }
  // square up lines that are almost level or upright
  segs.forEach(p => { const dx = p.b[0] - p.a[0], dy = p.b[1] - p.a[1];
    if (Math.abs(dy) < 0.02 * Math.abs(dx)) { const y = (p.a[1] + p.b[1]) / 2; p.a = [p.a[0], y]; p.b = [p.b[0], y]; }
    else if (Math.abs(dx) < 0.02 * Math.abs(dy)) { const x = (p.a[0] + p.b[0]) / 2; p.a = [x, p.a[1]]; p.b = [x, p.b[1]]; } });
  // ---- 3. junction dots: small filled round shapes ----
  const dots: number[][] = [];
  v.paths.forEach(p => { if (!p.fill || !p.curved) return; const b = bbOf(p.pts); const w = b[2] - b[0], h = b[3] - b[1]; if (w < 0.6 * s || w > 3.6 * s || Math.abs(w - h) > 0.25 * w) return;
    const c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; // a dot inside a part (a check valve seat) is not a line junction
    if (mo.found.some(f => c[0] > f.core[0] && c[0] < f.core[2] && c[1] > f.core[1] && c[1] < f.core[3])) return; if (dots.some(d => dist(d, c) < snap)) return; dots.push(c); });
  // ---- 4. nodes where lines end or meet; a line end on the middle of another line splits it there ----
  const nodes: number[][] = []; const ng = new Grid<number>(Math.max(snap * 2, 1));
  const nodeAt = (p: number[]) => { for (const k of ng.query([p[0] - snap, p[1] - snap, p[0] + snap, p[1] + snap])) if (dist(nodes[k], p) <= snap) return k; nodes.push(p.slice()); ng.add(nodes.length - 1, [p[0], p[1], p[0], p[1]]); return nodes.length - 1; };
  dots.forEach(d => nodeAt(d));
  segs.forEach(p => { nodeAt(p.a); nodeAt(p.b); });
  // split at every node lying on a line's inside
  const split: Piece[] = [];
  for (const p of segs) { const L = dist(p.a, p.b); const cuts: number[] = [];
    for (const k of ng.query(bbOf([p.a, p.b]).map((x, q) => q < 2 ? x - snap : x + snap))) { const n = nodes[k]; const sd = segDist(n[0], n[1], p.a, p.b); if (sd.d > snap * 0.75) continue; const t = sd.t * L; if (t > snap && t < L - snap) cuts.push(sd.t); }
    cuts.sort((x, y) => x - y); let prev = p.a;
    for (const t of cuts) { const q = [p.a[0] + (p.b[0] - p.a[0]) * t, p.a[1] + (p.b[1] - p.a[1]) * t]; split.push({ ...p, a: prev, b: q }); prev = q; }
    split.push({ ...p, a: prev, b: p.b }); }
  segs = split;
  type E = { u: number; v: number; p: Piece };
  const edges: E[] = []; const adj = new Map<number, number[]>();
  for (const p of segs) { const u = nodeAt(p.a), w = nodeAt(p.b); if (u === w) continue; if (edges.some(e => (e.u === u && e.v === w) || (e.u === w && e.v === u))) continue;
    edges.push({ u, v: w, p }); (adj.get(u) || adj.set(u, []).get(u)!).push(edges.length - 1); (adj.get(w) || adj.set(w, []).get(w)!).push(edges.length - 1); }
  const deg = (n: number) => (adj.get(n) || []).length;
  // ---- 5. a loose line end goes to the nearest part connection close by ----
  const atPort = new Map<number, PortRef>(); const R = 6 * s;
  const pairs: [number, number, number][] = [];
  nodes.forEach((n, k) => { if (deg(k) !== 1) return; const e = edges[adj.get(k)![0]]; const other = nodes[e.u === k ? e.v : e.u]; const out = [n[0] - other[0], n[1] - other[1]]; const ol = Math.hypot(out[0], out[1]) || 1;
    ports.forEach((pt, pi) => { const d = Math.hypot(pt.x - n[0], pt.y - n[1]); if (d > R) return;
      // the line should come into the connection from outside the part: its last stretch points against the port's direction
      const along = -(out[0] * pt.dir[0] + out[1] * pt.dir[1]) / ol; pairs.push([d + (along < 0.5 ? 2.5 * s : 0), k, pi]); }); });
  pairs.sort((x, y) => x[0] - y[0]);
  for (const [, k, pi] of pairs) if (!atPort.has(k)) atPort.set(k, ports[pi]);
  // a line end sitting on a port with nothing else: fine; ports that touch the middle of a line (a line passing straight by) are left alone
  // ---- 6. keep only line networks that reach at least one part ----
  const comp = new Int32Array(nodes.length).fill(-1); let nc = 0;
  for (let k = 0; k < nodes.length; k++) { if (comp[k] >= 0 || !deg(k)) continue; const st = [k]; comp[k] = nc;
    while (st.length) { const x = st.pop()!; for (const ei of adj.get(x) || []) { const e = edges[ei]; const y = e.u === x ? e.v : e.u; if (comp[y] < 0) { comp[y] = nc; st.push(y); } } } nc++; }
  const live = new Set<number>(); atPort.forEach((_, k) => live.add(comp[k]));
  let dropped = 0; edges.forEach(e => { if (!live.has(comp[e.u])) dropped++; });
  // ---- 7. trace runs between ends, ports and meeting points ----
  const dotSet = new Set(dots.map(d => nodeAt(d)));
  const term = (k: number) => deg(k) !== 2 || atPort.has(k) || dotSet.has(k);
  const usedE = new Set<number>(); const pipes: LPipe[] = []; const open: number[][] = [];
  const endOf = (k: number): LEnd => atPort.has(k) ? { port: atPort.get(k)! } : deg(k) >= 3 || dotSet.has(k) ? { node: k } : null;
  for (let k = 0; k < nodes.length; k++) { if (!term(k) || !live.has(comp[k])) continue;
    for (const ei of adj.get(k) || []) { if (usedE.has(ei)) continue; const pts = [nodes[k]]; let cur = k, e = ei, dl = 0, dn = 0, ln = 0;
      while (true) { usedE.add(e); const E2 = edges[e]; const nx = E2.u === cur ? E2.v : E2.u; const L = dist(E2.p.a, E2.p.b); ln += L; if (E2.p.dashed) { dl += L; dn += E2.p.dashLen * L; }
        pts.push(nodes[nx]); cur = nx; if (term(nx)) break; const nxt = (adj.get(nx) || []).find(q => !usedE.has(q)); if (nxt == null) break; e = nxt; }
      const a = endOf(k), b = endOf(cur); if (!a) open.push(nodes[k]); if (!b) open.push(nodes[cur]);
      pipes.push({ pts: simplifyPts(pts), dashed: dl > 0.5 * ln, dashLen: dl ? dn / dl : 0, a, b }); } }
  return { pipes, nodes, ports, open, dropped, dots };
}
// perpendicular distance from point q to the infinite line through piece p
function segLine(q: number[], p: Piece) { const dx = p.b[0] - p.a[0], dy = p.b[1] - p.a[1]; const L = Math.hypot(dx, dy) || 1; return Math.abs((q[0] - p.a[0]) * dy - (q[1] - p.a[1]) * dx) / L; }
// gap between two collinear pieces along their direction (negative when they overlap)
function gapAlong(p: Piece, o: Piece) { const dx = p.b[0] - p.a[0], dy = p.b[1] - p.a[1]; const L = Math.hypot(dx, dy) || 1; const u = [dx / L, dy / L];
  const t = (q: number[]) => q[0] * u[0] + q[1] * u[1]; const p0 = Math.min(t(p.a), t(p.b)), p1 = Math.max(t(p.a), t(p.b)), o0 = Math.min(t(o.a), t(o.b)), o1 = Math.max(t(o.a), t(o.b));
  return Math.max(o0 - p1, p0 - o1); }
// drop middle points that lie on a straight run
function simplifyPts(pts: number[][]) { const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) { const a = out[out.length - 1], b = pts[i], c = pts[i + 1]; const cr = Math.abs((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / (dist(a, c) || 1); if (cr > 0.05) out.push(b); }
  out.push(pts[pts.length - 1]); return out; }
