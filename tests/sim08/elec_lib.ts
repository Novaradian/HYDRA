// 0.8: every part of the electric library (152 parts, /mnt/project-files/hydra/electric) and every stock electric
// symbol simulates. Part 1, every part on its own sheet between a supply and the reference (as elec_parts.ts does for
// the stock set): the netlist builds, the solver runs 1 s, and the part becomes solver parts or is a wiring item;
// a load wired across its first two pins (lamp, coil, motor) switches on. Part 2, behaviour in small circuits: latching
// relay, flasher, multi-function timer, interface relay, mirror contact, 3-pole contactor, 1-0-2 selector, two-hand
// button, NC pressure / level switches, light curtain, safety relay, ganged breakers / MPCB / overload relay with its
// 97-98 contact, fuses, fuse switch and main switch, VFD with a motor on U / V / W, servo drive, soft starter, the
// supplies, PT100 and 4–20 mA transducer following the fluid side, meters and the 8-channel PLC cards.
// JSDOM_PATH=… node tests/node/run.mjs app tests/sim08/elec_lib.ts out.json
import { STD } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { sampleProject } from '@app/project';
import { useCore } from '@app/engine/coresim';
import { buildNet, ElecLink } from '@app/elec/esim';
import { importLibrary, packItems } from '@app/library/packs';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const LIB = '/mnt/project-files/hydra/electric/hydra-electric-library.zip';

