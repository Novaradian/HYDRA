// Drop a part onto a line: the line is cut and runs through the part's two ports (check valve, throttle, filter, 2/2 valve …),
// or a one-port part (gauge, pressure switch, accumulator …) is teed off the line with a short branch.
// A directional valve (3/2, 4/2, 4/3, 5/2 …) or another part with more ports goes in with its inlet P (1) on the feeding side
// and its work port A (4, 2) on the far side; its other ports (B, T, pilots …) stay open for the user to draw.
// Suggestions ("slots") mark every straight line segment where the dragged part fits; the part snaps to the nearest one,
// or to the point of the line under the pointer. Pure functions over a sheet, so they work on project data and on drafts.
import { geomOf, xfPoint, xfDir, xfBB, isConn, isAsm, mediumOf, type Geom, type PortG } from './geom';
import { livePts, simplify, segDist, netsOf, endKey, LINE, allTags, nextTag, isInfinite, drawArea, type Sheet, type Pipe, type Comp, type End } from './model';
import * as LT from './linetypes';
import { uid } from '../util';

export type Fit = { mode: 'inline'; up: PortG; down: PortG; open?: PortG[] } | { mode: 'tee'; port: PortG; open?: PortG[] };
export type Slot = {
  mode: 'inline' | 'tee'; pipe: string; seg: number; x: number; y: number; rot: number;
  mark: number[];            // where the ring is drawn (on the line)
  segPts: number[][];        // the straight piece of line the part goes on
  upSide: 'a' | 'b';         // inline: which end of the line feeds the part (its inlet faces that way)
  side?: number;             // tee: which side of the line the part sits on (+1 / -1)
  j?: number[];              // tee: the new junction on the line
  portW?: number[];          // tee: the part's port
  pipeKind: Pipe['kind'];
};

const FLUID_KINDS = new Set(['work', 'pilot', 'drain']);
const NO_LINE = new Set(['drive', 'missing', 'connector']);
// parts that make the flow (suction / inlet on the feeding side, outlet on the far side); 0.8: they go on a line too
const SOURCES = new Set(['pump', 'pumpmotor', 'source', 'compressor', 'vacpump']);
const UP_NAMES = ['1', 'P', 'IN', 'X', 'S'], DOWN_NAMES = ['2', 'A', 'OUT', 'Y', 'T', 'B', '3', 'R'];
const MARGIN = 1;              // mm of line left on each side of the part
const TEE_OFF = 10;            // mm from the line to a teed part's port
const JOG = 5;                 // mm a line runs straight out of a port that is off the line before it turns back to it
const MAX_OFF = 12;            // mm a valve's work port may sit beside its inlet's axis
const NO_THROUGH = new Set(['cylinder', 'motor', 'rotary', 'tank', 'accumulator', 'intensifier', 'gauge', 'sensor', 'silencer', 'exhaust', 'vacuum', 'nozzle', 'receiver']);
const isUp = (p: PortG) => p.role === 'supply' || ['P', '1', 'IN'].includes(String(p.name).toUpperCase());
const DOWN_PREF = ['A', '4', '2', 'OUT', 'B', 'C'];
const isDown = (p: PortG) => !['P', '1', 'IN'].includes(String(p.name).toUpperCase()) && (p.role === 'work' || ['A', '2', '4', 'OUT'].includes(String(p.name).toUpperCase()));

const fluidPorts = (g: Geom, sheetType: string) => g.ports.filter(p => p.domain !== 'electrical' && mediumOf(g, p.domain, sheetType) === sheetType);
const dirVec = (d: number) => [Math.round(Math.cos(d * Math.PI / 180)), Math.round(Math.sin(d * Math.PI / 180))];
const rank = (p: PortG) => { const n = String(p.name).toUpperCase(); const u = UP_NAMES.indexOf(n), d = DOWN_NAMES.indexOf(n); return u >= 0 ? -10 + u : d >= 0 ? 10 + d : 0; };

