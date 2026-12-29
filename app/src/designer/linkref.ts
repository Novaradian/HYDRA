// Unique part IDs, link references and cross-references (drawing-zone style, e.g. /2.3B).
// Every placed part gets a unique ID when it is placed: hydraulic H-0001 …, pneumatic P-0001 …, electric E-0001 …
// (three separate series, numbered across the whole project). IDs are never reused: the project registry keeps the
// highest number given in each series. Copies get new IDs. Older projects get IDs on load, in sheet / part order.
// A link reference joins two parts by their unique IDs (kept on both parts, so it shows on both); "Go to" opens the
// partner's sheet and centres it. Parts that share a machine tag (valve solenoid 1Y1 ↔ coil 1Y1 ↔ PLC output, a
// pressure switch ↔ its contact, a relay coil ↔ its contacts) are cross-referenced automatically ("via tag").
import { signal } from '@preact/signals';
import * as S from '../store';
import { geomOf, isConn, isAsm, mediumOf, hasSolenoid, simId, xfBB, type Geom } from './geom';
import * as E from './elec';
import { isWireKind } from './mixed';
import { zoneAt } from './ruler';
import type { Sheet, Comp } from './model';

// ---------- unique part IDs ----------
export type Dom = 'H' | 'P' | 'E';
export const DOM_NAME: Record<Dom, string> = { H: 'hydraulic', P: 'pneumatic', E: 'electric' };
export const PID_RE = /^([HPE])-(\d+)$/;
export function domOf(sh: { type?: string }, c: Comp): Dom | null {
  if (!c?.ref || isConn(c.ref) || isAsm(c.ref)) return null;
  if (sh.type === 'electric') return 'E';
  const g = geomOf(c.ref); if (g.domain === 'electrical') return 'E';
  const m = mediumOf(g, g.domain, sh.type); return m === 'pneumatic' ? 'P' : m === 'hydraulic' ? 'H' : sh.type === 'pneumatic' ? 'P' : 'H';
}
export const fmtPid = (d: Dom, n: number) => `${d}-${String(n).padStart(4, '0')}`;
const order = (p: any): string[] => { const ids = E.sheetsInOrder(p).filter((id: string) => p.circuits?.[id]); Object.keys(p.circuits || {}).forEach(id => { if (!ids.includes(id)) ids.push(id); }); return ids; };
/** a recipe that gives every part its unique ID (and repairs duplicated IDs), or null when nothing is missing */
export function fixIds(p: any, prev?: any): ((d: any) => void) | null {
  if (!p?.circuits) return null; if (prev && prev.circuits === p.circuits) return null;
  // after an edit only the sheets that changed are looked at (opening a project gives every part its ID)
  const changed = (sid: string) => !prev?.circuits || prev.circuits[sid] !== p.circuits[sid];
  const seen = new Map<string, string[]>(); const missing: [string, string][] = [];
  for (const sid of order(p)) { const sh = p.circuits[sid]; const ch = changed(sid); for (const c of (sh.components || [])) { if (!c || !c.id || !domOf(sh, c)) continue; const k = sid + '|' + c.id; if (!c.pid) { if (ch) missing.push([sid, c.id]); } else (seen.get(c.pid) || seen.set(c.pid, []).get(c.pid)!).push(k); } }
  const sidOf = (k: string) => k.slice(0, k.indexOf('|'));
  const dups = [...seen.entries()].filter(([, l]) => l.length > 1 && l.some(k => changed(sidOf(k))));
  if (!missing.length && !dups.length) return null;
  const before = new Map<string, string>(); // part → its ID before this change (keeps IDs of parts that were redrawn)
  if (prev?.circuits) Object.values(prev.circuits).forEach((sh: any) => (sh.components || []).forEach((c: any) => { if (c?.pid) before.set(sh.id + '|' + c.id, c.pid); }));
  return (d: any) => {
    const reg = d.registry || (d.registry = { nextId: 1, tags: {} }); const seq: Record<string, number> = { H: 0, P: 0, E: 0, ...(reg.partSeq || {}) };
    seen.forEach((_, pid) => { const m = PID_RE.exec(pid); if (m) seq[m[1]] = Math.max(seq[m[1]], +m[2]); });
    const used = new Set(seen.keys()); const give = (sh: any, c: any, keepFirst?: string) => { const dm = domOf(sh, c)!;
      if (keepFirst && !used.has(keepFirst) && PID_RE.exec(keepFirst)?.[1] === dm) { c.pid = keepFirst; used.add(keepFirst); return; }
      seq[dm] += 1; while (used.has(fmtPid(dm, seq[dm]))) seq[dm] += 1; c.pid = fmtPid(dm, seq[dm]); used.add(c.pid); };
    const comp = (k: string) => { const i = k.indexOf('|'); const sh = d.circuits[k.slice(0, i)]; return { sh, c: (sh?.components || []).find((x: any) => x.id === k.slice(i + 1)) }; };
    // a duplicated ID stays with the part that had it before; the copies get new ones (and lose their links)
    dups.forEach(([pid, keys]) => { const keeper = keys.find(k => before.get(k) === pid) || keys.find(k => !changed(sidOf(k))) || keys[0]; keys.filter(k => k !== keeper && changed(sidOf(k))).forEach(k => { const { sh, c } = comp(k); if (!c) return; delete c.xref; give(sh, c); }); });
    missing.forEach(([sid, cid]) => { const k = sid + '|' + cid; const { sh, c } = comp(k); if (c && !c.pid) give(sh, c, before.get(k)); });
    reg.partSeq = { H: seq.H, P: seq.P, E: seq.E };
  };
}
/** a project with every part's ID (returned as is when nothing was missing) */
export function withIds<T>(p: T, produceFn: (base: T, fn: (d: any) => void) => T): T { const f = fixIds(p); return f ? produceFn(p, f) : p; }
S.afterMutate.push((next, prev) => fixIds(next, prev));