const WIRING = new Set(['e_label', 'e_terminal', 'e_earth', 'e_pe', 'e_plug', 'el_fe', 'el_0v']);
let nid = 0; const uid = (p: string) => p + 'L' + (nid++);
function blank() {
  const p: any = sampleProject('s_dol'); const sh: any = Object.values(p.circuits).find((s: any) => s.type === 'electric');
  Object.values(p.circuits).forEach((s: any) => { s.components = []; s.pipes = []; s.junctions = []; });
  const put = (ref: string, tag = '', values: any = {}) => { const g = geomOf(ref); const c = { id: uid('c'), ref, tag, x: 100 + nid * 7, y: 100, rot: 0, mirror: false, values: { ...defaults(g), ...values } }; sh.components.push(c); return c; };
  const lab = (name: string) => put('std:e_label', name);
  const pk = (c: any, port?: string) => { const g = geomOf(c.ref); const q = port == null ? g.ports[0] : g.ports.find((x: any) => x.key === port || x.name === port); if (!q) throw new Error(`${c.ref} has no port ${port}`); return { c: c.id, p: q.key }; };
  const wire = (a: any, ap: string | undefined, b: any, bp: string | undefined) => sh.pipes.push({ id: uid('w'), kind: 'wire', a: pk(a, ap), b: pk(b, bp), pts: [[0, 0], [1, 1]] });
  return { p, sh, put, lab, wire };
}
export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const rep = await importLibrary(new Uint8Array(fs.readFileSync(LIB)) as any);
  const lib = packItems.value.filter((x: any) => x.domain === 'electrical' && /^el_/.test(x.id));
  const checks: { name: string; ok: boolean; got?: any }[] = []; const ck = (name: string, ok: boolean, got?: any) => checks.push({ name, ok: !!ok, got });
  ck('electric library imports with 152 parts', rep.ok && lib.length === 152, { ok: rep.ok, n: lib.length, errors: rep.errors, skipped: rep.skipped.length });

  // ---------- part 1: every part alone ----------
  const rows: any[] = []; const fails: string[] = [];
  const stock = (Object.values(STD as any) as any[]).filter((g: any) => /^e_/.test(g.id)).map((g: any) => g.id);
  const all = [...stock.map(id => ({ id, ref: 'std:' + id, lib: false })), ...lib.map((x: any) => ({ id: x.id, ref: 'std:' + x.id, lib: true }))];
  for (const it of all) {
    const g: any = geomOf(it.ref); const sim = (g.item?.simAs || it.id) as string;
    const B = blank(); const mains = /motor|vfd|servo|heater|transformer|isolator|mpcb|overload|mains|main_switch|fuse_switch|softstarter|star_delta|contactor_3p|rcd|rcbo|mcb_3p|fuse_3p|reactor|emc|energymeter|ct$/.test(sim);
    const part = B.put(it.ref, it.id === 'e_label' ? '+24V' : 'UUT');
    if (g.ports[0]) B.wire(B.lab(mains ? 'L1' : '+24V'), undefined, part, g.ports[0].key);
    if (g.ports[1]) B.wire(part, g.ports[1].key, B.lab(mains ? 'N' : '0V'), undefined);
    let err = '', model = false, energised: boolean | null = null, kinds: string[] = [];
    try {
      const b = buildNet(B.p); const ids = b.partOf.get(part.id) || []; model = ids.length > 0; kinds = ids.map(i => b.net.parts.find(q => q.id === i)!.k);
      const el = core.elec(b.net); el.run(0.5); const st = el.run(2);
      // a load across the first two pins must switch on (lamps, coils, motors)
      const n0 = b.nodeOf(b.compOf.size ? [...b.compOf.values()][0] && '' : ''); void n0;
      const first = ids.map(i => b.net.parts.find(q => q.id === i)!).find(q => ['lamp', 'coil', 'motor'].includes(q.k));
      if (first) { const s = st.parts[first.id] || {}; const across = first.pins.length === 2 && first.pins.every((x: number) => x === 0 || st.v[x] != null) && Math.abs(st.v[first.pins[0]] - st.v[first.pins[1]]) > 1; if (across) energised = first.k === 'motor' ? (s.speed || 0) > 0.9 : !!s.on; }
      el.free();
    } catch (e: any) { err = String(e?.message || e); }
    const ok = !err && (model || WIRING.has(it.id) || WIRING.has(sim)) && energised !== false;
    rows.push({ id: it.id, lib: it.lib, simAs: g.item?.simAs || '', model, kinds, energised, err });
    if (!ok) fails.push(`${it.id}: ${err || (energised === false ? 'load does not switch on' : 'not an electric part in the solver')}`);
  }
  ck('every library part and stock symbol simulates or only joins wires', fails.length === 0, fails);
  ck('the 70 library parts with no stock symbol now have models', rows.filter(r => r.lib && !r.simAs && (r.model || WIRING.has(r.id))).length === rows.filter(r => r.lib && !r.simAs).length && rows.filter(r => r.lib && !r.simAs).length === 70, rows.filter(r => r.lib && !r.simAs && !r.model && !WIRING.has(r.id)).map(r => r.id));

  // ---------- part 2: behaviour ----------
  const link = (B: any, sim: any = null) => new ElecLink(B.p, sim, core);
  const at = (L: any, t: number) => { L.sync(t); return L; };
  const on = (L: any, c: any) => !!L.partRead(c.id)?.on;
  const txt = (L: any, c: any) => L.partRead(c.id)?.text;
  const lampOn = (B: any, from: [any, string], tag = '') => { const h = B.put('std:e_lamp', tag || 'H' + nid); B.wire(from[0], from[1], h, 'X1'); B.wire(h, 'X2', B.lab('0V'), undefined); return h; };
  const rail = (B: any, c: any, port: string, name = '+24V') => B.wire(B.lab(name), undefined, c, port);
  const zero = (B: any, c: any, port: string) => B.wire(c, port, B.lab('0V'), undefined);

  { // latching relay: pulse, pulse
    const B = blank(); const pb = B.put('std:e_pb_no', 'S1'); const k = B.put('std:el_coil_latch', 'K1'); const c = B.put('std:e_no', 'K1');
    rail(B, pb, '13'); B.wire(pb, '14', k, 'A1'); zero(B, k, 'A2'); rail(B, c, '13'); const h = lampOn(B, [c, '14']);
    const L = at(link(B), 0.1); const r0 = on(L, h); L.operate(pb.id, true); at(L, 0.2); L.operate(pb.id, false); at(L, 0.5); const r1 = on(L, h); const t1 = txt(L, k);
    L.operate(pb.id, true); at(L, 0.6); L.operate(pb.id, false); at(L, 1); const r2 = on(L, h);
    ck('latching relay: first pulse latches the lamp on, second releases it', !r0 && r1 && !r2 && t1 === 'LATCHED', { r0, r1, r2, t1 }); L.detach(); }
  { // flasher 1 Hz
    const B = blank(); const k = B.put('std:el_coil_flasher', 'K2'); rail(B, k, 'A1'); zero(B, k, 'A2'); const c = B.put('std:e_no', 'K2'); rail(B, c, '13'); const h = lampOn(B, [c, '14']);
    const L = link(B); const seq = [0.2, 0.7, 1.2, 1.7].map(t => (at(L, t), on(L, h)));
    ck('flasher: the lamp toggles every 0.5 s', seq.join() === 'true,false,true,false', seq); L.detach(); }
  { // multi-function timer: on-delay 2 s
    const B = blank(); const s = B.put('std:e_selector', 'S2'); const k = B.put('std:el_timer_multi', 'KT1', { delay: 2 }); rail(B, s, s && geomOf(s.ref).ports[0].key); B.wire(s, geomOf(s.ref).ports[1].key, k, 'A1'); zero(B, k, 'A2');
    rail(B, k, '15'); const h18 = lampOn(B, [k, '18']); const h16 = lampOn(B, [k, '16']);
    const L = at(link(B), 0.1); L.operate(s.id); at(L, 1); const a = [on(L, h18), on(L, h16)]; at(L, 2.5); const b = [on(L, h18), on(L, h16)];
    ck('multi-function timer: 15-18 closes and 15-16 opens 2 s after A1 is powered', a.join() === 'false,true' && b.join() === 'true,false', { a, b }); L.detach(); }
  { // interface relay + mirror contact + 3-pole contactor driving a motor
    const B = blank(); const s = B.put('std:e_selector', 'S3'); const kr = B.put('std:el_relay_interface', 'K4'); rail(B, s, geomOf(s.ref).ports[0].key); B.wire(s, geomOf(s.ref).ports[1].key, kr, 'A1'); zero(B, kr, 'A2');
    rail(B, kr, '11'); const h14 = lampOn(B, [kr, '14']); const h12 = lampOn(B, [kr, '12']);
    const km = B.put('std:e_coil', 'KM1'); B.wire(s, geomOf(s.ref).ports[1].key, km, 'A1'); zero(B, km, 'A2');
    const mir = B.put('std:el_nc_mirror', 'KM1'); rail(B, mir, '21'); const hm = lampOn(B, [mir, '22']);
    const k3 = B.put('std:el_contactor_3p', 'KM1'); rail(B, k3, '1', 'L1'); const m = B.put('std:el_motor1', 'M1'); B.wire(k3, '2', m, 'L'); B.wire(m, 'N', B.lab('N'), undefined);
    const L = at(link(B), 0.5); const off = [on(L, h14), on(L, h12), on(L, hm), on(L, m)]; L.operate(s.id); at(L, 2); const onn = [on(L, h14), on(L, h12), on(L, hm), on(L, m)];
    ck('interface relay 11-14 / 11-12, mirror contact 21-22 and a 3-pole contactor running a motor follow their coils', off.join() === 'false,true,true,false' && onn.join() === 'true,false,false,true', { off, onn }); L.detach(); }
  { // 1-0-2 selector
    const B = blank(); const s = B.put('std:el_selector_3', 'S4'); rail(B, s, '13'); rail(B, s, '23'); const h1 = lampOn(B, [s, '14']); const h2 = lampOn(B, [s, '24']);
    const L = at(link(B), 0.1); const seq: string[] = []; for (let i = 0; i < 3; i++) { seq.push(`${txt(L, s)}:${+on(L, h1)}${+on(L, h2)}`); L.operate(s.id); at(L, 0.2 + i * 0.1); }
    seq.push(`${txt(L, s)}:${+on(L, h1)}${+on(L, h2)}`);
    ck('1-0-2 selector: position 1 closes 13-14, position 2 closes 23-24, 0 opens both', seq.join(' ') === 'position 0:00 position 1:10 position 2:01 position 0:00', seq); L.detach(); }
  { // two-hand button in series, lit pushbutton
    const B = blank(); const t = B.put('std:el_twohand', 'S5'); rail(B, t, '13'); B.wire(t, '14', t, '23'); const h = lampOn(B, [t, '24']);
    const pl = B.put('std:el_pb_lit', 'S6'); rail(B, pl, 'X1'); zero(B, pl, 'X2');
    const L = at(link(B), 0.1); const a = on(L, h); L.operate(t.id, true); at(L, 0.2); const b = on(L, h); L.operate(t.id, false); at(L, 0.3); const c = on(L, h);
    const lit = !!L.st.parts[(L.b.partOf.get(pl.id) || []).find((x: string) => /lamp$/.test(x))!]?.on;
    ck('two-hand button: both channels close together while held; lit pushbutton lamp lights', !a && b && !c && lit, { a, b, c, lit }); L.detach(); }
  { // NC switches, flow switch, light curtain
    const B = blank(); const ps = B.put('std:el_pswitch_nc', 'B1'); rail(B, ps, '11'); const hp = lampOn(B, [ps, '12']);
    const fsw = B.put('std:el_flow_switch', 'B2'); rail(B, fsw, '13'); const hf = lampOn(B, [fsw, '14']);
    const lc = B.put('std:el_light_curtain', 'B3'); rail(B, lc, 'L+'); zero(B, lc, 'M'); const h1 = lampOn(B, [lc, 'OSSD1']); const h2 = lampOn(B, [lc, 'OSSD2']);
    const L = at(link(B), 0.1); const a = [on(L, hp), on(L, hf), on(L, h1), on(L, h2)]; [ps, fsw, lc].forEach(c => L.operate(c.id)); at(L, 0.2); const b = [on(L, hp), on(L, hf), on(L, h1), on(L, h2)];
    ck('NC pressure switch opens, flow switch closes, light curtain drops both OSSDs when operated', a.join() === 'true,false,true,true' && b.join() === 'false,true,false,false', { a, b }); L.detach(); }
  { // safety relay with an E-stop loop
    const B = blank(); const k = B.put('std:el_coil_safety', 'KS1'); const es = B.put('std:e_estop', 'S0'); rail(B, k, 'A1'); zero(B, k, 'A2'); B.wire(k, 'S11', es, geomOf(es.ref).ports[0].key); B.wire(es, geomOf(es.ref).ports[1].key, k, 'S12');
    rail(B, k, '13'); const h = lampOn(B, [k, '14']);
    const L = at(link(B), 0.2); const a = on(L, h); L.operate(es.id); at(L, 0.4); const b = on(L, h);
    ck('safety relay: output 13-14 closes with the E-stop loop closed and opens when the E-stop is pressed', a && !b, { a, b }); L.detach(); }
  { // ganged protection
    const B = blank(); const q = B.put('std:el_mcb_3p', 'Q1'); ['1', '3', '5'].forEach(x => rail(B, q, x, 'L1')); const r = B.put('std:e_resistor', 'R1', { r: 1 }); B.wire(q, '2', r, geomOf(r.ref).ports[0].key); B.wire(r, geomOf(r.ref).ports[1].key, B.lab('N'), undefined);
    const f = B.put('std:el_fuse_3p', 'F2'); rail(B, f, '1', 'L1'); const r2 = B.put('std:e_resistor', 'R2', { r: 2 }); B.wire(f, '2', r2, geomOf(r2.ref).ports[0].key); B.wire(r2, geomOf(r2.ref).ports[1].key, B.lab('N'), undefined);
    const ov = B.put('std:el_overload_3p', 'F3'); rail(B, ov, '1', 'L1'); const r3 = B.put('std:e_resistor', 'R3', { r: 5 }); B.wire(ov, '2', r3, geomOf(r3.ref).ports[0].key); B.wire(r3, geomOf(r3.ref).ports[1].key, B.lab('N'), undefined);
    const ono = B.put('std:el_overload_no', 'F3'); rail(B, ono, '97'); const hov = lampOn(B, [ono, '98']);
    const b0 = buildNet(B.p); const L = at(link(B), 0.1); const qa = (b0.partOf.get(q.id) || []).map((id: string) => !!L.st.parts[id].trip);
    at(L, 60); const ovt = (b0.partOf.get(ov.id) || []).map((id: string) => !!L.st.parts[id].trip); const fz = (b0.partOf.get(f.id) || []).map((id: string) => !!L.st.parts[id].trip);
    ck('3-pole MCB: a short on pole 1 opens all three poles at once', qa.join() === 'true,true,true' && txt(L, q) === 'TRIPPED', { qa, t: txt(L, q) });
    ck('3-pole fuses: only the overloaded fuse blows', fz.join() === 'true,false,false', fz);
    ck('3-pole overload relay (class 10): 46 A on a 6 A setting trips all poles within 60 s and closes its 97-98 contact', ovt.join() === 'true,true,true' && on(L, hov), { ovt, lamp: on(L, hov) });
    L.reset(q.id); at(L, 60.01); ck('reset closes the breaker again until the short trips it again', (b0.partOf.get(q.id) || []).every((id: string) => L.st.parts[id].trip) && L.events.some((e: any) => e.text === 'reset'), L.events.slice(-4)); L.detach(); }
  { // MPCB magnetic trip, fuse switch, main switch, RCD, RCBO
    const B = blank(); const mp = B.put('std:el_mpcb_3p', 'Q2'); rail(B, mp, '1', 'L1'); const r = B.put('std:e_resistor', 'R4', { r: 2 }); B.wire(mp, '2', r, geomOf(r.ref).ports[0].key); B.wire(r, geomOf(r.ref).ports[1].key, B.lab('N'), undefined);
    const sws = ['el_fuse_switch', 'el_main_switch', 'el_rcd'].map((id, i) => { const c = B.put('std:' + id, 'Q' + (5 + i)); rail(B, c, '1'); return { c, h: lampOn(B, [c, '2']) }; });
    const rc = B.put('std:el_rcbo', 'Q9'); rail(B, rc, '1'); const hr = lampOn(B, [rc, '2']);
    const L = at(link(B), 0.05); const mag = txt(L, mp); const a = sws.map(x => on(L, x.h)); sws.forEach(x => L.operate(x.c.id)); at(L, 0.1); const b = sws.map(x => on(L, x.h));
    ck('MPCB trips magnetically on 115 A (13 × 6.3 A)', mag === 'TRIPPED' && L.events.some((e: any) => /instantly/.test(e.text)), mag);
    ck('fuse switch, main switch and RCD pass power and open when switched off; RCBO passes power', a.every(Boolean) && b.every(x => !x) && on(L, hr), { a, b }); L.detach(); }
  { // VFD with a motor on U / V / W, ready relay; soft starter; servo drive
    const B = blank(); const v = B.put('std:el_vfd', 'U1'); ['L1', 'L2', 'L3'].forEach(x => rail(B, v, x, x)); const s = B.put('std:e_selector', 'S7'); rail(B, s, geomOf(s.ref).ports[0].key); B.wire(s, geomOf(s.ref).ports[1].key, v, 'DI1'); zero(B, v, 'COM');
    const m = B.put('std:el_motor3_pe', 'M2'); B.wire(v, 'U', m, 'U'); B.wire(v, 'V', m, 'V'); B.wire(v, 'W', m, 'W'); rail(B, v, 'RA'); const hr = lampOn(B, [v, 'RC']);
    const ss = B.put('std:el_softstarter', 'U2'); rail(B, ss, '1L1', 'L1'); rail(B, ss, 'IN'); const m2 = B.put('std:el_motor1', 'M3'); B.wire(ss, '2T1', m2, 'L'); B.wire(m2, 'N', B.lab('N'), undefined);
    const sd = B.put('std:el_servo_drive', 'U3'); rail(B, sd, 'L1', 'L1'); const s2 = B.put('std:e_selector', 'S8'); rail(B, s2, geomOf(s2.ref).ports[0].key); B.wire(s2, geomOf(s2.ref).ports[1].key, sd, 'EN');
    const L = at(link(B), 0.5); const a = { m: txt(L, m), ready: on(L, hr), ss: on(L, m2), sd: L.partRead(sd.id) }; L.operate(s.id); L.operate(s2.id); at(L, 3.5);
    const b = { m: txt(L, m), mOn: on(L, m), vfd: txt(L, v), sd: L.partRead(sd.id) };
    ck('VFD: ready relay RA-RC closes on supply; DI1 runs it and the motor on U/V/W follows to full speed', a.m === 'stopped' && a.ready && b.mOn && b.m === 'run 100 %' && /at speed/.test(b.vfd), { a, b });
    ck('soft starter: IN at 24 V switches the motor on', a.ss, a);
    ck('servo drive: EN at 24 V enables it', b.sd?.on && !a.sd?.on, { a: a.sd, b: b.sd }); L.detach(); }
  { // supplies
    const B = blank(); const ms = B.put('std:el_mains_3ph', 'G1'); const m = B.put('std:el_motor1', 'M4'); B.wire(ms, 'L1', m, 'L'); B.wire(m, 'N', ms, 'N');
    const out = ['el_psu_4', 'el_ups', 'el_transformer_ctl'].map((id, i) => { const c = B.put('std:' + id, 'G' + (2 + i)); const port = id === 'el_transformer_ctl' ? '2U1' : '+'; const neg = id === 'el_transformer_ctl' ? '2U2' : '−'; const h = B.put('std:e_lamp', 'HG' + i); B.wire(c, port, h, 'X1'); B.wire(h, 'X2', c, neg); return h; });
    const L = at(link(B), 1); ck('3-phase mains runs a motor; PSU, UPS and control transformer light a lamp on their output', on(L, m) && out.every(h => on(L, h)), { m: txt(L, m), out: out.map(h => txt(L, h)) }); L.detach(); }
  { // PT100 and 4–20 mA transducer following a (fake) running fluid simulation; meters
    const B = blank(); const pt = B.put('std:el_pt100', 'B4'); rail(B, pt, '1'); zero(B, pt, '2');
    const tr = B.put('std:el_ptransducer', 'B5'); const ai = B.put('std:el_plc_ai', 'A1'); rail(B, tr, '+'); B.wire(tr, '−', ai, 'AI');
    const am = B.put('std:el_ammeter', 'P1'); rail(B, am, '1'); const h = lampOn(B, [am, '2']); const vm = B.put('std:el_voltmeter', 'P2'); rail(B, vm, '1'); zero(B, vm, '2');
    const fake: any = { t: 0, hooks: [], live: new Map(), els: [{ tag: 'B5', kind: 'sensor', el: { g: { cls: 'sensor' } }, read: () => ({ val: 5e5 }) }], thermal: { T: 60 } };
    const L = at(link(B, fake), 0.1); const ipt = Math.abs(L.st.parts[(L.b.partOf.get(pt.id) || [])[0]].i); const ma = txt(L, ai);
    fake.thermal.T = 20; fake.els[0].read = () => ({ val: 10e5 }); at(L, 0.2); const ipt2 = Math.abs(L.st.parts[(L.b.partOf.get(pt.id) || [])[0]].i); const ma2 = txt(L, ai);
    ck('PT100 follows the oil temperature (123.1 Ω at 60 °C, 107.7 Ω at 20 °C)', Math.abs(24 / ipt - 123.1) < 0.3 && Math.abs(24 / ipt2 - 107.7) < 0.3, { r60: 24 / ipt, r20: 24 / ipt2 });
    ck('4–20 mA transducer follows the fluid pressure: 5 bar of 10 → 12 mA, 10 bar → 20 mA at the PLC input', ma === '12.0 mA' && ma2 === '20.0 mA', { ma, ma2 });
    ck('ammeter shows the lamp current, voltmeter 24 V', txt(L, am) === '50 mA' && txt(L, vm) === '24.0 V', { am: txt(L, am), vm: txt(L, vm), lamp: txt(L, h) }); L.detach(); }
  { // PLC cards and the stack light
    const B = blank(); const di = B.put('std:el_plc_di8', 'K10'); rail(B, di, 'I0'); const dq = B.put('std:el_plc_do8', 'K11'); const hq = lampOn(B, [dq, 'Q3']);
    const st = B.put('std:el_stack_light', 'H9'); rail(B, st, 'GN'); zero(B, st, 'N');
    const L = at(link(B), 0.1); const b0 = L.b; const i0 = L.st.parts[(b0.partOf.get(di.id) || [])[0]].on; const q0 = on(L, hq); L.operate(dq.id); at(L, 0.2); const q1 = on(L, hq);
    const gn = L.st.parts[(b0.partOf.get(st.id) || []).find((x: string) => /GN$/.test(x))!].on;
    ck('8-channel PLC input card reads I0; output card forced on drives a lamp on Q3; stack light green lights', i0 && !q0 && q1 && gn, { i0, q0, q1, gn }); L.detach(); }

  const failed = checks.filter(c => !c.ok);
  return { summary: { parts: all.length, library: lib.length, stock: stock.length, checks: checks.length, passed: checks.length - failed.length, failed: failed.length }, checks, rows, failed: failed.length > 0 };
}