/** how a part can go on a line of this sheet, or null when it can't (3 or more ports, electric, assemblies, pumps …) */
export function fitOf(ref: string, sheetType: string): Fit | null {
  if (!ref || ref.startsWith('tpl:') || isConn(ref) || isAsm(ref) || (sheetType !== 'hydraulic' && sheetType !== 'pneumatic')) return null;
  const g = geomOf(ref); if (!g.ready || NO_LINE.has(g.cls)) return null;
  const fp = fluidPorts(g, sheetType); if (!fp.length) return null;
  if (SOURCES.has(g.cls)) return pairFit(g, fp) || primaryTee(fp, g.ports);
  if (g.ports.filter(p => p.domain !== 'electrical').length === fp.length) { // 0.8: a valve's solenoid terminals are electric, not line ports
    if (fp.length === 1) return { mode: 'tee', port: fp[0] };
    if (fp.length === 2) { const [p, q] = fp;
      if (((p.dir + 180) % 360) === q.dir % 360) {
        const v = dirVec(p.dir); const dx = p.x - q.x, dy = p.y - q.y; const len = Math.hypot(dx, dy);
        if (len >= 2 && Math.abs(dx * v[1] - dy * v[0]) <= 0.01 && dx * v[0] + dy * v[1] > 0) { // ports face away from each other on one axis
          const up = rank(q) < rank(p) ? q : p, down = up === p ? q : p;
          return { mode: 'inline', up, down };
        }
      }
    }
  }
  // 0.8: every part with fluid ports goes on a line. Parts the rules above leave out (motors with a drain, cylinders,
  // tanks, pumps …) go in through two ports that face away from each other on one axis, the rest left open; a part
  // with no such pair is teed off the line by its main port (a cylinder by A, a tank by its return).
  return throughFit(g, fp) || pairFit(g, fp) || primaryTee(fp, g.ports);
}
/** which of two ports faces the feeding side: suctions and inlets first, a pump's outlet last */
const upScore = (g: Geom, p: PortG) => p.role === 'suction' || p.role === 'vacuum' ? -30 : SOURCES.has(g.cls) && p.role === 'supply' ? 30 : rank(p);
function pairFit(g: Geom, fp: PortG[]): Fit | null {
  const work = fp.filter(p => p.role !== 'pilot' && p.role !== 'drain');
  let best: { up: PortG; down: PortG; off: number; sc: number } | null = null;
  for (let i = 0; i < work.length; i++) for (let k = i + 1; k < work.length; k++) {
    let u = work[i], d = work[k]; if (((u.dir + 180) % 360) !== d.dir % 360) continue;
    if (upScore(g, d) < upScore(g, u)) [u, d] = [d, u];
    const v = dirVec(u.dir); const dx = d.x - u.x, dy = d.y - u.y; const along = -(dx * v[0] + dy * v[1]), off = Math.abs(dx * v[1] - dy * v[0]);
    if (along < 2 || off > MAX_OFF) continue;
    const sc = Math.abs(rank(u)) + Math.abs(rank(d));
    if (!best || off < best.off - 1e-6 || (Math.abs(off - best.off) < 1e-6 && sc < best.sc)) best = { up: u, down: d, off, sc }; }
  if (!best) return null; const rest = g.ports.filter(p => p !== best!.up && p !== best!.down && p.domain !== 'electrical');
  return rest.length ? { mode: 'inline', up: best.up, down: best.down, open: rest } : { mode: 'inline', up: best.up, down: best.down };
}
const TEE_PREF = ['A', 'P', '1', 'IN', 'T', 'R', 'B', '2', 'OUT', 'C', 'V'];
function primaryTee(fp: PortG[], all?: PortG[]): Fit | null {
  const score = (p: PortG) => { const i = TEE_PREF.indexOf(String(p.name).toUpperCase()); return (p.role === 'pilot' || p.role === 'drain' ? 100 : 0) + (i < 0 ? 50 : i); };
  const port = [...fp].sort((a, b) => score(a) - score(b))[0]; if (!port) return null; const rest = (all || fp).filter(p => p !== port && p.domain !== 'electrical');
  return rest.length ? { mode: 'tee', port, open: rest } : { mode: 'tee', port };
}
/** a directional valve or another part with several ports: inlet (P / 1) on the feeding side, work port (A / 4 / 2) on the far side */
function throughFit(g: Geom, fp: PortG[]): Fit | null {
  if (NO_THROUGH.has(g.cls) || fp.length < 2) return null;
  let best: { up: PortG; down: PortG; off: number; pref: number } | null = null;
  for (const u of fp) { if (!isUp(u) || u.role === 'pilot' || u.role === 'drain') continue; const v = dirVec(u.dir);
    for (const d of fp) { if (d === u || !isDown(d) || ['pilot', 'drain', 'return', 'exhaust', 'suction'].includes(d.role) || ((u.dir + 180) % 360) !== d.dir % 360) continue;
      const dx = d.x - u.x, dy = d.y - u.y; const along = -(dx * v[0] + dy * v[1]), off = Math.abs(dx * v[1] - dy * v[0]); // the inlet faces away from the work port
      if (along < 2 || off > MAX_OFF) continue;
      const pi = DOWN_PREF.indexOf(String(d.name).toUpperCase()); const pref = pi < 0 ? 9 : pi;
      if (!best || off < best.off - 1e-6 || (Math.abs(off - best.off) < 1e-6 && pref < best.pref)) best = { up: u, down: d, off, pref }; } }
  if (!best) return null;
  const open = g.ports.filter(p => p !== best!.up && p !== best!.down && p.domain !== 'electrical');
  return open.length || g.ports.length === fp.length ? { mode: 'inline', up: best.up, down: best.down, open } : { mode: 'inline', up: best.up, down: best.down };
}
/** the part goes in through two of several ports (the rest stay open), like a directional valve */
export const isThrough = (ref: string, sheetType: string) => { const f = fitOf(ref, sheetType); return !!(f && f.open); };

