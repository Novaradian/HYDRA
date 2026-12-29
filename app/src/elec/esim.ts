// Electric simulation in the app (milestone M4). The electric sheets are turned into a netlist for hydra-core's
// electric solver (crates/hydra-elec): nodes from the Electric Designer's connectivity (wires, junctions, terminals,
// net labels), parts from the symbols. The solver is event driven: it re-solves the network only when something
// switches, and reports the exact time of its next own change (a coil pulling in, a timer, a fuse melting, a drive
// reaching speed), which the fluid solver uses as a stop time.
//
// Links to the fluid sheets use the tag rules of designer/elec.ts and plc/link.ts:
//   valve solenoid coil 1Y1 → solenoid 1Y1 on the valve (driven by its real coil voltage)
//   position sensor watching 1A1 → 1A1's position; pressure / temperature / level switch → the fluid switch with its tag
//   motor 1M1 (or a VFD driving 1M1) → the pump driven by drive 1M1 runs at the motor's speed
//   PLC input / output symbols → the PLC program (when one runs), through elec/handle.ts
// Net labels named like +24V / 24V / L+ are 24 V DC supply rails, 0V / M / L- / N / GND are the reference,
// L / L1 / L2 / L3 are 230 V AC rails, so sheets drawn without a supply symbol still run.
import { geomOf, isConn, isAsm } from '../designer/geom';
import { defaults } from '../designer/fields';
import * as E from '../designer/elec';
import { pumpsOfMotor } from '../plc/link';
import { coreHandle } from '../engine/corehandle';
import { elecHandle, type ElecHandle } from './handle';
import { ELECSIM } from '../designer/sim';
import { libModel, cardModel, LIB_REFS, LIB_WIRING, LIB_ALIAS, type LibHost } from './libmodels';
import { CARD_IDS, type CardKind } from '../plc/cardspec';
import { BUS } from '../plc/cards';

const idOf = (g: any) => g?.item?.simAs || g?.item?.id || '';
export const volts = (x: any, d: number) => { if (typeof x === 'number' && isFinite(x)) return x; const m = /(\d+(?:[.,]\d+)?)/.exec(String(x ?? '')); return m ? parseFloat(m[1].replace(',', '.')) : d; };
const num = (x: any, d: number) => { const v = typeof x === 'number' ? x : parseFloat(String(x ?? '')); return isFinite(v) && v > 0 ? v : d; };
// rated power in kW: the Properties panel stores watts (base unit), samples write kW (5.5); above 200 it can only be watts
const kW = (x: any, d: number) => { const v = num(x, d); return v > 200 ? v / 1000 : v; };

const MOMENTARY = new Set(['e_pb_no', 'e_pb_nc', 'e_foot']);
const MAINTAINED = new Set(['e_selector', 'e_key', 'e_isolator']);
const NC_IDS = new Set(['e_pb_nc', 'e_estop', 'e_limit_nc']);
const CONTACTS: Record<string, { nc: boolean; timed: boolean }> = { e_no: { nc: false, timed: false }, e_main_no: { nc: false, timed: false }, e_nc: { nc: true, timed: false }, e_overload_nc: { nc: true, timed: false },
  e_ton_no: { nc: false, timed: true }, e_tof_no: { nc: false, timed: true }, e_ton_nc: { nc: true, timed: true }, e_tof_nc: { nc: true, timed: true } };
const FLUID_SWITCH: Record<string, RegExp> = { e_pswitch: /pswitch|pe_switch|vacswitch/, e_tswitch: /tempswitch|thermo|tempctrl/, e_float: /levelswitch|level/ };
const REF_NAMES = /^(0\s*V|M|L-|L−|N|GND|0|−|-)$/i;
const DC_RAIL = /^(\+?\s*(\d+(?:[.,]\d+)?)\s*V\s*(DC)?|L\+)$/i;
const AC_RAIL = /^L\d?$/i;

/** an operator device: `part` is its first solver part, `parts` (0.8) every part it switches together (two-hand
 *  buttons, ganged isolators, light-curtain channels); a 'select3' is a 1-0-2 selector whose two parts close in 1 and 2 */
export type OpDev = { comp: string; sheet: string; tag: string; part: string; parts?: string[]; kind: 'momentary' | 'maintained' | 'estop' | 'sensor' | 'select3'; nc: boolean; label: string };
export type NetBuild = { net: { nodes: number; gnd: number; parts: any[] }; ops: OpDev[]; issues: { level: 'info' | 'warn'; text: string }[]; partOf: Map<string, string[]>; compOf: Map<string, { sheet: string; comp: string; tag: string; id: string }>;
  /** 0.8: solver node of a net root (0 = the reference), for live wire colours */ nodeOf: (root: string) => number | null;
  /** 0.8 library models: resistances that follow the fluid side, readout units of meters, motors that follow a drive */
  live: { part: string; comp: string; tag: string; kind: 'pt100' | 'ptrans'; range?: number }[]; read: Map<string, 'A' | 'V' | 'mA' | 'Hz' | 'W'>; follows: Map<string, string>;
  /** 0.8: valve solenoids wired straight on a mixed sheet (their coil part, the valve, the side) */ vsol: { part: string; comp: string; side: 'a' | 'b' }[] };