// ---------- index: unique ID → part ----------
export type PartRef = { pid: string; sheet: string; comp: Comp; sh: Sheet; g: Geom };
const idxCache = new WeakMap<object, Map<string, PartRef>>();
export function index(p: any): Map<string, PartRef> {
  if (!p?.circuits) return new Map(); let m = idxCache.get(p.circuits); if (m) return m; m = new Map();
  for (const sid of order(p)) { const sh = p.circuits[sid]; (sh.components || []).forEach((c: Comp) => { if (c?.pid && !m!.has(c.pid)) m!.set(c.pid, { pid: c.pid, sheet: sid, comp: c, sh, g: geomOf(c.ref) }); }); }
  idxCache.set(p.circuits, m); return m;
}
export const sheetNo = (p: any, sid: string) => E.sheetsInOrder(p).indexOf(sid) + 1;
export const sheetLabel = (p: any, sid: string) => p?.nodes?.[sid]?.name || p?.circuits?.[sid]?.name || '';
/** Drawing-zone location of a part: /sheet.column row, e.g. /2.3B */
export function locOf(p: any, sid: string, c: Comp) { const sh = p.circuits[sid]; return `/${sheetNo(p, sid)}.${zoneAt(p, sh, c.x, c.y)}`; }

// ---------- machine-tag cross-references (read from the tags; nothing is stored) ----------
type Edge = { sheet: string; comp: string; why: string; soft?: boolean };
const tagCache = new WeakMap<object, Map<string, Edge[]>>();
export function tagGraph(p: any): Map<string, Edge[]> {
  if (!p?.circuits) return new Map(); let m = tagCache.get(p.circuits); if (m) return m; m = new Map(); const mm = m;
  const add = (a: { sheet: string; comp: string }, b: { sheet: string; comp: string }, why: string, soft = false) => { if (a.sheet === b.sheet && a.comp === b.comp) return;
    const put = (x: typeof a, y: typeof a) => { const k = x.sheet + '|' + x.comp; const l = mm.get(k) || mm.set(k, []).get(k)!; if (!l.some(e => e.sheet === y.sheet && e.comp === y.comp)) l.push({ sheet: y.sheet, comp: y.comp, why, soft }); }; put(a, b); put(b, a); };
  try {
    const sol = E.valveSolenoids(p), fl = E.fluidByTag(p); const parts = E.elecParts(p);
    // an electrical part and the fluid device it stands for (solenoid coil, pressure / temperature / level switch, pump motor, heater, position sensor)
    parts.forEach(e => { const lk = E.linkOf(p, e, { sol, fl }); if (lk?.target) add({ sheet: e.sheet.id, comp: e.comp.id }, lk.target, lk.text); });
    // a PLC input / output and the devices wired to it
    E.plcIo(p).forEach(r => r.devices.forEach(dv => add({ sheet: r.ref.sheet.id, comp: r.ref.comp.id }, { sheet: dv.ref.sheet.id, comp: dv.ref.comp.id }, `PLC ${r.dir === 'in' ? 'input' : 'output'} ${r.addr}`)));
    // a relay coil and its contacts (the electric sheet already prints this map, so it stays off the canvas text)
    const x = E.xref(p); x.contacts.forEach((list, tg) => { const co = x.coils.get(tg) || []; co.forEach(c => list.forEach(k => add({ sheet: c.sheet.id, comp: c.comp.id }, { sheet: k.ref.sheet.id, comp: k.ref.comp.id }, `relay ${tg}`, true))); });
  } catch { /* a sheet that is being drawn may be incomplete */ }
  tagCache.set(p.circuits, m); return m;
}