// ---------- which side of a line feeds it ----------
function portScore(sh: Sheet, cid: string, key: string): number {
  const c = sh.components.find(x => x.id === cid); if (!c) return 0; const g = geomOf(c.ref); const p = g.ports.find(x => x.key === key); if (!p) return 0;
  if (g.cls === 'pump' || g.cls === 'source') return p.role === 'suction' || p.role === 'vacuum' ? -3 : p.role === 'supply' || p.role === 'work' ? 3 : 0;
  if (g.cls === 'tank' || g.cls === 'silencer' || g.cls === 'exhaust') return -2;
  if (g.valve || g.cls === 'valve') return p.role === 'supply' ? -1 : p.role === 'return' || p.role === 'work' ? 1 : 0;
  if (g.cls === 'cylinder' || g.cls === 'rotary' || g.cls === 'motor') return -1;
  const f = fitOf(c.ref, sh.type); if (f?.mode === 'inline') return f.up.key === key ? -1 : f.down.key === key ? 1 : 0;
  return 0;
}
const flowMemo = new WeakMap<Sheet, Map<string, 'a' | 'b'>>();
/** the end of a line that the flow most likely comes from (pump side, valve outlet …); 'a' when it can't tell */
export function upstreamEnd(sh: Sheet, pipeId: string): 'a' | 'b' {
  let m = flowMemo.get(sh); if (!m) { m = new Map(); flowMemo.set(sh, m); } const hit = m.get(pipeId); if (hit) return hit;
  const p = sh.pipes.find(x => x.id === pipeId); let res: 'a' | 'b' = 'a';
  if (p) {
    const nets = netsOf({ ...sh, pipes: sh.pipes.filter(x => x.id !== pipeId) } as Sheet);
    const score = (e: End) => { if (!e) return 0; const k = endKey(e); const n = nets.find(q => q.nodes.includes(k)); if (!n) return 'c' in e ? portScore(sh, e.c, e.p) : 0; return n.ports.reduce((s, q) => s + portScore(sh, q.c, q.p), 0); };
    if (score(p.b) > score(p.a)) res = 'b';
  }
  m.set(pipeId, res); return res;
}

