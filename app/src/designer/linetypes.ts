// Line colours by use (pressure, return, work …). The user sets the colours and can add own uses.
// HYDRA works out the use of every fluid line from what it connects; a line can be set by hand (Pipe.use).
// Off by default: with it off, lines draw in ink exactly as before.
import * as S from '../store';
import { geomOf } from './geom';
import { netsOf, type Sheet, type Pipe } from './model';

export type LineUse = { id: string; name: string; color: string; builtin?: boolean };
export type LineColorPrefs = { on: boolean; exports: boolean; legend: boolean; uses: LineUse[]; set?: boolean }; // set: the user switched colours on or off themselves

// starting colours only — the user picks their own in Preferences › Line colours
export const BUILTIN_USES: LineUse[] = [
  { id: 'pressure', name: 'Pressure', color: '#D32F2F', builtin: true },
  { id: 'return', name: 'Return / tank', color: '#1565C0', builtin: true },
  { id: 'work', name: 'Work (to actuator)', color: '#EF6C00', builtin: true },
  { id: 'suction', name: 'Suction', color: '#2E7D32', builtin: true },
  { id: 'pilot', name: 'Pilot', color: '#8E24AA', builtin: true },
  { id: 'drain', name: 'Drain / leakage', color: '#00838F', builtin: true }
];
export const defaultLineColors = (): LineColorPrefs => ({ on: true, exports: false, legend: true, uses: BUILTIN_USES.map(u => ({ ...u })) });

/** the user's setting, filled up with any built-in use an older save lacks */
export function lineColorPrefs(p: any = S.prefs.value): LineColorPrefs {
  const lc = p?.lineColors; if (!lc) return defaultLineColors();
  const uses: LineUse[] = Array.isArray(lc.uses) ? lc.uses.filter((u: any) => u && u.id && u.name).map((u: any) => ({ ...u })) : [];
  BUILTIN_USES.forEach(b => { if (!uses.some(u => u.id === b.id)) uses.push({ ...b }); });
  // colours show unless the user switched them off themselves (settings saved before this had them off by default)
  return { on: lc.set ? !!lc.on : true, exports: !!lc.exports, legend: lc.legend !== false, uses, ...(lc.set ? { set: true } : {}) };
}
const isFluid = (sh: Sheet) => sh.type === 'hydraulic' || sh.type === 'pneumatic';