// ---------- the list in the part's properties ----------
export type Row = { kind: 'link' | 'tag'; pid: string; sheet: string; comp: string; tag: string; name: string; sheetName: string; loc: string; dom: Dom | null; why?: string; missing?: boolean; oneWay?: boolean; soft?: boolean };
export function rowsOf(p: any, sid: string, c: Comp): Row[] {
  const out: Row[] = []; const ix = index(p); const seen = new Set<string>();
  const mk = (kind: Row['kind'], sh: string, cc: Comp, extra: Partial<Row> = {}): Row => ({ kind, pid: cc.pid || '', sheet: sh, comp: cc.id, tag: cc.tag || '', name: geomOf(cc.ref).name, sheetName: sheetLabel(p, sh), loc: locOf(p, sh, cc), dom: domOf(p.circuits[sh], cc), ...extra });
  (c.xref || []).forEach(pid => { const r = ix.get(pid); if (!r) { out.push({ kind: 'link', pid, sheet: '', comp: '', tag: '', name: '', sheetName: '', loc: '', dom: (PID_RE.exec(pid)?.[1] as Dom) || null, missing: true }); return; }
    seen.add(r.sheet + '|' + r.comp.id); out.push(mk('link', r.sheet, r.comp, { oneWay: !(r.comp.xref || []).includes(c.pid || '') })); });
  (tagGraph(p).get(sid + '|' + c.id) || []).forEach(e => { if (seen.has(e.sheet + '|' + e.comp)) return; const cc = (p.circuits[e.sheet]?.components || []).find((x: Comp) => x.id === e.comp); if (!cc) return; seen.add(e.sheet + '|' + e.comp); out.push(mk('tag', e.sheet, cc, { why: e.why, soft: e.soft })); });
  return out;
}
/** parts that can be linked to this one, best first (the other domain first: a valve → its electric parts) */
export function candidates(p: any, sid: string, c: Comp, q: string, max = 8): PartRef[] {
  const ix = index(p); const mine = domOf(p.circuits[sid], c); const have = new Set(c.xref || []); const s = q.trim().toLowerCase();
  const list = [...ix.values()].filter(r => r.comp.pid !== c.pid && !have.has(r.pid) && (!s || r.pid.toLowerCase().includes(s) || (r.comp.tag || '').toLowerCase().includes(s) || r.g.name.toLowerCase().includes(s)));
  const rank = (r: PartRef) => (s && (r.pid.toLowerCase() === s || (r.comp.tag || '').toLowerCase() === s) ? 0 : 2) + ((domOf(r.sh, r.comp) === 'E') !== (mine === 'E') ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b) || a.pid.localeCompare(b.pid, undefined, { numeric: true })).slice(0, max);
}
/** what the Add box means: an exact unique ID, or a tag only one part has */
export function resolve(p: any, q: string): PartRef | null {
  const s = q.trim(); if (!s) return null; const ix = index(p); const byId = ix.get(s.toUpperCase()); if (byId) return byId;
  const hit = [...ix.values()].filter(r => (r.comp.tag || '').trim().toLowerCase() === s.toLowerCase()); return hit.length === 1 ? hit[0] : null;
}