// ---------- geometry ----------
const axisOf = (a: number[], b: number[]) => Math.abs(a[1] - b[1]) < 1e-6 && Math.abs(a[0] - b[0]) > 1e-6 ? 'h' : Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) > 1e-6 ? 'v' : null;
const rotFor = (dir: number, want: number) => { for (const r of [0, 90, 180, 270]) if (xfDir({ x: 0, y: 0, rot: r }, dir) === want) return r; return 0; };
const angleOf = (v: number[]) => (Math.round(Math.atan2(v[1], v[0]) * 180 / Math.PI) + 360) % 360;
const overlaps = (a: number[], b: number[]) => !(a[2] <= b[0] || a[0] >= b[2] || a[3] <= b[1] || a[1] >= b[3]);
function clear(sh: Sheet, ref: string, x: number, y: number, rot: number, skip?: string) {
  const bb = xfBB({ x, y, rot }, geomOf(ref).bb); const box = [bb[0] + .5, bb[1] + .5, bb[2] - .5, bb[3] - .5];
  if (!isInfinite(sh)) { const a = drawArea(sh); if (bb[0] < a[0] || bb[1] < a[1] || bb[2] > a[2] || bb[3] > a[3]) return false; }
  return !sh.components.some(c => c.id !== skip && overlaps(box, xfBB(c, geomOf(c.ref).bb)));
}
/** inline slot on segment (a, b) of a line with the part's port midpoint near `along` (coordinate on the segment's axis) */
function inlineAt(sh: Sheet, ref: string, f: Extract<Fit, { mode: 'inline' }>, p: Pipe, seg: number, pts: number[][], along: number, flip: boolean, grid: number, skip?: string): Slot | null {
  const a = pts[seg], b = pts[seg + 1]; const ax = axisOf(a, b); if (!ax) return null;
  let up = upstreamEnd(sh, p.id); if (flip) up = up === 'a' ? 'b' : 'a';
  // flow along the polyline: from a to b when a feeds it
  const fwd = up === 'a' ? [b[0] - a[0], b[1] - a[1]] : [a[0] - b[0], a[1] - b[1]];
  const want = angleOf(fwd.map(Math.sign));
  const rot = rotFor(f.down.dir, want); const i = ax === 'h' ? 0 : 1, o = 1 - i;
  const ru = xfPoint({ x: 0, y: 0, rot }, f.up.x, f.up.y), rd = xfPoint({ x: 0, y: 0, rot }, f.down.x, f.down.y);
  // the stretch of line the part takes: from its inlet to its outlet, plus a short jog when the outlet sits beside the line
  const jog = Math.abs(rd[o] - ru[o]) > 1e-6 ? JOG * Math.sign(rd[i] - ru[i]) : 0;
  const e2 = rd[i] + jog; const rm = [0, 0]; rm[i] = (ru[i] + e2) / 2; rm[o] = ru[o]; const half = Math.abs(e2 - ru[i]) / 2;
  const lo = Math.min(a[i], b[i]) + MARGIN + half, hi = Math.max(a[i], b[i]) - MARGIN - half; if (lo > hi + 1e-6) return null;
  const want0 = along - rm[i]; let cAlong = Math.round(want0 / grid) * grid;
  if (cAlong + rm[i] < lo - 1e-6 || cAlong + rm[i] > hi + 1e-6) { // keep the part on this piece of line, on the grid where it can be
    const c1 = Math.ceil((lo - rm[i]) / grid) * grid, c2 = Math.floor((hi - rm[i]) / grid) * grid;
    cAlong = c1 <= c2 + 1e-6 ? (Math.abs(c1 - want0) <= Math.abs(c2 - want0) ? c1 : c2) : (lo + hi) / 2 - rm[i];
  }
  const c = [0, 0]; c[i] = Math.round((cAlong) * 100) / 100; c[o] = Math.round((a[o] - rm[o]) * 100) / 100;
  if (!clear(sh, ref, c[0], c[1], rot, skip)) return null;
  const mark = [0, 0]; mark[i] = c[i] + rm[i]; mark[o] = a[o];
  return { mode: 'inline', pipe: p.id, seg, x: c[0], y: c[1], rot, mark, segPts: [a, b], upSide: up, pipeKind: p.kind };
}
function teeAt(sh: Sheet, ref: string, f: Extract<Fit, { mode: 'tee' }>, p: Pipe, seg: number, pts: number[][], along: number, side: number, grid: number, skip?: string): Slot | null {
  const a = pts[seg], b = pts[seg + 1]; const ax = axisOf(a, b); if (!ax) return null; const i = ax === 'h' ? 0 : 1, o = 1 - i;
  const lo = Math.min(a[i], b[i]) + 3, hi = Math.max(a[i], b[i]) - 3; if (lo > hi) return null;
  let jA = Math.round(along / grid) * grid; if (jA < lo) jA = Math.ceil(lo / grid) * grid; if (jA > hi) jA = Math.floor(hi / grid) * grid; if (jA < lo - 1e-6 || jA > hi + 1e-6) jA = (lo + hi) / 2;
  const j = [0, 0]; j[i] = jA; j[o] = a[o];
  const n = [0, 0]; n[o] = side; // from the line toward the part
  const pw = [j[0] + n[0] * TEE_OFF, j[1] + n[1] * TEE_OFF];
  const rot = rotFor(f.port.dir, angleOf([-n[0], -n[1]])); const rp = xfPoint({ x: 0, y: 0, rot }, f.port.x, f.port.y);
  const x = Math.round((pw[0] - rp[0]) * 100) / 100, y = Math.round((pw[1] - rp[1]) * 100) / 100;
  if (!clear(sh, ref, x, y, rot, skip)) return null;
  return { mode: 'tee', pipe: p.id, seg, x, y, rot, mark: j, segPts: [a, b], upSide: 'a', side, j, portW: pw, pipeKind: p.kind };
}
const linePipes = (sh: Sheet) => sh.pipes.filter(p => FLUID_KINDS.has(p.kind));

