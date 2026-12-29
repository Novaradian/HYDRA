// Machine tags you can edit: one tag joins a fluid part (valve solenoid, pressure / temperature / level switch, heater,
// pump drive, cylinder end), its electrical part (coil, switch contact, sensor, contactor + motor) and its PLC address.
// "+" draws the missing electrical side as a rung on a "Tag links" electric sheet with the next free PLC address,
// "−" takes the electrical side off again (the fluid part stays), and a tag can be renamed everywhere in one step.
// Every change is one undo step. Programs keep working: Blocks programs store signal ids, so when a link moves a
// signal (for example a valve solenoid that was driven directly is now driven through a PLC output) the ids in every
// program are moved with it; Structured Text uses tag names, which a rename changes in the code too.
import { current } from 'immer';
import * as S from '../store';
import { geomOf, isConn, isAsm, type Geom } from './geom';
import * as E from './elec';
import { drawElec, ioSheets, type IO, type EP, type EDef } from '../machines/build';
import { signals } from '../plc/signals';
import { stName } from '../plc/st';
import { linkTag } from '../plc/cardspec';

const idOf = (g: Geom) => g.item?.simAs || g.item?.id || '';
export type Role = 'out' | 'in' | 'power';
type PowerItem = { tag: string; contactor: string; kw: number };
export type Gen = { kind: 'taglinks'; role: Role; list: any[]; sig: string };
const TITLE: Record<Role, string> = { out: 'Tag links — PLC outputs', in: 'Tag links — PLC inputs', power: 'Tag links — motor power' };
const PER: Record<Role, number> = { out: 11, in: 11, power: 4 };
const SW: [RegExp, string][] = [[/tempswitch|thermo|tempctrl/, 'std:e_tswitch'], [/levelswitch|level/, 'std:e_float'], [/pswitch|pe_switch|vacswitch/, 'std:e_pswitch']];
const symOf = (s: string) => s.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '');

/** What "+" would add for a tag, or why it can't */
export type AddPlan = { ok: true; role: Role; text: string; items: { role: Role; item: any }[] } | { ok: false; text: string };
/** What "−" would take off for a tag */
export type TagRemovalPlan = { ok: boolean; text: string; gen: { sheet: string; tags: string[] }[]; hand: { sheet: string; comps: string[] }[] };

function used(p: any) {
  const tags = new Set<string>(); const addrs = new Set<string>();
  Object.values(p.circuits || {}).forEach((c: any) => (c.components || []).forEach((x: any) => { if (isConn(x.ref) || isAsm(x.ref)) return; const g = geomOf(x.ref); const t = String(x.tag || '').trim();
    if (/^e_plc_(in|out)$/.test(idOf(g))) addrs.add(t.toUpperCase()); else if (t) tags.add(t);
    E.solenoidSides(g).forEach(s => { const y = String(x.values?.['y' + s] || '').trim(); if (y) tags.add(y); }); }));
  E.cardAddrs(p).forEach(a => addrs.add(a)); // 0.8: PLC card channels hold their addresses too
  // items waiting on generated sheets count too
  Object.values(p.circuits || {}).forEach((c: any) => { const gn: Gen | undefined = c.gen; if (gn?.kind !== 'taglinks') return; gn.list.forEach((it: any) => { if (it.addr) addrs.add(String(it.addr).toUpperCase()); if (it.dev?.[1]) tags.add(it.dev[1]); if (it.tag) tags.add(it.tag); if (it.contactor) tags.add(it.contactor); }); });
  return { tags, addrs };
}
const nextAddr = (addrs: Set<string>, k: 'I' | 'Q') => { for (let i = 0; i < 4096; i++) { const a = `${k}${Math.floor(i / 8)}.${i % 8}`; if (!addrs.has(a)) { addrs.add(a); return a; } } return k + '99.0'; };
const nextTag = (tags: Set<string>, pre: string) => { for (let i = 1; i < 999; i++) { const t = pre + i; if (!tags.has(t)) { tags.add(t); return t; } } return pre + Date.now() % 1000; };
const circuitNo = (tag: string) => (/^(\d+)/.exec(tag) || [])[1] || '';