// ---------- editing (one Undo step each) ----------
const findPid = (d: any, pid: string) => { for (const sh of Object.values(d.circuits || {}) as any[]) { const c = (sh.components || []).find((x: any) => x.pid === pid); if (c) return c; } return null; };
export function addLink(sid: string, compId: string, other: string): boolean {
  const p = S.project.value; const c = p?.circuits[sid]?.components.find((x: Comp) => x.id === compId); const o = index(p).get(other);
  if (!c?.pid) { S.toast('This part has no unique ID yet', 'warn'); return false; }
  if (!o) { S.toast(`No part has the ID ${other}`, 'warn'); return false; }
  if (o.pid === c.pid) { S.toast('A part cannot link to itself', 'warn'); return false; }
  if ((c.xref || []).includes(o.pid)) { S.toast(`${c.tag} is already linked to ${o.comp.tag} (${o.pid})`, 'info'); return false; }
  S.mutate(`Link ${c.tag} ↔ ${o.comp.tag}`, d => { const a = findPid(d, c.pid!), b = findPid(d, o.pid); if (!a || !b) return; a.xref = [...new Set([...(a.xref || []), b.pid])]; b.xref = [...new Set([...(b.xref || []), a.pid])]; });
  S.toast(`${c.tag} (${c.pid}) ↔ ${o.comp.tag} (${o.pid}) linked — shown on both parts`, 'ok'); return true;
}
export function removeLink(sid: string, compId: string, other: string) {
  const c = S.project.value?.circuits[sid]?.components.find((x: Comp) => x.id === compId); if (!c?.pid) return;
  S.mutate(`Remove link ${c.tag} ↔ ${other}`, d => { const a = findPid(d, c.pid!), b = findPid(d, other); if (a) { a.xref = (a.xref || []).filter((x: string) => x !== other); if (!a.xref.length) delete a.xref; } if (b) { b.xref = (b.xref || []).filter((x: string) => x !== c.pid); if (!b.xref.length) delete b.xref; } });
}

// ---------- go to a part on its sheet ----------
export const focusReq = signal<{ sheet: string; ids: string[]; n: number } | null>(null);
export function goTo(sheet: string, comp: string, sel?: (sheet: string, ids: string[]) => void) {
  const p = S.project.value; if (!p?.circuits[sheet]) { S.toast('That sheet is gone', 'warn'); return false; }
  sel?.(sheet, [comp]); S.openSheetTab(sheet); focusReq.value = { sheet, ids: [comp], n: (focusReq.peek()?.n || 0) + 1 }; return true;
}