/** every place on the sheet where the part fits (one per straight piece of line), for the rings */
export function slotsFor(sh: Sheet, ref: string, grid: number, skip?: string, max = 80): Slot[] {
  const f = fitOf(ref, sh.type); if (!f) return []; const out: Slot[] = [];
  for (const p of linePipes(sh)) {
    if (skip && [p.a, p.b].some(e => e && 'c' in e && e.c === skip)) continue;
    const pts = livePts(sh, p);
    for (let s = 0; s < pts.length - 1 && out.length < max; s++) {
      const a = pts[s], b = pts[s + 1]; const ax = axisOf(a, b); if (!ax) continue; const i = ax === 'h' ? 0 : 1; const m = (a[i] + b[i]) / 2; let got: Slot | null = null;
      for (let k = 0; k <= 12 && !got; k++) { const along = m + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * grid;
        got = f.mode === 'inline' ? inlineAt(sh, ref, f, p, s, pts, along, false, grid, skip) : (teeAt(sh, ref, f, p, s, pts, along, -1, grid, skip) || teeAt(sh, ref, f, p, s, pts, along, 1, grid, skip)); }
      if (got && !out.some(q => Math.hypot(q.mark[0] - got!.mark[0], q.mark[1] - got!.mark[1]) < 4)) out.push(got);
    }
  }
  return out;
}

/** the slot the part snaps to for a pointer at w: a ring nearby, else the point of the line under the pointer */
export function snapFor(sh: Sheet, ref: string, w: number[], grid: number, ringR: number, lineTol: number, slots: Slot[], flip = false, skip?: string): Slot | null {
  const f = fitOf(ref, sh.type); if (!f) return null;
  let best: Slot | null = null, bd = ringR;
  slots.forEach(s => { const d = Math.hypot(s.mark[0] - w[0], s.mark[1] - w[1]); if (d < bd) { bd = d; best = s; } });
  const redo = (s: Slot, along: number, side?: number) => { const p = sh.pipes.find(x => x.id === s.pipe)!; const pts = livePts(sh, p);
    return f.mode === 'inline' ? inlineAt(sh, ref, f, p, s.seg, pts, along, flip, grid, skip) : teeAt(sh, ref, f, p, s.seg, pts, along, side ?? s.side ?? -1, grid, skip); };
  if (best) { const s = best as Slot; const ax = axisOf(s.segPts[0], s.segPts[1])!; const i = ax === 'h' ? 0 : 1;
    if (f.mode === 'inline') return flip ? redo(s, s.mark[i]) || s : s;
    const side = Math.sign(w[1 - i] - s.mark[1 - i]) || (s.side ?? -1); return redo(s, s.mark[i], flip ? -side : side) || s; }
  // free snap: anywhere along a straight piece of line
  let hit: { p: Pipe; s: number; pts: number[][]; q: number[]; d: number } | null = null;
  for (const p of linePipes(sh)) { if (skip && [p.a, p.b].some(e => e && 'c' in e && e.c === skip)) continue; const pts = livePts(sh, p);
    for (let s = 0; s < pts.length - 1; s++) { const r = segDist(w[0], w[1], pts[s], pts[s + 1]); if (r.d < lineTol && (!hit || r.d < hit.d) && axisOf(pts[s], pts[s + 1])) hit = { p, s, pts, q: [r.x, r.y], d: r.d }; } }
  if (!hit) return null; const h = hit as { p: Pipe; s: number; pts: number[][]; q: number[]; d: number };
  const ax = axisOf(h.pts[h.s], h.pts[h.s + 1])!; const i = ax === 'h' ? 0 : 1;
  if (f.mode === 'inline') return inlineAt(sh, ref, f, h.p, h.s, h.pts, h.q[i], flip, grid, skip);
  const side = (Math.sign(w[1 - i] - h.q[1 - i]) || -1) * (flip ? -1 : 1);
  return teeAt(sh, ref, f, h.p, h.s, h.pts, h.q[i], side, grid, skip) || teeAt(sh, ref, f, h.p, h.s, h.pts, h.q[i], -side, grid, skip);
}