export function planAdd(p: any, tag: string): AddPlan {
  tag = String(tag || '').trim(); if (!tag) return { ok: false, text: 'This row has no tag' };
  const parts = E.elecParts(p).filter(e => String(e.comp.tag || '').trim() === tag && !/^e_plc_/.test(idOf(e.g)));
  const u = used(p);
  const sol = E.valveSolenoids(p).filter(s => s.tag === tag);
  if (sol.length) {
    if (sol.length > 1) return { ok: false, text: `Two valve solenoids use ${tag}; give each its own tag first` };
    if (parts.some(e => idOf(e.g) === 'e_sol')) return { ok: false, text: `${tag} already has a solenoid coil` };
    const s = sol[0]; const addr = nextAddr(u.addrs, 'Q');
    return { ok: true, role: 'out', text: `Adds solenoid coil ${tag} on PLC output ${addr} (${s.valve.tag} solenoid ${s.side})`, items: [{ role: 'out', item: { addr, sym: `Y_${symOf(s.valve.tag)}_${s.side}`, dev: ['std:e_sol', tag] as EP } }] };
  }
  const fl = (E.fluidByTag(p).get(tag) || []);
  if (parts.length) return { ok: false, text: `${tag} already has an electrical part` };
  const sw = fl.find(x => SW.some(([re]) => re.test(idOf(x.g))));
  if (sw) { const ref = SW.find(([re]) => re.test(idOf(sw.g)))![1]; const addr = nextAddr(u.addrs, 'I');
    return { ok: true, role: 'in', text: `Adds switch contact ${tag} on PLC input ${addr} (${sw.g.name.split(',')[0].toLowerCase()})`, items: [{ role: 'in', item: { addr, sym: `B_${symOf(tag)}`, dev: [ref, tag] as EP } }] }; }
  const ht = fl.find(x => x.g.cls === 'heater');
  if (ht) { const addr = nextAddr(u.addrs, 'Q'); return { ok: true, role: 'out', text: `Adds heating element ${tag} on PLC output ${addr}`, items: [{ role: 'out', item: { addr, sym: `E_${symOf(tag)}`, dev: ['std:e_heater', tag, { p: +(ht.comp.values?.p ?? 1) || 1 }] as EP } }] }; }
  const dr = fl.find(x => x.g.cls === 'drive' && idOf(x.g) !== 'h_engine');
  if (dr) { const addr = nextAddr(u.addrs, 'Q'); const k = nextTag(u.tags, circuitNo(tag) + 'K'); const kw = Math.max(0.37, +(dr.comp.values?.p ?? 0) / 1000 || 4);
    return { ok: true, role: 'out', text: `Adds contactor coil ${k} on PLC output ${addr} and motor ${tag} with its starter on the power sheet`,
      items: [{ role: 'out', item: { addr, sym: `K_${symOf(tag)}`, dev: ['std:e_coil', k, { func: `${tag} motor on` }] as EP } }, { role: 'power', item: { tag, contactor: k, kw } as PowerItem }] }; }
  return { ok: false, text: fl.length ? `${tag} has no electrical side to add (only valve solenoids, switches, heaters and pump drives do)` : `Nothing on a fluid sheet has the tag ${tag}` };
}

/** "+ position sensor": a limit switch on a PLC input that sees a cylinder end */
export function planSensor(p: any, cyl: string, end: '+' | '-'): AddPlan {
  const c = (E.fluidByTag(p).get(cyl) || []).find(x => x.g.cls === 'cylinder' || x.g.cls === 'rotary'); if (!c) return { ok: false, text: `No cylinder ${cyl}` };
  const wend = end === '+' ? 'Extended (+)' : 'Retracted (−)';
  if (E.elecParts(p).some(e => E.POS_SENSORS.has(idOf(e.g)) && String(e.comp.values?.watch || '').trim() === cyl && String(e.comp.values?.wend || 'Extended (+)') === wend)) return { ok: false, text: `${cyl} ${end === '+' ? 'extended' : 'retracted'} already has a sensor` };
  const u = used(p); const tag = nextTag(u.tags, circuitNo(cyl) + 'S'); const addr = nextAddr(u.addrs, 'I');
  return { ok: true, role: 'in', text: `Adds limit switch ${tag} (${cyl} ${end === '+' ? 'extended' : 'retracted'}) on PLC input ${addr}`, items: [{ role: 'in', item: { addr, sym: `B_${symOf(cyl)}_${end === '+' ? 'out' : 'in'}`, dev: ['std:e_limit', tag, { watch: cyl, wend }] as EP } }] };
}