/** the netlist of every electric sheet of the project */
export function buildNet(p: any, sheets?: Set<string> | null): NetBuild {
  const m = E.emodel(p); const parts: any[] = []; const ops: OpDev[] = []; const issues: NetBuild['issues'] = [];
  const partOf = new Map<string, string[]>(); const compOf = new Map<string, { sheet: string; comp: string; tag: string; id: string }>();
  // 0.8: only the electric sheets of this run (each circuit runs on its own; others join through tags)
  const els = E.elecParts(p).filter(e => !sheets || sheets.has(e.sheet.id));
  // reference nets: labels named 0V / N …, and the minus / N side of every supply symbol
  const refRoots = new Set<string>();
  const key = (e: E.ElRef, port: string) => m.netOf.get(`${e.sheet.id}|c:${e.comp.id}:${port}`) || `${e.sheet.id}|c:${e.comp.id}:${port}`;
  els.forEach(e => { const id = idOf(e.g); const g = e.g;
    if (E.isLabel(g) && REF_NAMES.test(String(e.comp.tag || '').trim())) refRoots.add(key(e, g.ports[0].key));
    if (id === 'e_dc' || id === 'e_motor_dc') { if (id === 'e_dc' && g.ports[1]) refRoots.add(key(e, g.ports[1].key)); }
    if (id === 'e_ac' && g.ports[1]) refRoots.add(key(e, g.ports[1].key));
    (LIB_REFS[id] || []).forEach(nm => { const q = g.ports.find(x => x.name === nm || x.key === nm); if (q) refRoots.add(key(e, q.key)); }); });
  const idx = new Map<string, number>(); let n = 1;
  const node = (root: string) => { if (refRoots.has(root)) return 0; let i = idx.get(root); if (i == null) { i = n++; idx.set(root, i); } return i; };
  const deg = (root: string) => (m.members.get(root) || []).length;
  const add = (e: E.ElRef, sfx: string, k: string, pins: number[], prm: any = {}, tag = '') => {
    const id = e.comp.id + sfx; parts.push({ id, k, tag, pins, p: prm }); (partOf.get(e.comp.id) || partOf.set(e.comp.id, []).get(e.comp.id)!).push(id);
    compOf.set(id, { sheet: e.sheet.id, comp: e.comp.id, tag: String(e.comp.tag || ''), id: LIB_ALIAS[idOf(e.g)] || idOf(e.g) }); return id; };
  const live: NetBuild['live'] = []; const read: NetBuild['read'] = new Map(); const drives: { part: string; nodes: number[] }[] = []; const vsol: NetBuild['vsol'] = [];
  /** the stock three-phase motor: one phase (the first connected winding) to the reference, rated phase current */
  const motor3 = (e: E.ElRef, P: string[], N: number[], tag: string, U: number, kw: number, iSet?: number, sfx = '') => {
    const conn = P.map((r, i) => ({ r, i })).filter(x => deg(x.r) > 1 || rails.has(x.r) || refRoots.has(x.r));
    if (!conn.length) { issues.push({ level: 'info', text: `${tag || idOf(e.g)}: not connected, not simulated` }); return null; }
    const uph = U > 300 ? U / Math.sqrt(3) : U;
    const id = add(e, sfx, 'motor', [N[conn[0].i], 0], { v: uph, i: iSet ?? kw * 1000 / (Math.sqrt(3) * U * 0.85), trun: 0.5 }, tag);
    if (conn.length < 3) issues.push({ level: 'info', text: `${tag || idOf(e.g)}: drawn single-line, simulated as one phase to the reference` });
    return id; };
  // supply rails from net labels
  const rails = new Set<string>();
  els.forEach(e => { if (!E.isLabel(e.g)) return; const nm = String(e.comp.tag || '').trim(); const root = key(e, e.g.ports[0].key); if (refRoots.has(root) || rails.has(root)) return;
    const dc = DC_RAIL.exec(nm); if (dc) { rails.add(root); add(e, ':rail', 'src', [node(root), 0], { v: dc[2] ? parseFloat(dc[2].replace(',', '.')) : 24 }); return; }
    if (AC_RAIL.test(nm)) { rails.add(root); add(e, ':rail', 'src', [node(root), 0], { v: 230 }); } });
  for (const e of els) {
    const id = idOf(e.g); const v = e.comp.values || {}; const tag = String(e.comp.tag || '').trim();
    // 0.8: a fluid part on a mixed sheet whose electric terminals are wired there: a valve's solenoid (terminals Ya1 / Ya2,
    // Yb1 / Yb2) is a solenoid coil that drives that valve directly, under the valve's solenoid tag (Values › Solenoid a / b)
    if (e.g.domain !== 'electrical') {
      (['a', 'b'] as const).forEach(sd => { const q1 = e.g.ports.find(q => q.key === `y${sd}1`), q2 = e.g.ports.find(q => q.key === `y${sd}2`); if (!q1 || !q2) return;
        const r1 = key(e, q1.key), r2 = key(e, q2.key); const wired = (r: string) => deg(r) > 1 || rails.has(r) || refRoots.has(r); if (!wired(r1) && !wired(r2)) return;
        const tg = String(v['y' + sd] || '').trim() || `${tag}.Y${sd}`;
        const part = add(e, ':y' + sd, 'coil', [node(r1), node(r2)], { v: volts(v.usol, 24), w: num(v.psol, 30), timer: '', delay: 2 }, tg); vsol.push({ part, comp: e.comp.id, side: sd }); });
      continue; }
    const P = e.g.ports.map(q => key(e, q.key)); const N = P.map(node);
    const label = `${tag || id}${v.func ? ' ' + v.func : ''}`;
    if (E.isLabel(e.g) || id === 'e_terminal' || id === 'e_plug' || id === 'e_earth' || id === 'e_pe' || LIB_WIRING.has(id)) continue;
    if (id === 'e_dc') { add(e, '', 'src', [N[0], 0], { v: volts(v.u, 24) }); continue; }
    if (id === 'e_ac') { add(e, '', 'src', [N[0], 0], { v: volts(v.u, 230) }); continue; }
    if (id === 'e_psu' || id === 'e_transformer') { add(e, '', 'src', [N[1], 0], { v: volts(v.u2 ?? v.uout, 24) }); issues.push({ level: 'info', text: `${tag || id}: the output is taken as always on (its input side is not checked)` }); continue; }
    if (MOMENTARY.has(id) || MAINTAINED.has(id) || id === 'e_estop') {
      const nc = NC_IDS.has(id); const closed = id === 'e_isolator' ? true : nc; add(e, '', 'sw', [N[0], N[1]], { closed });
      ops.push({ comp: e.comp.id, sheet: e.sheet.id, tag, part: e.comp.id, kind: id === 'e_estop' ? 'estop' : MOMENTARY.has(id) ? 'momentary' : 'maintained', nc, label }); continue; }
    if (CONTACTS[id]) { add(e, '', 'contact', [N[0], N[1]], { nc: CONTACTS[id].nc, timed: CONTACTS[id].timed }, tag); continue; }
    if (id === 'e_co') { add(e, ':nc', 'contact', [N[0], N[1]], { nc: true }, tag); add(e, ':no', 'contact', [N[0], N[2]], { nc: false }, tag); continue; }
    if (E.COIL_IDS.has(id)) { add(e, '', 'coil', [N[0], N[1]], { v: volts(v.u, 24), w: num(v.p, id === 'e_sol' ? 30 : 2.5), timer: id === 'e_coil_ton' ? 'on' : id === 'e_coil_tof' ? 'off' : '', delay: num(v.delay ?? v.t, 2) }, tag); continue; }
    if (id === 'e_lamp' || id === 'e_led' || id === 'e_buzzer') { add(e, '', 'lamp', [N[0], N[1]], { v: volts(v.u, 24), w: num(v.p, id === 'e_led' ? 0.5 : 1.2) }); continue; }
    if (id === 'e_resistor') { add(e, '', 'res', [N[0], N[1]], { r: num(v.r, 1000) }); continue; }
    if (id === 'e_heater') { const u = volts(v.u, 230); add(e, '', 'res', [N[0], N[1]], { r: u * u / num(v.p, 1000) }); continue; }
    if (id === 'e_motor3') { const U = volts(v.u, 400); const kw = kW(v.p, 1.1); const m3 = motor3(e, P, N, tag, U, kw, num(v.i, kw * 1000 / (Math.sqrt(3) * U * 0.85)));
      if (m3) { const x = parts.find(q => q.id === m3); x.p.trun = num(v.trun, 0.5); } continue; }
    if (id === 'e_motor_dc') { const U = volts(v.u, 24); add(e, '', 'motor', [N[0], N[1]], { v: U, i: num(v.i, kW(v.p, 0.1) * 1000 / U), trun: num(v.trun, 0.3) }, tag); continue; }
    if (id === 'e_fuse') { add(e, '', 'fuse', [N[0], N[1]], { in: num(v.i ?? v.in, 2) }); continue; }
    if (id === 'e_mcb' || id === 'e_mpcb') { add(e, '', 'breaker', [N[0], N[1]], { in: num(v.i ?? v.in, 10), char: String(v.char || (id === 'e_mpcb' ? 'D' : 'C')).slice(0, 1).toUpperCase(), mag: id === 'e_mpcb' ? 13 : undefined }); continue; }
    if (id === 'e_overload') { add(e, '', 'ovl', [N[0], N[1]], { in: num(v.i ?? v.in, 10), class: num(v.class, 10) }, tag); continue; }
    if (E.POS_SENSORS.has(id) || FLUID_SWITCH[id]) {
      const three = e.g.ports.length >= 3; const nc = NC_IDS.has(id);
      if (three) add(e, '', 'sensor3', [N[0], N[1], N[2]], {}); else add(e, '', 'sw', [N[0], N[1]], { closed: nc });
      ops.push({ comp: e.comp.id, sheet: e.sheet.id, tag, part: e.comp.id, kind: 'sensor', nc, label }); continue; }
    if (id === 'e_plc_in') { add(e, '', 'plc_in', [N[0]], { v: 24 }); continue; }
    if (id === 'e_plc_out') { add(e, '', 'plc_out', [N[0]], { v: 24 }); continue; }
    if (id === 'e_vfd') { add(e, '', 'vfd', N.slice(0, 9), { v: volts(v.u, 230), tup: num(v.tup, 2), tdown: num(v.tdown, 2), set: Math.min(1, num(v.speed, 100) / 100), kw: kW(v.p, 0.75) }, tag); continue; }
    if (id === 'e_servo') { add(e, '', 'servo', N.slice(0, 10), { v: volts(v.u, 230), vmax: num(v.vmax, 0.5), amax: num(v.amax, 2), tau: num(v.tau, 0.01), efmax: num(v.efmax, 0.01), pos1: Number(v.pos1 ?? 0.2) || 0, pos2: Number(v.pos2 ?? 0) || 0, kw: kW(v.p, 0.4) }, tag); continue; }
    // 0.8: a diode conducts from A (anode) to K (cathode) with a 0.7 V drop and blocks the other way (freewheel diodes
    // across coils therefore stay blocking, blocking diodes in OR circuits work); a capacitor carries no current in
    // these DC / 50 Hz control circuits once charged, so it is an open circuit (its charging time is not simulated)
    if (id === 'e_diode') { add(e, '', 'diode', [N[0], N[1]], { vf: num(v.vf, 0.7) }); continue; }
    if (id === 'e_capacitor') { add(e, '', 'res', [N[0], N[1]], { r: 1e12 }); issues.push({ level: 'info', text: `${tag || id}: capacitors are taken as open circuits (their charging time is not simulated)` }); continue; }
    // 0.8: PLC cards (plc/cards.ts computes their values; here their terminals)
    if (CARD_IDS[id]) {
      const byName = (nm: string) => e.g.ports.findIndex(q => q.name === nm || q.key === nm);
      const h: LibHost = { pin: nm => { const i = byName(nm); return i >= 0 ? N[i] : n++; }, dummy: () => n++, add: (sfx, k, pins, prm = {}, t = '') => add(e, sfx, k, pins, prm, t),
        op: () => { /* cards have no operator devices */ }, info: text => issues.push({ level: 'info', text }), motor3: () => null, live: () => { }, read: () => { }, drive: () => { } };
      const dflt = (() => { try { return defaults(e.g); } catch { return {}; } })() as any;
      cardModel(CARD_IDS[id], { ...dflt, ...v }, tag, h); continue;
    }
    // 0.8: library parts without a stock symbol to simulate as (elec/libmodels.ts)
    if (/^el_/.test(id)) {
      const byName = (nm: string) => { const i = e.g.ports.findIndex(q => q.name === nm || q.key === nm); return i >= 0 ? i : -1; };
      const h: LibHost = {
        pin: nm => { const i = byName(nm); return i >= 0 ? N[i] : n++; }, dummy: () => n++,
        add: (sfx, k, pins, prm = {}, t = '') => add(e, sfx, k, pins, prm, t),
        op: o => ops.push({ comp: e.comp.id, sheet: e.sheet.id, tag, part: o.parts[0], parts: o.parts, kind: o.kind, nc: !!o.nc, label }),
        info: text => issues.push({ level: 'info', text }),
        motor3: (names, U, kw, i) => { const ix = names.map(byName).filter(i => i >= 0); return motor3(e, ix.map(i => P[i]), ix.map(i => N[i]), tag, U, kw, i); },
        live: (part, kind, range) => live.push({ part, comp: e.comp.id, tag, kind, range }),
        read: kind => read.set(e.comp.id, kind),
        drive: (part, outs) => drives.push({ part, nodes: outs.map(byName).filter(i => i >= 0).map(i => N[i]).filter(x => x > 0) }) };
      // the library's own ratings (its specs), overridden by any field the user changed from its default
      const dflt = (() => { try { return defaults(e.g); } catch { return {}; } })() as any; const vv: any = {};
      (e.g.item?.specs || []).forEach((sp: any) => { vv[sp.key] = sp.value; }); Object.entries(v).forEach(([k2, x]) => { if (x !== '' && x != null && JSON.stringify(x) !== JSON.stringify(dflt[k2])) vv[k2] = x; });
      if (libModel(id, vv, tag, e.comp.id, h)) continue;
    }
    issues.push({ level: 'info', text: `${tag || id}: this part is drawn but not simulated electrically` });
  }
  // motors wired straight to a drive's U / V / W follow that drive's speed
  const follows = new Map<string, string>();
  drives.forEach(d => parts.filter(q => q.k === 'motor' && d.nodes.includes(q.pins[0])).forEach(q => follows.set(q.id, d.part)));
  if (!parts.some(x => x.k === 'src')) issues.push({ level: 'warn', text: 'No supply on the electric sheets: add a supply symbol or label the supply wire +24V and the return 0V' });
  const nodeOf = (root: string) => refRoots.has(root) ? 0 : idx.get(root) ?? null;
  return { net: { nodes: n, gnd: 0, parts }, ops, issues, partOf, compOf, nodeOf, live, read, follows, vsol };
}