/** the line under the pointer when the part would fit a line but there is no room for it there (line too short, parts in the way) */
export function noRoomAt(sh: Sheet, ref: string, w: number[], lineTol: number, skip?: string): Pipe | null {
  if (!fitOf(ref, sh.type)) return null; let best: Pipe | null = null, bd = lineTol;
  for (const p of linePipes(sh)) { if (skip && [p.a, p.b].some(e => e && 'c' in e && e.c === skip)) continue; const pts = livePts(sh, p);
    for (let s = 0; s < pts.length - 1; s++) { const r = segDist(w[0], w[1], pts[s], pts[s + 1]); if (r.d < bd) { bd = r.d; best = p; } } }
  return best;
}
/** plain words for the line a slot is on, e.g. "working line 1P1.P – 1V1.P" */
export function lineName(sh: Sheet, s: Slot) {
  const p = sh.pipes.find(x => x.id === s.pipe); if (!p) return '';
  const end = (e: End) => { if (!e) return 'open end'; if ('j' in e) return 'junction'; const c = sh.components.find(x => x.id === e.c); if (!c) return '?'; const pt = geomOf(c.ref).ports.find(q => q.key === e.p); return `${c.tag}.${pt?.name ?? e.p}`; };
  const [u, d] = s.upSide === 'a' ? [p.a, p.b] : [p.b, p.a];
  const use = LT.useOf(sh, p); const nm = use ? (LT.BUILTIN_USES.some(b => b.id === use) ? use : LT.useName(use)) + ' line' : (LINE[p.kind]?.label || 'line').toLowerCase();
  return `${nm} ${end(u)} – ${end(d)}`;
}
export const tagPreview = (project: any, sh: Sheet, ref: string) => nextTag(allTags(project), sh.circuitNo || 1, geomOf(ref).letter);