export function planRemove(p: any, tag: string): TagRemovalPlan {
  tag = String(tag || '').trim(); const gen: TagRemovalPlan['gen'] = []; const hand: TagRemovalPlan['hand'] = []; const what: string[] = [];
  const io = E.plcIo(p);
  Object.values(p.circuits || {}).forEach((c: any) => { const gn: Gen | undefined = c.gen; if (gn?.kind !== 'taglinks' || handEdited(c)) return;
    const hit = gn.list.filter((it: any) => it.dev?.[1] === tag || it.tag === tag); if (!hit.length) return;
    const tags = hit.map((it: any) => it.dev?.[1] || it.tag); gen.push({ sheet: c.id, tags });
    hit.forEach((it: any) => { what.push(it.addr ? `${it.dev[1]} on ${it.addr}` : `motor ${it.tag} and its starter`);
      // a pump drive's contactor coil goes with it
      if (it.contactor) Object.values(p.circuits).forEach((c2: any) => { const g2: Gen | undefined = c2.gen; if (g2?.kind === 'taglinks' && !handEdited(c2)) { const k = g2.list.filter((x: any) => x.dev?.[1] === it.contactor); if (k.length) { gen.push({ sheet: c2.id, tags: [it.contactor] }); k.forEach((x: any) => what.push(`${it.contactor} on ${x.addr}`)); } } }); }); });
  const genSheets = new Set(gen.map(g => g.sheet));
  E.elecParts(p).forEach(e => { if (genSheets.has(e.sheet.id) || String(e.comp.tag || '').trim() !== tag || /^e_plc_/.test(idOf(e.g))) return;
    let h = hand.find(x => x.sheet === e.sheet.id); if (!h) hand.push(h = { sheet: e.sheet.id, comps: [] }); h.comps.push(e.comp.id);
    // the PLC card that only switches this part goes too
    io.filter(r => r.devices.length && r.devices.every(d => d.ref.comp.id === e.comp.id) && r.ref.sheet.id === e.sheet.id).forEach(r => { h!.comps.push(r.ref.comp.id); what.push(`${e.g.name.split(',')[0].toLowerCase()} ${tag} and PLC ${r.dir === 'in' ? 'input' : 'output'} ${r.addr}`); });
    if (!io.some(r => r.devices.length && r.devices.every(d => d.ref.comp.id === e.comp.id))) what.push(`${e.g.name.split(',')[0].toLowerCase()} ${tag}`); });
  if (!gen.length && !hand.length) return { ok: false, text: `${tag} has no electrical part to take off`, gen, hand };
  return { ok: true, text: `Takes off ${what.join(', ')}. The fluid part stays.`, gen, hand };
}

// ---------- generated sheets ----------
const sigOf = (c: any) => (c.components || []).map((x: any) => x.id).sort().join(',') + '|' + (c.pipes || []).length;
export const handEdited = (c: any) => !!c?.gen && c.gen.sig !== sigOf(c);
function defFor(role: Role, list: any[]): EDef {
  if (role === 'power') return { texts: [[22, 20, TITLE.power]], rungs: [], power: list.map((m: PowerItem, i: number) => ({ label: 'L' + (i + 1), x: 70 + i * 90, parts: [['std:e_mpcb', m.tag.replace(/M/, 'Q') === m.tag ? 'Q' + m.tag : m.tag.replace(/M/, 'Q'), { i: Math.round(m.kw * 2) }], ['std:e_main_no', m.contactor], ['std:e_overload', 'F' + m.tag, { i: Math.round(m.kw * 1.9) }], ['std:e_motor3', m.tag, { p: m.kw * 1000 }]] as EP[] })) };
  return list.length ? ioSheets(TITLE[role], list as IO[], role)[0] : { texts: [[22, 20, TITLE[role]]], rungs: [] };
}
/** redraw a generated sheet from its list; parts that stay keep their ids (so PLC signal ids and links stay) */
function redraw(d: any, id: string) {
  const c = d.circuits[id]; const gn: Gen = c.gen; const g = drawElec(defFor(gn.role, gn.list));
  const old = new Map<string, any>(); (c.components || []).forEach((x: any) => old.set(`${x.ref}|${x.tag}`, x));
  const ren = new Map<string, string>();
  g.components.forEach((x: any) => { const o = old.get(`${x.ref}|${x.tag}`); if (o) { old.delete(`${x.ref}|${x.tag}`); ren.set(x.id, o.id); x.id = o.id; x.values = { ...x.values, ...(o.values || {}) }; if (o.desc) x.desc = o.desc; } });
  g.pipes.forEach((w: any) => [w.a, w.b].forEach((e: any) => { if (e && e.c && ren.has(e.c)) e.c = ren.get(e.c); }));
  c.components = g.components; c.pipes = g.pipes; c.junctions = g.junctions; c.texts = g.texts; c.enclosures = c.enclosures || [];
  c.gen = { ...gn, sig: '' }; c.gen.sig = sigOf(c);
}
function sheetFor(d: any, role: Role): string {
  const free = Object.values(d.circuits).find((c: any) => c.gen?.kind === 'taglinks' && c.gen.role === role && c.gen.list.length < PER[role] && !handEdited(c)) as any;
  if (free) return free.id;
  const n = Object.values(d.circuits).filter((c: any) => c.gen?.kind === 'taglinks' && c.gen.role === role).length;
  const name = TITLE[role] + (n ? ' ' + (n + 1) : '');
  const parentOf = () => { const el = Object.values(d.nodes).find((x: any) => x.type === 'sheet' && x.sheetType === 'electric') as any; if (el) return el.parent; const as = Object.values(d.nodes).find((x: any) => x.type === 'assembly') as any; return as ? as.id : d.rootId; };
  const node = S.mkNode('sheet', name, parentOf(), { sheetType: 'electric', size: 'A3', description: 'Drawn by Machine tags (+ / −). Parts that you move by hand stay; adding or removing a link redraws this sheet.' } as any);
  d.nodes[node.id] = node; d.nodes[node.parent!].children.push(node.id);
  d.circuits[node.id] = { id: node.id, type: 'electric', name, size: 'A3', components: [], pipes: [], junctions: [], texts: [], enclosures: [], connections: [], scale: 1, circuitNo: 1, designerVersion: 1, gen: { kind: 'taglinks', role, list: [], sig: '' } };
  return node.id;
}

