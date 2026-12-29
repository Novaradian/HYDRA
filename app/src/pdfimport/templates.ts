// Every HYDRA part turned into the same line form a PDF page is read into, so a drawn symbol can be compared with it.
import { geomOf, type Geom } from '../designer/geom';
import { svgToVec } from './svgvec';
import { segsOf, segGrid, samples, bbOf, nearest, dist, type Seg, type Grid } from './vec';
import { findShapes, anchorSize, type Anchor } from './shapes';

export type Tpl = { ref: string; name: string; domain: string; category: string; geom: Geom; segs: Seg[]; grid: Grid<Seg>; pts: number[][]; quick: number[][]; mid: number[][]; ends: number[][]; letters: { s: string; x: number; y: number }[]; pedge: boolean[]; ink: number; bb: number[]; anchors: Anchor[]; primary: Anchor | null };
export const TPL_TOL = 1.0;   // HYDRA mm a drawn line may sit away from the part's own line and still count

// the parts that are imported: fluid power symbols and HYDRA's off-sheet connector. Electrical symbols are matched
// too, only so that an electric page or a coil drawn next to a valve is recognised as such and left out.
export const isElec = (g: Geom) => g.domain === 'electrical' || g.domain === 'electric';
const usable = (g: Geom) => g.ready && g.kind !== 'missing' && g.kind !== 'asm';
export function wanted(g: Geom) { return usable(g) && !isElec(g); }

export function makeTpl(ref: string): Tpl | null {
  const g = geomOf(ref); if (!usable(g)) return null;
  const v = svgToVec(g.inner); const segs = segsOf(v).filter(s => !s.fill || true); if (!segs.length) return null;
  const pts = samples(segs, 0.6); const quick = pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 40)) === 0); const mid = pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 300)) === 0);
  const grid = segGrid(segs, 2);
  // free line ends: where the part's own lines stop and nothing of the part carries on (not at its connections)
  const ends: number[][] = [];
  segs.forEach(sg => { if (sg.curved || sg.fill) return; const L = dist(sg.a, sg.b); if (L < 1.5) return;
    for (const [p, q] of [[sg.b, sg.a], [sg.a, sg.b]]) { const d = [(p[0] - q[0]) / L, (p[1] - q[1]) / L];
      if (g.ports.some(pt => Math.hypot(pt.x - p[0], pt.y - p[1]) < 1.2)) continue;
      if (nearest(grid, p[0] + d[0] * 1.6, p[1] + d[1] * 1.6, 0.5) < 0.5 || nearest(grid, p[0] + d[0] * 3.2, p[1] + d[1] * 3.2, 0.5) < 0.5) continue;
      if (!ends.some(e => Math.hypot(e[0] - p[0], e[1] - p[1]) < 0.3 && e[2] * d[0] + e[3] * d[1] > 0.9)) ends.push([p[0], p[1], d[0], d[1]]); } });
  const letters = svgToVec(g.inner, { texts: true }).texts.filter(t => /^[A-Z]$/.test(t.s)).map(t => ({ s: t.s, x: t.x + t.w / 2, y: t.y - t.h / 2 }));
  const ink = segs.reduce((s, q) => s + Math.hypot(q.b[0] - q.a[0], q.b[1] - q.a[1]), 0);
  const anchors = findShapes(segs, v, { eps: 0.25, minSide: 3, maxSide: 200, maxRects: 400 });
  // primary anchor: the largest closed shape (a valve's whole row of boxes, a cylinder barrel, a pump circle)
  let primary: Anchor | null = null; for (const a of anchors) if (a.type !== 'tri' && a.type !== 'arc' && (!primary || a.w * a.h > primary.w * primary.h + 1e-6)) primary = a;
  if (!primary) for (const a of anchors) if (!primary || Math.max(a.w, a.h) > Math.max(primary.w, primary.h) + 1e-6) primary = a;
  // which sides of the part's box have a connection on them: pipes run along those sides on a drawing
  const bb = bbOf(pts); const pedge = [false, false, false, false];
  g.ports.forEach(pt => { if (Math.abs(pt.x - bb[0]) < 1) pedge[0] = true; if (Math.abs(pt.y - bb[1]) < 1) pedge[1] = true; if (Math.abs(pt.x - bb[2]) < 1) pedge[2] = true; if (Math.abs(pt.y - bb[3]) < 1) pedge[3] = true; });
  return { ref, name: g.name, domain: g.domain, category: g.category, geom: g, segs, grid, pts, quick, mid, ends, letters, pedge, ink, bb, anchors, primary };
}

let cache: { key: string; list: Tpl[] } | null = null;
export function templates(refs: string[]): Tpl[] {
  const key = refs.join('|'); if (cache && cache.key === key) return cache.list;
  const list = refs.map(makeTpl).filter(Boolean) as Tpl[]; cache = { key, list }; return list;
}
export const tplSize = (t: Tpl) => t.primary ? anchorSize(t.primary) : 0;