// ---------- edits (run inside S.mutate on the draft sheet) ----------
/** split pipe `pipeId` at (x, y) with a new junction; returns the junction id */
export function splitPipe(c: Sheet, pipeId: string, x: number, y: number): string | null {
  const p = c.pipes.find(q => q.id === pipeId); if (!p) return null; const pts = livePts(c, p); let bi = -1, bd = 1e9;
  for (let i = 0; i < pts.length - 1; i++) { const r = segDist(x, y, pts[i], pts[i + 1]); if (r.d < bd) { bd = r.d; bi = i; } }
  if (bi < 0 || bd > 0.05) return null;
  const j = { id: uid('j'), x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 }; c.junctions.push(j);
  const A = simplify([...pts.slice(0, bi + 1), [j.x, j.y]]), B = simplify([[j.x, j.y], ...pts.slice(bi + 1)]);
  const oldB = p.b; p.pts = A; p.b = { j: j.id };
  c.pipes.push({ ...JSON.parse(JSON.stringify(p)), id: uid('p'), a: { j: j.id }, b: oldB, pts: B });
  return j.id;
}
/** connect a part that already stands at the slot's place into the line (cuts it, or tees it off) */
export function connectAtSlot(c: Sheet, comp: Comp, s: Slot): boolean {
  const p = c.pipes.find(q => q.id === s.pipe); if (!p) return false; const f = fitOf(comp.ref, c.type); if (!f || f.mode !== s.mode) return false;
  if (f.mode === 'tee') {
    const jid = splitPipe(c, p.id, s.j![0], s.j![1]); if (!jid) return false;
    const kind: Pipe['kind'] = f.port.role === 'pilot' ? 'pilot' : f.port.role === 'drain' ? 'drain' : p.kind;
    const pw = xfPoint(comp, f.port.x, f.port.y);
    c.pipes.push({ id: uid('p'), kind, a: { c: comp.id, p: f.port.key }, b: { j: jid }, pts: simplify([pw, s.j!]), ...(p.size ? { size: p.size } : {}) });
    return true;
  }
  const pts = livePts(c, p); const seg = s.seg; if (seg < 0 || seg >= pts.length - 1) return false;
  const nearA = s.upSide === 'a' ? f.up : f.down, farA = s.upSide === 'a' ? f.down : f.up;
  const na = xfPoint(comp, nearA.x, nearA.y), fa = xfPoint(comp, farA.x, farA.y);
  // a port beside the line: the line runs straight out of it, then turns back onto the line
  const ax = axisOf(pts[seg], pts[seg + 1]); const o = ax === 'h' ? 1 : 0; const lineO = pts[seg][o];
  const route = (q: number[], pt: PortG) => { if (!ax || Math.abs(q[o] - lineO) < 1e-6) return [q]; const v = dirVec(xfDir(comp, pt.dir)); const k = [q[0] + v[0] * JOG, q[1] + v[1] * JOG]; const L = [0, 0]; L[1 - o] = k[1 - o]; L[o] = lineO; return [L, k, q]; };
  const first = simplify([...pts.slice(0, seg + 1), ...route(na, nearA)]), second = simplify([...route(fa, farA).reverse(), ...pts.slice(seg + 1)]);
  const oldB = p.b; const copy = JSON.parse(JSON.stringify(p));
  p.pts = first; p.b = { c: comp.id, p: nearA.key };
  c.pipes.push({ ...copy, id: uid('p'), a: { c: comp.id, p: farA.key }, b: oldB, pts: second });
  return true;
}
/** turn an in-line part round so the flow goes through it the other way; the line stays where it is */
export function canReverse(sh: Sheet, comp: Comp) {
  const f = fitOf(comp.ref, sh.type); if (!f || f.mode !== 'inline' || f.open) return false;
  const n = (k: string) => sh.pipes.filter(p => [p.a, p.b].some(e => e && 'c' in e && e.c === comp.id && e.p === k)).length;
  return n(f.up.key) === 1 && n(f.down.key) === 1;
}
export function reverseInLine(c: Sheet, comp: Comp): boolean {
  const f = fitOf(comp.ref, c.type); if (!f || f.mode !== 'inline' || f.open) return false;
  const u = xfPoint(comp, f.up.x, f.up.y); const rot = ((comp.rot || 0) + 180) % 360; const ru = xfPoint({ x: 0, y: 0, rot, mirror: comp.mirror }, f.down.x, f.down.y);
  comp.x = Math.round((u[0] - ru[0]) * 100) / 100; comp.y = Math.round((u[1] - ru[1]) * 100) / 100; comp.rot = rot;
  c.pipes.forEach(p => { [p.a, p.b].forEach(e => { if (e && 'c' in e && e.c === comp.id) e.p = e.p === f.up.key ? f.down.key : e.p === f.down.key ? f.up.key : e.p; }); });
  c.pipes.forEach(p => { if ([p.a, p.b].some(e => e && 'c' in e && e.c === comp.id)) p.pts = simplify(livePts(c, p)); });
  return true;
}
/** a part whose ports have no lines yet (it can be dragged onto a line) */
export const unconnected = (sh: Sheet, id: string) => !sh.pipes.some(p => [p.a, p.b].some(e => e && 'c' in e && e.c === id));