// ---------- cross-reference check ----------
export type XIssue = { level: 'ok' | 'info' | 'warn' | 'err'; text: string; go?: { sheet: string; comp: string } };
const FLUID_SENSOR = /pswitch|pe_switch|vacswitch|tempswitch|thermo|tempctrl|levelswitch/;
export function check(p: any): XIssue[] {
  const out: XIssue[] = []; if (!p?.circuits) return out; const ix = index(p); const tg = tagGraph(p);
  // 0.8: an electric partner on any sheet (a mixed sheet too), or the valve's solenoid terminals wired on its own sheet
  const elecPartner = (sid: string, c: Comp) => (c.xref || []).some(x => ix.get(x) && domOf(ix.get(x)!.sh, ix.get(x)!.comp) === 'E') || (tg.get(sid + '|' + c.id) || []).some(e => { const cc = (p.circuits[e.sheet]?.components || []).find((x: Comp) => x.id === e.comp); return p.circuits[e.sheet]?.type === 'electric' || (!!cc && domOf(p.circuits[e.sheet], cc) === 'E'); })
    || (p.circuits[sid]?.pipes || []).some((w: any) => isWireKind(w.kind) && [w.a, w.b].some((q: any) => q && 'c' in q && q.c === c.id));
  let fluidChecked = 0, links = 0;
  for (const sid of order(p)) { const sh = p.circuits[sid]; for (const c of (sh.components || []) as Comp[]) { if (!c?.ref || isConn(c.ref) || isAsm(c.ref)) continue; const g = geomOf(c.ref); const dm = domOf(sh, c); const go = { sheet: sid, comp: c.id }; const where = `${sheetLabel(p, sid)} ${locOf(p, sid, c)}`;
    if (dm !== 'E' && sh.type !== 'electric') { const sol = hasSolenoid(g.valve); const sens = FLUID_SENSOR.test(simId(g));
      if (sol || sens) { fluidChecked++; if (!elecPartner(sid, c)) out.push({ level: 'warn', text: `${c.tag} (${c.pid || '—'}) ${sol ? 'has a solenoid' : 'is a switch / sensor'} but no linked electric part (coil, contact, relay or PLC) — ${where}`, go }); } }
    (c.xref || []).forEach(x => { links++; const r = ix.get(x);
      if (!r) { out.push({ level: 'err', text: `${c.tag} (${c.pid}) links to ${x}, which was deleted — remove the link`, go }); return; }
      if (!(r.comp.xref || []).includes(c.pid || '')) out.push({ level: 'warn', text: `${c.tag} (${c.pid}) → ${r.comp.tag} (${r.pid}) is one-way — add the link again to show it on both parts`, go });
      // a fluid part linked to an electric part with another tag
      const od = domOf(r.sh, r.comp); if ((dm === 'E') === (od === 'E') || (c.pid || '') > r.pid) return;
      const [f, fs, e] = dm === 'E' ? [r.comp, r.sh, c] : [c, sh, r.comp]; const fg = geomOf(f.ref);
      const ftags = new Set([String(f.tag || '').trim(), ...E.solenoidSides(fg).map(s => String(f.values?.['y' + s] || '').trim())].filter(Boolean));
      const et = String(e.tag || '').trim(); const watch = String(e.values?.watch || '').trim();
      if (et && !ftags.has(et) && watch !== f.tag && !E.isPlc(geomOf(e.ref))) out.push({ level: 'info', text: `Tag mismatch: ${f.tag} (${f.pid}) is linked to ${e.tag} (${e.pid}) — ${fs.type} tags ${[...ftags].join(', ')}`, go });
    }); } }
  const rank = { err: 0, warn: 1, info: 2, ok: 3 } as const; out.sort((a, b) => rank[a.level] - rank[b.level]);
  if (!out.length) out.push({ level: 'ok', text: `Cross-references in order (${links} link reference${links === 1 ? '' : 's'}, ${fluidChecked} solenoid / switch part${fluidChecked === 1 ? '' : 's'} checked)` });
  return out;
}

// ---------- cross-reference text on the drawing (partner sheet + zone next to a linked part) ----------
const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function xrefTexts(p: any, sh: Sheet): { comp: string; x: number; y: number; text: string; title: string; go: { sheet: string; comp: string } }[] {
  if (!p?.circuits?.[sh.id]) return []; const out: any[] = [];
  sh.components.forEach(c => { if (!c.pid && !c.xref) return; const rows = rowsOf(p, sh.id, c).filter(r => !r.missing && !r.soft); if (!rows.length) return;
    const g = geomOf(c.ref); const b = bbOf(c, g); const text = rows.slice(0, 3).map(r => r.loc).join('  ') + (rows.length > 3 ? ' …' : '');
    out.push({ comp: c.id, x: b[0], y: b[3] + 3.2, text, title: rows.map(r => `${r.tag} ${r.pid} · ${r.sheetName} ${r.loc}`).join('\n'), go: { sheet: rows[0].sheet, comp: rows[0].comp } }); });
  return out;
}
const bbOf = (c: Comp, g: Geom) => xfBB(c, g.bb);
export function xrefSvg(p: any, sh: Sheet, font = 'JetBrains Mono, Consolas, monospace') {
  return xrefTexts(p, sh).map(x => `<text x="${(Math.round(x.x * 100) / 100)}" y="${(Math.round(x.y * 100) / 100)}" font-size="2.1" fill="#0A64C2" font-family="${font}">${esc(x.text)}</text>`).join('');
}