/** after a change, move Blocks signal ids that a link moved (same tag, same direction) in every program */
function remapPrograms(d: any, before: any) {
  const a = signals(before); const b = signals(current(d)); const gone = a.sigs.filter(s => !b.byId.has(s.id)); const moved: [string, string][] = [];
  gone.forEach(s => { const c = b.sigs.filter(x => x.tag === s.tag && x.dir === s.dir && !a.byId.has(x.id)); const c2 = b.sigs.filter(x => x.tag === s.tag && x.dir === s.dir);
    if (c.length === 1) moved.push([s.id, c[0].id]); else if (!c.length && c2.length === 1) moved.push([s.id, c2[0].id]); });
  // a switch that is now read through a new PLC input: programs follow it there (it was read off the switch itself)
  b.sigs.filter(x => x.src === 'plc' && !a.byId.has(x.id)).forEach(x => a.sigs.filter(s => s.src === 'psw' && s.tag === x.tag && s.dir === x.dir).forEach(s => moved.push([s.id, x.id])));
  if (!moved.length) return 0; let n = 0;
  Object.keys(d.programs || {}).forEach(k => { const pr = d.programs[k]; const { code, ...rest } = current(pr); let j = JSON.stringify(rest); const j0 = j;
    moved.forEach(([o, nw]) => { j = j.split(JSON.stringify(o)).join(JSON.stringify(nw)); });
    if (j !== j0) { const nx = JSON.parse(j); Object.keys(nx).forEach(f => { pr[f] = nx[f]; }); n++; } });
  return n;
}

export function applyAdd(plan: AddPlan) {
  if (!plan.ok) { S.toast(plan.text, 'warn'); return false; } let first = '';
  const before = S.project.peek();
  S.mutate('Add tag link', d => { plan.items.forEach(({ role, item }) => { const id = sheetFor(d, role); if (!first && role !== 'power') first = id; d.circuits[id].gen.list.push(item); redraw(d, id); }); remapPrograms(d, before); });
  S.toast(plan.text + ' — Undo takes it back', 'ok'); return first;
}
export function applyRemove(plan: TagRemovalPlan) {
  if (!plan.ok) { S.toast(plan.text, 'warn'); return false; }
  const before = S.project.peek();
  S.mutate('Remove tag link', d => {
    plan.gen.forEach(g => { const c = d.circuits[g.sheet]; c.gen.list = c.gen.list.filter((it: any) => !g.tags.includes(it.dev?.[1] || it.tag)); redraw(d, g.sheet); });
    plan.hand.forEach(h => { const c = d.circuits[h.sheet]; const del = new Set(h.comps); c.components = c.components.filter((x: any) => !del.has(x.id)); c.pipes = (c.pipes || []).filter((w: any) => !(w.a?.c && del.has(w.a.c)) && !(w.b?.c && del.has(w.b.c))); });
    remapPrograms(d, before); });
  S.toast(plan.text + ' — Undo brings it back', 'ok'); return true;
}

