// 0.8: which sheets run together when Simulate is pressed.
// Each circuit runs on its own. Another sheet joins the run only when they are linked by tags:
//  - fluid sheet ↔ electric sheet: a solenoid tag set on a valve (Solenoid a / b tag), a motor tag that matches a drive,
//    a sensor watching an actuator, or any electric device with the same tag as a fluid part (pressure switch 1S1 …)
//  - electric sheet ↔ electric sheet: the same device tag on both (coil 1K1 here, its contacts there) or a shared net
//    label that is not a supply / 0 V name (every sheet with its own "+24V" label has its own supply)
//  - fluid sheet ↔ fluid sheet: assemblies (Port X interface ports), as before
// A sheet runs from the pump / motor (or supply) drawn on it. A sheet with none still runs alone, with nothing supplied;
// a machine sheet joins circuit sheets to the power-unit sheet (Port X assemblies), which differs machine by machine.
import * as E from './elec';
import { flatten } from './asm';
import { geomOf, isConn, isAsm } from './geom';
import { fluidView, hasElecContent } from './mixed';

const SUPPLY_LABEL = /^(\+?\s*\d+(?:[.,]\d+)?\s*V\s*(AC|DC)?|L\+|L\d?|0\s*V|M|L-|L−|N|GND|0|−|-|PE)$/i;
const tagOf = (c: any) => String(c?.tag || '').trim();
const sheetName = (p: any, id: string) => p?.nodes?.[id]?.name || p?.circuits?.[id]?.name || id;
export { sheetName };

/** the fluid sheets a run of `sheetId` covers: the sheet and every assembly inside it */
export function runSheets(p: any, sheetId: string): Set<string> {
  const out = new Set<string>([sheetId]); try { flatten(p, sheetId).els.forEach(e => out.add(e.sheet)); } catch { /* the sheet is checked when it runs */ }
  return out;
}
/** tags a fluid run answers to: its part tags and the solenoid tags set on its valves */
function fluidTags(p: any, sheets: Set<string>): Set<string> {
  const t = new Set<string>();
  sheets.forEach(id => { const sh0 = p?.circuits?.[id]; if (!sh0 || E.isElec(sh0)) return; const sh = fluidView({ ...sh0, components: sh0.components || [], pipes: sh0.pipes || [] }); (sh.components || []).forEach((c: any) => {
    if (isConn(c.ref) || isAsm(c.ref)) return; const tg = tagOf(c); if (tg) t.add(tg);
    ['ya', 'yb'].forEach(k => { const v = String(c.values?.[k] || '').trim(); if (v) t.add(v); }); }); });
  return t;
}
/** is this electric device tag-linked to a fluid part in `tags`? */
function devLinked(c: any, tags: Set<string>): boolean {
  if (isConn(c.ref) || isAsm(c.ref)) return false; let g: any; try { g = geomOf(c.ref); } catch { return false; } if (E.isLabel(g)) return false;
  const tg = tagOf(c); const v = c.values || {};
  return (!!tg && tags.has(tg)) || (!!String(v.watch || '').trim() && tags.has(String(v.watch).trim())) || (!!String(v.drive || '').trim() && tags.has(String(v.drive).trim()));
}
/** electric sheets that run together: the given ones plus every electric sheet they share a device tag or a non-supply net label with */
export function elecGroup(p: any, start: Iterable<string>): Set<string> {
  const keys = new Map<string, Set<string>>(); const ofSheet = new Map<string, string[]>();
  E.elecSheets(p).forEach(sh => { const ks: string[] = [];
    sh.components.forEach((c: any) => { if (isConn(c.ref) || isAsm(c.ref)) return; const tg = tagOf(c); if (!tg) return; let g: any; try { g = geomOf(c.ref); } catch { return; } if (g.domain !== 'electrical') return;
      if (E.isLabel(g) && SUPPLY_LABEL.test(tg)) return; const k = (E.isLabel(g) ? 'net:' : 'tag:') + tg; ks.push(k); (keys.get(k) || keys.set(k, new Set()).get(k)!).add(sh.id); });
    ofSheet.set(sh.id, ks); });
  const out = new Set<string>(); const todo = [...start].filter(id => ofSheet.has(id));
  while (todo.length) { const id = todo.pop()!; if (out.has(id)) continue; out.add(id); (ofSheet.get(id) || []).forEach(k => keys.get(k)!.forEach(s => { if (!out.has(s)) todo.push(s); })); }
  return out;
}
/** electric sheets linked by tags to a fluid run of `sheetId` (empty: the fluid sheet runs alone) */
export function elecSheetsFor(p: any, sheetId: string): Set<string> {
  // 0.8: a sheet's own electric parts and wires (a mixed sheet) always run with it: it is one sheet
  const rs = runSheets(p, sheetId); const own = [...rs].filter(id => hasElecContent(p?.circuits?.[id]));
  const tags = fluidTags(p, rs);
  const seeds = [...own, ...(tags.size ? E.elecSheets(p).filter(sh => sh.components.some((c: any) => devLinked(c, tags))).map(sh => sh.id) : [])];
  return seeds.length ? elecGroup(p, seeds) : new Set();
}
/** the fluid sheet an electric run drives (most tag links; a machine sheet that holds the linked assembly wins a tie), or null: the electric sheets run alone */
export function fluidSheetFor(p: any, elec: Set<string>): string | null {
  const devs: any[] = []; elec.forEach(id => (p?.circuits?.[id]?.components || []).forEach((c: any) => devs.push(c)));
  let best: { id: string; n: number; size: number } | null = null;
  for (const sh of E.fluidSheets(p)) { if (!(sh.components || []).length) continue; const rs = runSheets(p, sh.id); const tags = fluidTags(p, rs); if (!tags.size) continue;
    const n = devs.filter(c => devLinked(c, tags)).length; if (!n) continue;
    if (!best || n > best.n || (n === best.n && rs.size > best.size)) best = { id: sh.id, n, size: rs.size }; }
  return best?.id || null;
}
/** kinds of simulated part that power a fluid circuit */
export const SOURCE_KINDS = new Set(['pump', 'compressor', 'source', 'vacpump', 'receiver', 'accumulator', 'charging']);
/** sheets that place `sheetId` as an assembly (where it gets its power from when it has none of its own) */
export function parentsOf(p: any, sheetId: string): string[] {
  const out: string[] = []; Object.keys(p?.circuits || {}).forEach(id => { const sh = p.circuits[id]; if ((sh?.components || []).some((c: any) => isAsm(String(c.ref || '')) && String(c.ref).split(':')[1] === sheetId)) out.push(id); });
  return out;
}