// ---------- automatic use of each line ----------
type Use = 'pressure' | 'return' | 'work' | 'suction' | 'pilot' | 'drain';
function portUse(sh: Sheet, cid: string, key: string): Use | null {
  const c = sh.components.find(x => x.id === cid); if (!c) return null; const g = geomOf(c.ref); const p = g.ports.find(x => x.key === key); if (!p) return null;
  if (g.cls === 'pump' || g.cls === 'source' || g.cls === 'pumpmotor') return p.role === 'suction' || p.role === 'vacuum' ? 'suction' : p.role === 'supply' || p.role === 'work' ? 'pressure' : p.role === 'drain' ? 'drain' : null;
  if (g.cls === 'tank' || g.cls === 'silencer' || g.cls === 'exhaust') return 'return';
  if (g.valve || g.cls === 'valve') return p.role === 'supply' ? 'pressure' : p.role === 'return' || p.role === 'exhaust' ? 'return' : p.role === 'drain' ? 'drain' : null;
  return null;
}
const ENDS = new Set(['pump', 'source', 'pumpmotor', 'tank', 'silencer', 'exhaust', 'cylinder', 'rotary', 'motor', 'accumulator']);
/** an actuator port or a valve work port (A, B …): the line is a work line */
function isWorkEnd(sh: Sheet, cid: string, key: string) {
  const c = sh.components.find(x => x.id === cid); if (!c) return false; const g = geomOf(c.ref);
  if (g.cls === 'cylinder' || g.cls === 'rotary' || g.cls === 'motor') return true;
  return !!(g.valve || g.cls === 'valve') && g.ports.find(p => p.key === key)?.role === 'work';
}
/** the two fluid ports of a part that oil or air simply passes through */
function passThrough(ref: string): [string, string] | null {
  const g = geomOf(ref); if (ENDS.has(g.cls)) return null; const f = g.ports.filter(p => p.domain !== 'electrical' && p.role !== 'pilot' && p.role !== 'drain');
  return f.length === 2 ? [f[0].key, f[1].key] : null;
}
const RANK: Use[] = ['suction', 'pressure', 'return', 'drain'];
const memo = new WeakMap<Sheet, Map<string, string>>();
/** the use HYDRA works out for a line: pump/supply side = pressure, valve T / tank / exhaust = return, otherwise work */
export function autoUse(sh: Sheet, pipeId: string): string | null {
  if (!isFluid(sh)) return null;
  let m = memo.get(sh);
  if (!m) {
    m = new Map(); const nets = netsOf(sh); const use = new Map<string, Use | null>(); const open = new Set<string>();
    for (const n of nets) {
      const found = new Set<Use>(); n.ports.forEach(q => { const u = portUse(sh, q.c, q.p); if (u) found.add(u); });
      const u = RANK.find(x => found.has(x)) || null; use.set(n.id, u);
      // a line with no pump, tank or valve P/T on it, and no actuator or valve work port, takes the use of the line
      // that feeds it through a two-port part (filter, regulator, check valve …), e.g. an air service unit chain
      if (!u && !n.ports.some(q => isWorkEnd(sh, q.c, q.p))) open.add(n.id);
    }
    const netOf = new Map<string, string>(); nets.forEach(n => n.ports.forEach(q => netOf.set(q.c + '|' + q.p, n.id)));
    for (let pass = 0, changed = true; changed && pass < 50; pass++) {
      changed = false;
      for (const c of sh.components) {
        const ps = passThrough(c.ref); if (!ps) continue; const [n1, n2] = ps.map(k => netOf.get(c.id + '|' + k));
        if (!n1 || !n2) continue;
        for (const [from, to] of [[n1, n2], [n2, n1]]) if (open.has(to) && !open.has(from) && use.get(from)) { use.set(to, use.get(from)!); open.delete(to); changed = true; }
      }
    }
    for (const n of nets) { const fluid = use.get(n.id) || 'work'; n.pipes.forEach(pid => { const p = sh.pipes.find(x => x.id === pid); if (!p) return; m!.set(pid, p.kind === 'pilot' ? 'pilot' : p.kind === 'drain' ? 'drain' : fluid); }); }
    memo.set(sh, m);
  }
  const p = sh.pipes.find(x => x.id === pipeId); if (!p) return null;
  return m.get(pipeId) || (p.kind === 'pilot' ? 'pilot' : p.kind === 'drain' ? 'drain' : 'work');
}
/** the use a line shows: set by hand if the use still exists, else the automatic one */
export function useOf(sh: Sheet, p: Pipe, lc = lineColorPrefs()): string | null {
  if (!isFluid(sh)) return null;
  if (p.use && lc.uses.some(u => u.id === p.use)) return p.use;
  return autoUse(sh, p.id);
}
export const useName = (id: string | null, lc = lineColorPrefs()) => lc.uses.find(u => u.id === id)?.name || id || '';
/** colour for a line, or null when line colours are off (draw in ink) */
export function lineColor(sh: Sheet, p: Pipe, lc = lineColorPrefs(), forExport = false): string | null {
  if (!lc.on || (forExport && !lc.exports) || !isFluid(sh)) return null;
  const u = useOf(sh, p, lc); return lc.uses.find(x => x.id === u)?.color || null;
}
/** uses that appear on a sheet, for the key */
export function usesOnSheet(sh: Sheet, lc = lineColorPrefs()): LineUse[] {
  if (!isFluid(sh)) return []; const ids = new Set(sh.pipes.map(p => useOf(sh, p, lc)).filter(Boolean) as string[]);
  return lc.uses.filter(u => ids.has(u.id));
}
/** every line joined to these lines (the whole connected line between parts) */
export function connectedLines(sh: Sheet, ids: string[]): string[] {
  const nets = netsOf(sh); const out = new Set<string>();
  ids.forEach(id => { const n = nets.find(q => q.pipes.includes(id)); (n ? n.pipes : [id]).forEach(x => out.add(x)); });
  return [...out];
}
export const newUseId = (lc: LineColorPrefs) => { let i = 1; while (lc.uses.some(u => u.id === 'u' + i)) i++; return 'u' + i; };
export const isHex = (s: string) => /^#[0-9a-fA-F]{6}$/.test(s);