type Pump = { pm: any; k: string; orig: number };
/** a running electric simulation, linked to the fluid simulation by tags */
export class ElecLink implements ElecHandle {
  active = true; el: any; b: NetBuild; sim: any; p: any; st: any = null; events: { t: number; part: string; text: string }[] = [];
  private sensors: { part: string; read: () => boolean; last?: boolean }[] = [];
  private sols: { coil: string; valve: any; side: 'a' | 'b' }[] = [];
  private pumps: { part: string; vfd: boolean; list: Pump[] }[] = [];
  private plcInPart = new Map<string, string>(); private plcOutPart = new Map<string, string>();
  private opState = new Map<string, boolean>(); private opPos = new Map<string, number>(); private touched = new Set<any>(); hook: any;
  private lives: { part: string; r: () => number; last?: number }[] = [];
  /** 0.8: motors started / stopped by hand from the fluid sheet (no start / stop button found in their circuit) */
  hand = new Map<string, boolean>();
  /** 0.8: pushbuttons pressed for a moment from the fluid sheet (motor start / stop), released at time t */
  private pend: { comp: string; t: number }[] = [];
  /** 0.8 fix: pumps whose motor is on an electric sheet but are left at their set speed (the run was started from a fluid sheet) */
  freePumps: { motor: string; pumps: string[] }[] = [];
  /** 0.8: the electric sheets in this run (null: all of them) */
  sheets: Set<string> | null;
  /** 0.8: PLC cards: their kind and values, output channels (command, relay times, short-circuit trip), safety relays */
  private cardCfg = new Map<string, { kind: CardKind; v: any; tag: string }>(); private partIds = new Set<string>();
  private outs = new Map<string, { comp: string; part: string; cmd: boolean; state: boolean; tcmd: number; ton: number; toff: number; relay: boolean; trip: boolean }>();
  private safe = new Map<string, { ok: boolean; c1: boolean; c2: boolean; flt: boolean; t0: number; rst: boolean }>();
  constructor(p: any, sim: any, core: any, o: { drivePumps?: boolean; sheets?: Set<string> | null } = {}) {
    this.p = p; this.sim = sim; this.sheets = o.sheets || null; this.b = buildNet(p, this.sheets); this.el = core.elec(this.b.net);
    const els = (sim?.els || []) as any[]; const acts = els.filter(e => e.kind === 'actuator');
    const actByTag = (tag: string) => acts.filter(e => e.tag === tag || e.tag.endsWith('/' + tag));
    const atEnd = (a: any, end: string, wpos = 0) => { const st = a.state; const tol = a.rot ? 0.02 : 0.002; return end.startsWith('Ret') ? st.x <= tol : end.startsWith('At') ? Math.abs(st.x - wpos) <= tol : st.x >= st.L - tol; };
    const fl = E.fluidByTag(p); const solRefs = E.valveSolenoids(p);
    for (const [part, c] of this.b.compOf) {
      const comp = this.findComp(c.sheet, c.comp); if (!comp) continue; const v = comp.values || {}; const id = c.id;
      if (E.POS_SENSORS.has(id) && String(v.watch || '').trim()) { const a = actByTag(String(v.watch).trim()); if (a.length) { const nc = NC_IDS.has(id); this.sensors.push({ part, read: () => { const x = atEnd(a[0], String(v.wend || 'Extended (+)'), +v.wpos || 0); return nc ? !x : x; } }); } }
      if (FLUID_SWITCH[id]) { const f = els.filter(e => e.el && (e.tag === c.tag || e.tag.endsWith('/' + c.tag)) && FLUID_SWITCH[id].test(idOf(e.el.g))); const nc = !!this.b.ops.find(o => o.comp === c.comp)?.nc;
        if (f.length) this.sensors.push({ part, read: () => { const x = !!f[0].read?.(sim)?.on; return nc ? !x : x; } }); }
      if (id === 'e_sol') solRefs.filter(s => s.tag === c.tag).forEach(s => els.filter(e => e.kind === 'valve' && e.el?.comp?.id === s.valve.id).forEach(valve => this.sols.push({ coil: part, valve, side: s.side })));
      if (id === 'e_motor3' || id === 'e_motor_dc' || id === 'e_vfd') {
        const dtag = id === 'e_vfd' ? String(v.drive || c.tag).trim() : c.tag; const d = (fl.get(dtag) || []).find(x => x.g.cls === 'drive');
        if (d && sim) { const list: Pump[] = []; pumpsOfMotor(p, sim, d.comp.id).forEach(pm => { const L = sim.live.get(pm.el.key); const k = L?.n ? 'n' : L?.disp ? 'disp' : ''; if (k) list.push({ pm, k, orig: L[k].get() }); });
          // 0.8 fix: the motor drives the pump's speed only when the run was started from the electric sheet; started from the
          // hydraulic / pneumatic sheet, the pump runs at its set speed (an unstarted motor held it at 0: no flow, nothing moved)
          if (list.length) this.pumps.push({ part, vfd: id === 'e_vfd', list }); } }
      if (id === 'e_plc_in') this.plcInPart.set(c.comp, part);
      if (id === 'e_plc_out') this.plcOutPart.set(c.comp, part);
    }
    // 0.8: solenoids wired straight to their valve on a mixed sheet
    this.b.vsol.forEach(vs => els.filter(e => e.kind === 'valve' && e.el?.comp?.id === vs.comp).forEach(valve => this.sols.push({ coil: vs.part, valve, side: vs.side })));
    this.b.ops.forEach(o => { const x = this.b.net.parts.find(q => q.id === o.part); this.opState.set(o.comp, !!x?.p?.closed); });
    this.b.net.parts.forEach(q => this.partIds.add(q.id));
    for (const [, c] of this.b.compOf) { const k = CARD_IDS[c.id]; if (!k || this.cardCfg.has(c.comp)) continue; const comp = this.findComp(c.sheet, c.comp);
      let d: any = {}; try { d = defaults(geomOf(comp.ref)); } catch { /* no fields */ } this.cardCfg.set(c.comp, { kind: k, v: { ...d, ...(comp?.values || {}) }, tag: c.tag });
      if (k === 'safety') this.safe.set(c.comp, { ok: false, c1: false, c2: false, flt: false, t0: -1, rst: false }); }
    // 0.8: library sensors that follow the fluid side (PT100 → oil temperature, 4–20 mA transducer → tagged pressure)
    this.b.live.forEach(l => { if (l.kind === 'pt100') this.lives.push({ part: l.part, r: () => 100 * (1 + 0.00385 * (sim?.thermal?.T ?? 20)) });
      else { const f = els.find(e => e.read && e.kind !== 'actuator' && (e.tag === l.tag || e.tag.endsWith('/' + l.tag)) && /gauge|sensor|switch/.test(e.el?.g?.cls || e.kind || ''));
        const span = (l.range || 10) * 1e5; this.lives.push({ part: l.part, r: () => { const val = f ? +(f.read(sim)?.val) || 0 : 0; const mA = 4 + 16 * Math.max(0, Math.min(1, val / span)); return Math.max(1, 24 / (mA / 1000) - 250); } }); } });
    this.sync(sim?.t || 0);
  }
  private findComp(sheet: string, comp: string) { return (this.p.circuits?.[sheet]?.components || []).find((x: any) => x.id === comp); }
  /** bring the electric network to time t: read the fluid side, advance, write the fluid side */
  sync(t: number) {
    if (!this.active) return;
    try {
      for (const s of this.sensors) { const v = !!s.read(); if (v !== s.last) { s.last = v; this.el.set(s.part, 'closed', v ? 1 : 0); } }
      for (const l of this.lives) { const r = l.r(); if (isFinite(r) && (l.last == null || Math.abs(r - l.last) > 0.002 * l.last)) { l.last = r; this.el.set(l.part, 'r', r); } }
      const t1 = Math.max(t, this.st?.t ?? 0);
      // 0.8: release the buttons pressed for a moment (motor start / stop from the fluid sheet) at their time
      const rel = this.pend.filter(x => x.t <= t1 + 1e-12); if (rel.length) { this.pend = this.pend.filter(x => x.t > t1 + 1e-12);
        for (const r of rel) { if (r.t > (this.st?.t ?? 0)) this.st = this.el.run(r.t); this.setOp(r.comp, false); } }
      // 0.8: relay output contacts switch at their operate / release time after the program's command
      const due = [...this.outs.values()].filter(o => o.relay && o.state !== o.cmd && o.tcmd + (o.cmd ? o.ton : o.toff) <= t1 + 1e-12).sort((a, b) => (a.tcmd + (a.cmd ? a.ton : a.toff)) - (b.tcmd + (b.cmd ? b.ton : b.toff)));
      for (const o of due) { const te = o.tcmd + (o.cmd ? o.ton : o.toff); if (te > (this.st?.t ?? 0)) this.st = this.el.run(te); o.state = o.cmd; this.el.set(o.part, 'closed', o.cmd ? 1 : 0); }
      let st = this.el.run(t1); this.st = st;
      for (let k = 0; k < 4 && this.cardLogic(t1); k++) { st = this.el.run(t1); this.st = st; }
      (st.log || []).forEach(([tt, part, text]: [number, string, string]) => { this.events.push({ t: tt, part, text }); if (this.events.length > 2000) this.events.shift();
        if (/blown|tripped|fault/.test(text) && this.sim?.alerts) { const c = this.b.compOf.get(part); this.sim.alerts.set('elec:' + part, `${c?.tag || part}: ${text}`); } });
      // a solenoid is energised when any of its coils is (0.8: a coil tagged on an electric sheet and the terminals wired on a mixed sheet)
      const solOn = new Map<any, { a: boolean; b: boolean; any: { a: boolean; b: boolean } }>();
      for (const s of this.sols) { if (!s.valve.sol) continue; const m = solOn.get(s.valve) || { a: false, b: false, any: { a: false, b: false } }; m.any[s.side] = true; if (st.parts[s.coil]?.on) m[s.side] = true; solOn.set(s.valve, m); }
      solOn.forEach((m, valve) => { valve.sol.on = true; if (m.any.a) valve.sol.a = m.a; if (m.any.b) valve.sol.b = m.b; this.touched.add(valve); });
      // 0.8: pumps follow their motor through designer/drives.ts (motorSpeedByTag), which also checks the motor's torque
    } catch (err: any) { this.active = false; const m = 'Electric simulation stopped: ' + (err?.message || err); this.sim?.warn?.add?.(m); elecStopped(m, this); }
  }
  /** 0.8: the speed (0 … 1) of the electric motor, VFD or servo drive with this tag (a VFD / servo by its "drive" tag too), or null when none is in this run */
  motorSpeedByTag(tag: string): number | null { if (this.hand.has(tag)) return this.hand.get(tag) ? 1 : 0; let best: number | null = null;
    for (const [part, c] of this.b.compOf) { const isM = c.id === 'e_motor3' || c.id === 'e_motor_dc', isD = c.id === 'e_vfd' || c.id === 'e_servo'; if (!isM && !isD) continue;
      let t = c.tag; if (isD) { const cc = this.findComp(c.sheet, c.comp); t = String(cc?.values?.drive || c.tag).trim(); } if (t !== tag) continue;
      let sp = 0; if (isM) sp = this.speedOf(part); else { const k = this.b.net.parts.find(q => q.id === part)?.k; const ds = this.st?.parts?.[part] || {}; sp = k === 'servo' ? (ds.enabled && !ds.fault ? 1 : 0) : ds.speed || 0; }
      best = Math.max(best ?? 0, Math.abs(sp)); }
    return best; }
  /** 0.8: the pump load on the motor with this tag, as its current ÷ rated current (designer/drives.ts); only for a motor whose
   *  "Current follows the pump load" is On (else it draws its rated current, as before) */
  setMotorLoad(tag: string, f: number) {
    for (const [part, c] of this.b.compOf) { if ((c.id !== 'e_motor3' && c.id !== 'e_motor_dc') || c.tag !== tag) continue; if (this.b.net.parts.find(q => q.id === part)?.k !== 'motor') continue;
      if (!String(this.findComp(c.sheet, c.comp)?.values?.lfollow || '').startsWith('On')) continue; try { this.el.set(part, 'load', f); } catch { /* an older engine */ } } }
  /** a motor's speed (0 … 1): its own, or its drive's when it is wired to a VFD's U / V / W */
  speedOf(part: string) { const d = this.b.follows.get(part); if (!d) return this.st?.parts?.[part]?.speed || 0; const ds = this.st?.parts?.[d] || {};
    return this.b.net.parts.find(q => q.id === d)?.k === 'servo' ? (ds.enabled && !ds.fault ? 1 : 0) : ds.speed || 0; }
  next() { let x = Infinity; try { x = this.el.next(); } catch { /* gone */ } this.pend.forEach(r => { x = Math.min(x, r.t); });
    this.outs.forEach(o => { if (o.relay && o.state !== o.cmd) x = Math.min(x, o.tcmd + (o.cmd ? o.ton : o.toff)); });
    this.safe.forEach((s, comp) => { if (s.t0 >= 0 && !s.flt) x = Math.min(x, s.t0 + (+this.cardCfg.get(comp)?.v.disc || 0.5)); });
    return x; }
  // ---- 0.8: PLC cards ----
  has(partId: string) { return this.partIds.has(partId); }
  pst(partId: string) { return this.st?.parts?.[partId] || null; }
  setPart(partId: string, key: string, v: number) { if (!this.active || !this.partIds.has(partId)) return; try { this.el.set(partId, key, v); } catch { /* not this kind */ } }
  /** a card output channel: a transistor output switches at once (unless its protection tripped), a relay contact after its operate / release time */
  cardOut(comp: string, ch: number, on: boolean, relay?: { ton: number; toff: number }) {
    const part = `${comp}:Q${ch}`; if (!this.active || !this.partIds.has(part)) return; const k = part; let o = this.outs.get(k); const t = this.sim?.t ?? this.st?.t ?? 0;
    if (!o) this.outs.set(k, o = { comp, part, cmd: false, state: false, tcmd: t, ton: relay?.ton ?? 0, toff: relay?.toff ?? 0, relay: !!relay, trip: false });
    if (o.cmd === on) return; o.cmd = on; o.tcmd = t;
    if (o.relay) return; // switched in sync() at its time
    if (!on) o.trip = false; // switching the output off clears its short-circuit trip
    if (o.trip) return; o.state = on; try { this.el.set(part, 'closed', on ? 1 : 0); } catch { /* gone */ } }
  cardFault(comp: string) { for (const o of this.outs.values()) if (o.comp === comp && o.trip) return true; return false; }
  cpuPowered(comp: string): boolean | null { if (!this.partIds.has(comp)) return null; return !!this.st?.parts?.[comp]?.on; }
  safety(comp: string) { const s = this.safe.get(comp); return s ? { ok: s.ok, c1: s.c1, c2: s.c2, flt: s.flt } : null; }
  /** the VFD or servo drive with this tag (or driving this tag) */
  driveByTag(tag: string): string | null { for (const [part, c] of this.b.compOf) { const k = this.b.net.parts.find(q => q.id === part)?.k; if (k !== 'vfd' && k !== 'servo') continue; const cc = this.findComp(c.sheet, c.comp); if (c.tag === tag || String(cc?.values?.drive || '').trim() === tag) return c.comp; } return null; }
  driveKind(comp: string): 'vfd' | 'servo' | null { const id = (this.b.partOf.get(comp) || [])[0]; const k = this.b.net.parts.find(q => q.id === id)?.k; return k === 'vfd' || k === 'servo' ? k : null; }
  /** after a solve: short-circuit protection of transistor outputs and the safety relays; true when something switched */
  private cardLogic(t: number): boolean {
    let ch = false; const st = this.st; if (!st) return false;
    this.outs.forEach(o => { if (o.relay || !o.state || o.trip) return; const lim = +this.cardCfg.get(o.comp)?.v.imax || 0.5; const i = Math.abs(st.parts?.[o.part]?.i || 0);
      if (i > lim) { o.trip = true; o.state = false; this.el.set(o.part, 'closed', 0); ch = true; const c = this.cardCfg.get(o.comp); this.events.push({ t, part: o.part, text: `short circuit / overload ${i.toFixed(2)} A > ${lim} A: output switched off` }); this.sim?.alerts?.set?.('elec:' + o.part, `${c?.tag || o.comp} ${o.part.split(':').pop()}: output overload ${i.toFixed(2)} A, switched off`); } });
    this.outs.forEach(o => { if (!o.relay || !o.state) return; const lim = +this.cardCfg.get(o.comp)?.v.imax || 2; const i = Math.abs(st.parts?.[o.part]?.i || 0); if (i > lim) this.sim?.warn?.add?.(`${this.cardCfg.get(o.comp)?.tag || o.comp} ${o.part.split(':').pop()}: relay contact carries ${i.toFixed(2)} A, above its ${lim} A rating`); });
    this.safe.forEach((s, comp) => {
      const P = (x: string) => !!st.parts?.[`${comp}:${x}`]?.on; const pw = P('A1'), c1 = pw && P('S12'), c2 = pw && P('S22'), rst = pw && P('S34'); const v = this.cardCfg.get(comp)!.v;
      const disc = +v.disc || 0.5; const auto = /^Auto/.test(String(v.reset || ''));
      if (c1 !== c2) { if (s.t0 < 0) s.t0 = t; if (!s.flt && t - s.t0 >= disc - 1e-9) { s.flt = true; this.events.push({ t, part: comp, text: 'channel discrepancy: locked out until both channels open' }); } } else s.t0 = -1;
      if (!c1 && !c2 && s.flt) s.flt = false;
      let ok = s.ok; if (!c1 || !c2 || !pw || s.flt) ok = false; else if (!ok && (auto || (s.rst && !rst))) ok = true; // monitored manual reset: on release
      s.c1 = c1; s.c2 = c2; s.rst = rst;
      if (ok !== s.ok) { s.ok = ok; ['13', '23'].forEach(x => this.el.set(`${comp}:${x}`, 'closed', ok ? 1 : 0)); ch = true; this.events.push({ t, part: comp, text: ok ? 'safe outputs on' : 'safe outputs off' }); } });
    return ch;
  }
  attach() { const h: any = (s: any) => this.sync(s.t); h.nextAt = () => this.next(); this.hook = h; this.sim.hooks.push(h); elecHandle.link = this; return this; }
  detach() {
    if (this.sim && this.hook) this.sim.hooks = this.sim.hooks.filter((x: any) => x !== this.hook);
    this.touched.forEach(v => { if (v.sol) { v.sol.on = false; v.sol.a = false; v.sol.b = false; } });
    try { this.el.free(); } catch { /* gone */ } this.active = false; if (elecHandle.link === this) elecHandle.link = null;
  }
  // ---- operator devices ----
  /** press (down = true) or release a pushbutton; toggle a selector or sensor; an E-stop latches until pressed again */
  operate(comp: string, down?: boolean) {
    const o = this.b.ops.find(x => x.comp === comp); if (!o) return false; const cur = this.opState.get(comp)!; const ps = o.parts || [o.part];
    if (o.kind === 'select3') { // 1-0-2 selector: each click moves 0 → 1 → 2 → 0
      const pos = down == null ? ((this.opPos.get(comp) || 0) + 1) % 3 : down ? 1 : 0; this.opPos.set(comp, pos); this.opState.set(comp, pos !== 0);
      ps.forEach((id, i) => this.el.set(id, 'closed', pos === i + 1 ? 1 : 0)); this.sync(this.sim?.t ?? this.st?.t ?? 0); return true; }
    const closed = down == null ? !cur : (o.nc ? !down : down);
    this.opState.set(comp, closed); ps.forEach(id => this.el.set(id, 'closed', closed ? 1 : 0)); this.sync(this.sim?.t ?? this.st?.t ?? 0); return true;
  }
  /** set a pushbutton's contact without solving (sync() solves) */
  private setOp(comp: string, down: boolean) { const o = this.b.ops.find(x => x.comp === comp); if (!o) return; const closed = o.nc ? !down : down; this.opState.set(comp, closed); (o.parts || [o.part]).forEach(id => this.el.set(id, 'closed', closed ? 1 : 0)); }
  /** 0.8: press a pushbutton for a moment (sec of simulated time), as a hand on the panel would */
  pulse(comp: string, sec = 0.3) { if (!this.active || !this.b.ops.some(x => x.comp === comp)) return false; this.setOp(comp, true); const t = this.sim?.t ?? this.st?.t ?? 0; this.pend = this.pend.filter(x => x.comp !== comp); this.pend.push({ comp, t: t + sec }); this.sync(t); return true; }
  /** 0.8: the control circuit of the motor with this tag: the contactor whose main contacts feed it, and the start (NO)
   *  and stop (NC) pushbuttons in that contactor's coil circuit, found by following the wiring (null where none) */
  motorCtl(tag: string): { coil: string | null; start: string | null; stop: string | null } {
    const P = this.b.net.parts as any[]; const out = { coil: null as string | null, start: null as string | null, stop: null as string | null };
    const motors = P.filter(q => (q.k === 'motor' || q.k === 'vfd') && q.tag === tag); if (!motors.length) return out;
    const srcN = new Set<number>(P.filter(q => q.k === 'src').map(q => q.pins[0]));
    // 1) from the motor's terminals back through protection to a make contact: its tag is the contactor
    const seen = new Set<number>(); const todo: number[] = motors.flatMap(m => (m.pins as number[]).filter(n => n > 0));
    while (todo.length && !out.coil) { const n = todo.pop()!; if (seen.has(n) || srcN.has(n)) continue; seen.add(n);
      for (const q of P) { if (!q.pins?.includes(n) || q.pins.length !== 2 || motors.includes(q)) continue;
        if (q.k === 'contact' && !q.p?.nc && q.tag) { out.coil = q.tag; break; }
        if (['fuse', 'breaker', 'ovl', 'res'].includes(q.k)) q.pins.forEach((x: number) => { if (x > 0 && x !== n) todo.push(x); }); } }
    if (!out.coil) return out;
    const coil = P.find(q => q.k === 'coil' && q.tag === out.coil); if (!coil) return out;
    // 2) the coil's circuit: everything switching between the coil and its supply rail
    const parts = new Set<string>(); const seen2 = new Set<number>(); const todo2: number[] = (coil.pins as number[]).filter(n => n > 0);
    while (todo2.length) { const n = todo2.pop()!; if (seen2.has(n) || srcN.has(n)) continue; seen2.add(n);
      for (const q of P) { if (q === coil || !q.pins?.includes(n) || q.pins.length !== 2 || !['sw', 'contact', 'fuse', 'breaker', 'ovl', 'diode'].includes(q.k)) continue;
        parts.add(q.id); q.pins.forEach((x: number) => { if (x > 0 && x !== n) todo2.push(x); }); } }
    const ops = this.b.ops.filter(o => o.kind === 'momentary' && (o.parts || [o.part]).some(id => parts.has(id)));
    out.start = ops.find(o => !o.nc)?.comp || null; out.stop = ops.find(o => o.nc)?.comp || null;
    return out;
  }
  /** 0.8: is the motor with this tag turning? */
  motorOn(tag: string) { return (this.motorSpeedByTag(tag) ?? 0) > 0.05; }
  /** 0.8: start / stop a motor from the fluid sheet: through its start / stop button when its circuit has one, else by
   *  hand (the motor is switched straight, as a local hand switch would); returns what was done */
  motorSet(tag: string, on: boolean): 'button' | 'hand' | 'none' {
    if (!this.active) return 'none'; this.hand.delete(tag); const c = this.motorCtl(tag); const b = on ? c.start : c.stop;
    if (b && this.pulse(b)) return 'button';
    if (!on && c.coil && !c.stop) { this.hand.set(tag, false); return 'hand'; }
    if (this.motorSpeedByTag(tag) == null) return 'none';
    this.hand.set(tag, on); return 'hand';
  }
  /** 0.8: give a motor back to its circuit (undo a hand start / stop) */
  motorAuto(tag: string) { this.hand.delete(tag); }
  pressed(comp: string) { const o = this.b.ops.find(x => x.comp === comp); if (!o) return false; if (o.kind === 'select3') return (this.opPos.get(comp) || 0) !== 0; const c = !!this.opState.get(comp); return o.nc ? !c : c; }
  /** 0.8: the position of a 1-0-2 selector */
  position(comp: string) { return this.opPos.get(comp) || 0; }
  reset(comp: string) { (this.b.partOf.get(comp) || []).forEach(id => { try { this.el.set(id, 'reset', 1); } catch { /* not resettable */ } }); this.sync(this.sim?.t ?? 0); }
  /** a VFD's speed setpoint (0 … 1) or a servo's first position (m) */
  setValue(comp: string, key: 'set' | 'pos1', v: number) { (this.b.partOf.get(comp) || []).forEach(id => { try { this.el.set(id, key, v); } catch { /* not this kind */ } }); this.sync(this.sim?.t ?? 0); }
  /** a part's live state: {on, closed, trip, speed, …} of its first solver part */
  part(comp: string) { const id = (this.b.partOf.get(comp) || [])[0]; return id ? this.st?.parts?.[id] || null : null; }
  /** 0.8: the solver returns every node's voltage (st.v, node 0 = reference): the node and live voltage of a wire */
  wireNode(sheet: string, wire: string) { const r = E.emodel(this.p).wireNet.get(`${sheet}|${wire}`); return r ? this.b.nodeOf(r) : null; }
  wireVolt(sheet: string, wire: string): number | null { const n = this.wireNode(sheet, wire); const v = n == null ? undefined : this.st?.v?.[n]; return typeof v === 'number' ? v : null; }
  /** 0.8: a part's live readout on the electric sheet and in the Simulation tab: {text, on, detail} */
  partRead(comp: string): { text: string; on: boolean; detail?: string } | null {
    const ids = this.b.partOf.get(comp) || []; if (!ids.length || !this.st) return null;
    if (this.cardCfg.has(comp)) { const r = BUS?.readout(comp, BUS.rt); if (r) return r; const k = this.cardCfg.get(comp)!.kind;
      if (k === 'safety') { const s = this.safe.get(comp)!; return { text: s.flt ? 'LOCKED OUT' : s.ok ? 'outputs ON' : 'outputs off', on: s.ok, detail: `ch1 ${s.c1 ? 'closed' : 'open'} · ch2 ${s.c2 ? 'closed' : 'open'}` }; }
      if (k === 'cpu') { const on = !!this.st.parts?.[comp]?.on; return { text: on ? 'powered · no program running' : 'no 24 V', on }; }
      if (k === 'ai') { const t = ids.filter(id => /:AI\d$/.test(id)).map(id => { const s = this.st.parts?.[id] || {}; const r = this.b.net.parts.find(q => q.id === id)?.p?.r; return `${id.split(':').pop()} ${r === 250 ? (Math.abs(s.i || 0) * 1000).toFixed(1) + ' mA' : r === 1e5 ? (s.u || 0).toFixed(2) + ' V' : 'off'}`; });
        return { text: t[0] || '—', on: true, detail: t.slice(1).join(' · ') }; }
      return { text: 'no PLC program running', on: false }; }
    const ss = ids.map(id => ({ id, k: this.b.net.parts.find(q => q.id === id)?.k as string, s: this.st.parts?.[id] || {} })).filter(x => x.k && x.k !== 'src' || ids.length === 1);
    if (!ss.length) return null; const x = ss[0]; const s = x.s; const u = Math.max(...ss.map(y => Math.abs(y.s.u || 0)));
    const V = (v: number) => (Math.abs(v) < 0.05 ? '0' : v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' V';
    const A = (i: number) => Math.abs(i) >= 1 ? i.toFixed(2) + ' A' : (i * 1000).toFixed(i * 1000 >= 10 ? 0 : 1) + ' mA';
    const hint = this.b.read.get(comp); const ia = Math.abs(s.i || 0);
    if (hint === 'A') return { text: A(ia), on: ia > 1e-4 };
    if (hint === 'V') return { text: V(u), on: u > 0.5, detail: A(ia) };
    if (hint === 'mA') return { text: (ia * 1000).toFixed(1) + ' mA', on: ia > 1e-4, detail: V(u) };
    if (hint === 'Hz') return { text: u > 1 ? '50 Hz' : '0 Hz', on: u > 1, detail: V(u) };
    if (hint === 'W') return { text: `≈ ${(ia * 230).toFixed(0)} W`, on: ia > 1e-4, detail: A(ia) };
    const o = this.b.ops.find(q => q.comp === comp);
    if (o?.kind === 'select3') { const p = this.position(comp); return { text: `position ${p === 0 ? '0' : p}`, on: p !== 0 }; }
    switch (x.k) {
      case 'coil': { const tm = this.b.net.parts.find(q => q.id === x.id)?.p?.timer;
        if (tm === 'latch') return { text: s.timed ? 'LATCHED' : 'released', on: !!s.timed, detail: V(u) };
        if (tm === 'flash') return { text: s.on ? (s.timed ? 'ON · flash on' : 'ON · flash off') : 'off', on: !!s.timed, detail: V(u) };
        return { text: (s.on ? 'ON' : 'off') + (s.timed ? ' · timed' : ''), on: !!s.on, detail: V(u) }; }
      case 'lamp': return { text: s.on ? 'ON' : 'off', on: !!s.on, detail: V(u) };
      case 'diode': case 'plc_in': return { text: s.on ? '1' : '0', on: !!s.on, detail: V(u) };
      case 'plc_out': return { text: s.closed ? '1' : '0', on: !!s.closed };
      case 'motor': { const sp = Math.max(...ss.map(y => Math.abs(this.speedOf(y.id)))); const d = this.b.follows.get(x.id);
        if (d) return { text: sp > 0.01 ? `run ${(sp * 100).toFixed(0)} %` : 'stopped', on: sp > 0.01, detail: 'from its drive' }; return { text: sp > 0.01 ? `run ${(sp * 100).toFixed(0)} %` : 'stopped', on: sp > 0.01, detail: A(Math.max(...ss.map(y => Math.abs(y.s.i || 0)))) }; }
      case 'fuse': case 'breaker': case 'ovl': { const tr = ss.some(y => y.s.trip); const ht = Math.max(...ss.map(y => y.s.heat || 0)); return { text: tr ? (x.k === 'fuse' ? 'BLOWN' : 'TRIPPED') : 'ok', on: !tr, detail: tr ? undefined : `${A(Math.max(...ss.map(y => Math.abs(y.s.i || 0))))} · ${(ht * 100).toFixed(0)} %` }; }
      case 'contact': case 'sw': case 'sensor3': { const c = ss.every(y => y.s.closed); return { text: c ? 'closed' : 'open', on: c }; }
      case 'vfd': return { text: s.fault ? 'FAULT' : `${((s.speed || 0) * 100).toFixed(0)} %${s.atSpeed ? ' · at speed' : ''}`, on: (s.speed || 0) > 0.01 && !s.fault, detail: s.fault || (s.ready ? 'ready' : 'no supply') };
      case 'servo': return { text: s.fault ? 'FAULT' : `${((s.x || 0) * 1000).toFixed(1)} mm`, on: !!s.enabled && !s.fault, detail: s.fault || (s.inPos ? 'in position' : s.enabled ? 'moving' : s.ready ? 'ready' : 'no supply') };
      case 'src': return { text: V(u), on: u > 0.5 };
      default: return { text: `${V(u)} · ${A(Math.abs(s.i || 0))}`, on: Math.abs(s.i || 0) > 1e-4 };
    }
  }
  /** every electric part of the project with its live readout, for the Simulation tab */
  liveList() { const out: { comp: string; sheet: string; tag: string; id: string; name: string; r: { text: string; on: boolean; detail?: string } }[] = []; const seen = new Set<string>();
    for (const [, c] of this.b.compOf) { if (seen.has(c.comp)) continue; seen.add(c.comp); const r = this.partRead(c.comp); if (r) { const cc = this.findComp(c.sheet, c.comp); let name = c.id; try { name = cc ? geomOf(cc.ref).name : c.id; } catch { /* unknown symbol */ } out.push({ comp: c.comp, sheet: c.sheet, tag: c.tag, id: c.id, name, r }); } }
    return out.sort((a, b) => a.tag.localeCompare(b.tag, undefined, { numeric: true })); }
  // ---- PLC ----
  hasPlcIn(c: string) { return this.plcInPart.has(c); }
  hasPlcOut(c: string) { return this.plcOutPart.has(c); }
  plcIn(c: string) { const id = this.plcInPart.get(c); return !!(id && this.st?.parts?.[id]?.on); }
  setPlcOut(c: string, on: boolean) { const id = this.plcOutPart.get(c); if (!id || !this.active) return; try { this.el.set(id, 'closed', on ? 1 : 0); } catch { /* gone */ } }
}

/** true when the project has electric parts worth simulating */
export const hasElec = (p: any, sheets?: Set<string> | null) => E.elecParts(p).some(e => (!sheets || sheets.has(e.sheet.id)) && !E.isLabel(e.g) && !isConn(e.comp.ref) && !isAsm(e.comp.ref) && !!geomOf(e.comp.ref));
export let ELEC: ElecLink | null = null;
/** start the electric simulation next to a running fluid simulation (or alone, with an empty one) */
export function elecStart(p: any, sim: any, o: { drivePumps?: boolean; sheets?: Set<string> | null } = {}): ElecLink | null {
  elecStop(); const core = coreHandle.core; if (!core?.elec) return null;
  ELEC = new ElecLink(p, sim, core, o).attach(); return ELEC;
}
/** 0.8 fix: an electric run that stops gives its pumps back their set speed and says why in the notifications (never silently) */
function elecStopped(msg: string, L: ElecLink) { try { L.detach(); } catch { /* already gone */ } if (ELEC === L) ELEC = null; ELECSIM.onStop?.(msg); }
export function elecStop() { if (ELEC) { ELEC.detach(); ELEC = null; } }

ELECSIM.start = (p, sim, o) => elecStart(p, sim, o); ELECSIM.stop = elecStop; ELECSIM.wanted = hasElec; ELECSIM.running = () => !!ELEC?.active;
ELECSIM.motorSpeed = (tag: string) => ELEC?.active ? ELEC.motorSpeedByTag(tag) : null;
ELECSIM.motorLoad = (tag: string, f: number) => { if (ELEC?.active) ELEC.setMotorLoad(tag, f); };
ELECSIM.inRun = (sheet: string) => !!ELEC?.active && (!ELEC.sheets || ELEC.sheets.has(sheet));
ELECSIM.hasSupply = () => !!ELEC?.b.net.parts.some((x: any) => x.k === 'src');