// ---------- 0.8 (Dec 28 evening): one mapping from a drawn part to its key in a running (whole-machine) simulation ----------
// A run of sheet `root` flattens every assembly placed on it (designer/asm.ts flatten): a part's key there is its
// instance path + its component id ("c_inst/c_part", "c_a/c_b/c_part" nested, "c_part" on the root sheet itself) and a
// line's key the path + "|" + its id. Every click, slider, Live box and motor row goes through these three functions.
const asmChild = (c: any) => { const r = String(c?.ref || ''); return isAsm(r) ? r.slice(r.indexOf(':') + 1) : null; };
/** every place each sheet runs in a run of `root`: sheet id → instance paths ('' for the root sheet itself) */
export function instancePaths(p: any, root: string): Map<string, string[]> {
  const out = new Map<string, string[]>(); if (!p?.circuits?.[root]) return out;
  const visit = (id: string, path: string, stack: string[]) => { (out.get(id) || out.set(id, []).get(id)!).push(path);
    (p.circuits[id]?.components || []).forEach((c: any) => { const ch = asmChild(c); if (!ch || stack.includes(ch) || !p.circuits[ch]) return; visit(ch, path + c.id + '/', [...stack, ch]); }); };
  visit(root, '', [root]); return out;
}
/** the key of a drawn part (or of a line, with pipe = true) on `sheet` at instance `path` */
export const partKey = (path: string, id: string, pipe = false) => path + (pipe ? '|' : '') + id;
/** the drawn part (or line) behind a key of a run of `root`: its sheet, instance path and component (or line id) */
export function partOfKey(p: any, root: string, key: string): { sheet: string; path: string; comp?: any; pipe?: string } | null {
  const bar = key.indexOf('|'); const head = bar >= 0 ? key.slice(0, bar) : key; const parts = head.split('/');
  const last = bar >= 0 ? null : parts.pop()!; let sheet = root, path = '';
  for (const id of parts) { if (!id) continue; const inst = (p?.circuits?.[sheet]?.components || []).find((c: any) => c.id === id); const ch = asmChild(inst); if (!ch || !p.circuits[ch]) return null; sheet = ch; path += id + '/'; }
  if (bar >= 0) return { sheet, path, pipe: key.slice(bar + 1) };
  const cid = String(last).split(':')[0]; const comp = (p?.circuits?.[sheet]?.components || []).find((c: any) => c.id === cid);
  return comp ? { sheet, path, comp } : null;
}