/** rename a tag on every sheet, in the Tag links lists and in Structured Text code; refuses a tag that is taken */
export function planRename(p: any, from: string, to: string): { ok: boolean; text: string } {
  from = String(from || '').trim(); to = String(to || '').trim();
  if (!to) return { ok: false, text: 'The new tag is empty' }; if (to === from) return { ok: false, text: 'Same tag' };
  if (!/^[\w.+\-·]+$/u.test(to)) return { ok: false, text: 'Use letters, digits, - _ . + only' };
  if (used(p).tags.has(to)) return { ok: false, text: `${to} is already used` };
  return { ok: true, text: `Renames ${from} to ${to} on every sheet and in the programs` };
}
export function applyRename(p0: any, from: string, to: string) {
  const ck = planRename(p0, from, to); if (!ck.ok) { S.toast(ck.text, 'warn'); return false; }
  const re = new RegExp(`(^|[^A-Za-z0-9_])${stName(from)}(?![A-Za-z0-9_])`, 'gi'); const nm = stName(to);
  // 0.8: a PLC card's signals are named after its tag (_2K1_AI0): renaming the card renames them in Structured Text too
  const isCardTag = E.elecParts(p0).some(e => E.isCardPart(e.g) && String(e.comp.tag || '').trim() === from);
  const reCard = new RegExp(`(^|[^A-Za-z0-9_])${stName(from)}(?=_[A-Z])`, 'gi');
  S.mutate(`Rename tag ${from} → ${to}`, d => {
    Object.values(d.circuits).forEach((c: any) => { (c.components || []).forEach((x: any) => { if (isConn(x.ref) || isAsm(x.ref)) return; const g = geomOf(x.ref);
      if (!/^e_plc_(in|out)$/.test(idOf(g)) && String(x.tag || '').trim() === from) x.tag = to;
      if (E.isCardPart(g) && x.values) Object.keys(x.values).forEach(k => { if (!/^l\d$/.test(k)) return; const v = String(x.values[k] || '').trim(); if (linkTag(v) === from) x.values[k] = to + v.slice(from.length); }); // card Link fields
      E.solenoidSides(g).forEach(s => { if (String(x.values?.['y' + s] || '').trim() === from) x.values['y' + s] = to; });
      if (x.values && String(x.values.watch || '').trim() === from) x.values.watch = to; });
      if (c.gen?.kind === 'taglinks') { c.gen.list.forEach((it: any) => { if (it.dev?.[1] === from) it.dev[1] = to; if (it.tag === from) it.tag = to; if (it.contactor === from) it.contactor = to; if (it.dev?.[2]?.watch === from) it.dev[2].watch = to; }); c.gen.sig = sigOf(c); } });
    Object.values(d.programs || {}).forEach((pr: any) => { if (typeof pr.code === 'string' && pr.code) { pr.code = pr.code.replace(re, (_m: string, a: string) => a + nm); if (isCardTag) pr.code = pr.code.replace(reCard, (_m: string, a: string) => a + nm); } }); });
  S.toast(`Renamed ${from} to ${to}`, 'ok'); return true;
}

/** which programs use a tag's signal (Blocks by signal id, Structured Text by name) */
export function programsUsing(p: any, tag: string): string[] {
  const t = signals(p); const ids = t.sigs.filter(s => s.tag === tag).map(s => s.id); t.cyls.filter(c => c.tag === tag).forEach(c => ids.push(c.id));
  const re = new RegExp(`(^|[^A-Za-z0-9_])${stName(tag)}(_PLUS|_MINUS)?(?![A-Za-z0-9_])`, 'i');
  return Object.values(p.programs || {}).filter((pr: any) => { const { code, ...rest } = pr; const j = JSON.stringify(rest); return ids.some(id => j.includes(JSON.stringify(id))) || (typeof code === 'string' && re.test(code)); }).map((pr: any) => p.nodes?.[pr.id]?.name || pr.name || pr.id);
}
/** cylinders that can still get an end sensor */
export const cylinders = (p: any) => [...E.fluidByTag(p).entries()].filter(([, l]) => l.some(x => x.g.cls === 'cylinder' || x.g.cls === 'rotary')).map(([t]) => t).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
