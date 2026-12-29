// Auto connect (EPLAN style): when a part is placed or moved and one of its open ports lines up exactly with an open
// port of another part of the same medium (hydraulic ↔ hydraulic, pneumatic ↔ pneumatic, electric ↔ electric),
// the two ports face each other and nothing stands between them, a straight line is drawn between them.
// Rules: straight lines only (same x or same y), the nearest aligned port wins, ports that already have a line are
// skipped, no line through another part's body, and never at or across a connector blocker (an invisible point the
// user puts on a port, or anywhere, to stop auto connect there without turning the feature off).
// Works on the sheet draft inside the placing / moving change, so the lines are part of the same Undo step.
import { uid } from '../util';
import { geomOf, xfBB } from './geom';
import { compPorts, endKey, simplify, type Sheet, type Pipe, type PortW } from './model';
import { isElecComp } from './mixed';

const TOL = 0.01;          // aligned: same x or y on the grid (positions are rounded to 0.01 mm)
const BLOCK_R = 0.6;       // a blocker within this distance of a port or of the path stops the line
const DIRV: Record<number, [number, number]> = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] };
export type Blk = { x: number; y: number; off?: boolean };
const segHit = (ax: number, ay: number, bx: number, by: number, px: number, py: number, r: number) => {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy; const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0; return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= r; };
// does the open segment cross the rectangle (shrunk a little so a port on its edge does not count)?
const crossesBox = (ax: number, ay: number, bx: number, by: number, b: number[]) => { const s = 0.3; const x0 = b[0] + s, y0 = b[1] + s, x1 = b[2] - s, y1 = b[3] - s; if (x0 >= x1 || y0 >= y1) return false;
  if (Math.abs(ay - by) < TOL) { if (ay <= y0 || ay >= y1) return false; const lo = Math.min(ax, bx), hi = Math.max(ax, bx); return hi > x0 && lo < x1; }
  if (ax <= x0 || ax >= x1) return false; const lo = Math.min(ay, by), hi = Math.max(ay, by); return hi > y0 && lo < y1; };
export function portBlocked(blk: Blk[], x: number, y: number) { return blk.some(b => !b.off && Math.hypot(b.x - x, b.y - y) <= BLOCK_R); }
export function lineKind(elec: boolean, a: PortW, b: PortW): Pipe['kind'] {
  if (elec) return a.role === 'power' && b.role === 'power' ? 'power' : 'wire';
  return a.role === 'pilot' || b.role === 'pilot' ? 'pilot' : a.role === 'drain' || b.role === 'drain' ? 'drain' : 'work';
}
export type Plan = { a: PortW; b: PortW; kind: Pipe['kind'] };
/** one name for a pair of ports, whichever end comes first */
export const pairKey = (a: { c: string; key: string }, b: { c: string; key: string }) => [a.c + ':' + a.key, b.c + ':' + b.key].sort().join('|');
export type AcOpts = { group?: boolean; skip?: Set<string> }; // skip: pairs (pairKey) left alone, e.g. ports that were lined up before a snap to grid
/** the lines auto connect would draw for these parts (moved: pairs inside the moved group are left alone) */
export function plan(sh: Sheet, ids: string[], o: AcOpts = {}): Plan[] {
  const elec = sh.type === 'electric'; const mine = new Set(ids); const blk = (sh.blockers || []) as Blk[];
  const used = new Set<string>(); (sh.pipes || []).forEach(p => [p.a, p.b].forEach(e => { if (e && 'c' in e) used.add(endKey(e)); }));
  // 0.8: a hydraulic / pneumatic sheet may hold electric parts too: their terminals auto connect to each other (a fluid
  // part's own electric terminals, e.g. a valve's solenoid, are wired by hand so neighbouring valves never get joined)
  const eparts = new Set((sh.components || []).filter(c => isElecComp(c)).map(c => c.id));
  const ports = (sh.components || []).flatMap(c => compPorts(c, undefined, sh.type)).filter(p => elec ? p.domain === 'electrical' : p.domain !== 'electrical' || eparts.has(p.c));
  const open = ports.filter(p => !used.has(`c:${p.c}:${p.key}`) && !portBlocked(blk, p.wx, p.wy));
  const boxes = (sh.components || []).map(c => ({ id: c.id, b: xfBB(c, geomOf(c.ref).bb) }));
  const out: Plan[] = []; const taken = new Set<string>(); const key = (p: PortW) => p.c + ':' + p.key;
  const starts = open.filter(p => mine.has(p.c)).sort((a, b) => ids.indexOf(a.c) - ids.indexOf(b.c) || a.key.localeCompare(b.key));
  for (const a of starts) {
    if (taken.has(key(a))) continue; const d = DIRV[((Math.round(a.wdir) % 360) + 360) % 360]; if (!d) continue;
    let best: { q: PortW; t: number } | null = null;
    for (const q of open) {
      if (q.c === a.c || taken.has(key(q)) || q.domain !== a.domain) continue;
      if (o.group && mine.has(q.c)) continue;                                   // both moved together: they were lined up before
      if (o.skip && o.skip.has(pairKey(a, q))) continue;                         // lined up before (and left unjoined)
      if ((((Math.round(q.wdir) - Math.round(a.wdir)) % 360) + 360) % 360 !== 180) continue; // facing each other
      const along = (q.wx - a.wx) * d[0] + (q.wy - a.wy) * d[1]; const across = Math.abs((q.wx - a.wx) * d[1] - (q.wy - a.wy) * d[0]);
      if (across > TOL || along <= 0.5) continue;
      if (best && along >= best.t) continue;
      if (boxes.some(x => x.id !== a.c && x.id !== q.c && crossesBox(a.wx, a.wy, q.wx, q.wy, x.b))) continue;  // a part in the way
      if (blk.some(b => !b.off && segHit(a.wx, a.wy, q.wx, q.wy, b.x, b.y, BLOCK_R))) continue;                // a blocker on the path
      best = { q, t: along };
    }
    if (!best) continue; taken.add(key(a)); taken.add(key(best.q)); out.push({ a, b: best.q, kind: lineKind(elec || a.domain === 'electrical', a, best.q) });
  }
  return out;
}
/** draws the planned lines on the sheet draft; returns how many */
export function apply(c: Sheet, ids: string[], o: AcOpts = {}) {
  const pl = plan(c, ids, o); if (pl.length && !c.pipes) c.pipes = [];
  pl.forEach(x => c.pipes.push({ id: uid('p'), kind: x.kind, a: { c: x.a.c, p: x.a.key }, b: { c: x.b.c, p: x.b.key }, pts: simplify([[x.a.wx, x.a.wy], [x.b.wx, x.b.wy]]) }));
  return pl.length;
}
