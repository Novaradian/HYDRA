// 0.8 PLC parts and logic (plc/cards.ts, cardspec.ts, the card models in elec/libmodels.ts, Rust hydra-plc TONR / MUX /
// NORM_X …). Every new card is placed on the electric sheet of a sample machine, linked to real fluid parts by tag, and
// run with a PLC program on hydra-core (CoreSim), with and without the electric simulation:
//  1. the cards' signals, addresses, fields and Machine tags rows
//  2. pressure gauge → AI card (4–20 mA, 0 … 250 bar) → ST compare → DO card → valve solenoid 1Y1 → cylinder extends to 250 mm;
//     HSC on the cylinder (linear encoder, ×4) counts its travel; temperature card reads the oil; over-range and wire break
//  3. AO card (±10 V) → proportional valve 1V1: the valve command and the cylinder speed follow the counts; STOP value
//  4. PTO position move (trapezoid), velocity mode, PWM → proportional solenoid
//  5. CPU scan time; electric: wired 4–20 mA loop into AI0, transistor output short circuit, relay output times,
//     DI card input delay, CPU without 24 V (STOP, outputs off), safety relay (reset, channel loss, discrepancy lock-out),
//     AO → VFD set point
//  6. Blocks TONR / NORM_X / SCALE_X run on the TS runtime and, translated, on the ST VM, scan for scan the same
// JSDOM_PATH=… node tests/node/run.mjs app tests/engine/plc_parts.ts out.json
import * as S from '@app/store';
import * as P from '@app/machines/prog';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { geomOf } from '@app/designer/geom';
import { defaults, fieldsFor } from '@app/designer/fields';
import * as E from '@app/designer/elec';
import { signals } from '@app/plc/signals';
import { compile } from '@app/plc/compile';
import { Plc } from '@app/plc/runtime';
import { simAdapter } from '@app/plc/link';
import { cpuScan, cards } from '@app/plc/cards';
import { blocksToST } from '@app/plc/toST';
import { ElecLink } from '@app/elec/esim';
import { stIo, stName } from '@app/plc/st';
import * as TL from '@app/designer/taglinks';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
type R = { name: string; ok: boolean; info: string };
const blk = (type: string, fields: any = {}, inputs: any = {}) => ({ type, fields, inputs }); const Vb = (b: any) => ({ block: b });

let nid = 0;
/** a sample machine with room for cards on its electric sheet */
function machine(sid = 's_basic_cyl', mod?: (hyd: any) => void) {
  const p: any = sampleProject(sid); const sheets = Object.values(p.circuits) as any[];
  const hyd = sheets.find(s => s.type === 'hydraulic'); const el = sheets.find(s => s.type === 'electric'); if (mod) mod(hyd);
  const put = (ref: string, tag: string, values: any = {}) => { const g = geomOf(ref); const c = { id: 'pp' + (nid++), ref, tag, x: 400 + nid * 30, y: 300, rot: 0, mirror: false, values: { ...defaults(g), ...values } }; el.components.push(c); return c; };
  const pk = (c: any, port: string) => { const g = geomOf(c.ref); const q = g.ports.find((x: any) => x.key === port || x.name === port); if (!q) throw new Error(`${c.ref} has no port ${port}`); return { c: c.id, p: q.key }; };
  const wire = (a: any, ap: string, b: any, bp: string) => el.pipes.push({ id: 'pw' + (nid++), kind: 'wire', a: pk(a, ap), b: pk(b, bp), pts: [[0, 0], [1, 1]] });
  const lab = (name: string) => put('std:e_label', name);
  const rail = (c: any, port: string, name: string) => wire(c, port, lab(name), geomOf('std:e_label').ports[0].key);
  return { p, hyd, el, put, wire, rail };
}
const hydSheet = (p: any) => (Object.values(p.circuits) as any[]).find(s => s.type === 'hydraulic').id;
/** run a program linked to the machine on hydra-core; `each` sees every 10 ms of machine time */
function runLinked(p: any, pr: any, tEnd: number, o: { elec?: boolean; core?: any; each?: (t: number, rt: any, sim: any, L: any) => void; dt?: number } = {}) {
  const T = signals(p); const c = compile(pr, T); if (!c.ok) throw new Error('compile: ' + c.issues.filter(i => i.level === 'err').map(i => i.text).join('; '));
  const sim: any = new CoreSim(p, hydSheet(p), { beta: 1.4e9, rho: 870, pilotAuto: true }, S.settings.value.solver as any);
  const L = o.elec ? new ElecLink(p, sim, o.core).attach() : null;
  const ad: any = simAdapter(p, pr, c, sim, T); const rt: any = new Plc(pr, c, T, ad); rt.sim = {}; const cs = cpuScan(p, pr.name); if (cs) rt.dt = cs; rt.start();
  const hook: any = (s: any) => { let k = 0; while (ad.tBase + rt.t <= s.t + 1e-9 && k < 20) { rt.scan(); k++; } }; hook.nextAt = () => ad.tBase + rt.t; sim.hooks.push(hook);
  const step = o.dt || 0.01; while (sim.t < tEnd - 1e-9) { sim.run(step, 1e9); o.each?.(sim.t, rt, sim, L); }
  return { rt, sim, T, c, ad, L };
}
const st = (code: string, name = 'Main', scanMs = 10) => ({ id: 'st' + (nid++), name, language: 'ST', scanMs, code });
const sig = (T: any, tag: string) => { const s = T.sigs.find((x: any) => x.tag === tag); if (!s) throw new Error('no signal ' + tag); return s; };
const actX = (sim: any, tag: string) => sim.els.find((e: any) => e.kind === 'actuator' && e.tag === tag)?.state;
const gaugeBar = (sim: any, tag: string) => { const g = sim.els.find((e: any) => e.tag === tag && e.read); const r = g.read(sim); return typeof r?.val === 'number' ? r.val / 1e5 : NaN; };

export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const R: R[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok: !!ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 700) });
  const sect = (name: string, f: () => void) => { try { f(); } catch (e: any) { check(`${name}: runs`, false, (e?.stack || e?.message || String(e)).slice(0, 600)); } };

  // ---------- 1. the parts: library, fields, signals, addresses, Machine tags ----------
  sect('1 parts', () => {
    const ids = ['e_plc_cpu', 'e_plc_di8', 'e_plc_do8t', 'e_plc_do8r', 'e_plc_ai4', 'e_plc_ao2', 'e_plc_temp', 'e_plc_hsc', 'e_plc_pto', 'e_safety_relay'];
    const got = ids.map(id => { try { const g: any = geomOf('std:' + id); return { id, cat: g.item?.category, ports: g.ports.length, fields: fieldsFor(g).length, letter: g.letter }; } catch (e: any) { return { id, err: e.message }; } });
    check('10 new PLC parts are in the library (category PLC I/O) with ports and fields', got.every((x: any) => x.cat === 'PLC I/O' && x.ports >= 2 && x.fields >= 2), got);
    const m = machine(); const cpu = m.put('std:e_plc_cpu', '2K1', { scan: 0.02 });
    const taken = E.projectTags(m.p); const a1 = E.newElecTag(m.p, m.el, geomOf('std:e_plc_ai4'), taken);
    const ai = m.put('std:e_plc_ai4', '2K2', { ...a1.values, r1: '0–10 V', l0: '1Z5', l1: '1A1', hi1: 300, u1: 'mm' });
    const a2 = E.newElecTag(m.p, m.el, geomOf('std:e_plc_ai4'), E.projectTags(m.p)); const d1 = E.newElecTag(m.p, m.el, geomOf('std:e_plc_di8'), E.projectTags(m.p));
    check('a new card gets a tag (K) and the next free start address', /^\dK\d+$/.test(a1.tag) && a1.values?.addr === 'IW64' && a2.values?.addr === 'IW72' && d1.values?.addr === 'I1.0', { a1, a2, d1 });
    m.put('std:e_plc_do8t', '2K3', { addr: 'Q4.0', l0: '1Y1' }); m.put('std:e_plc_hsc', '2K4', { l0: '1A1' }); m.put('std:e_plc_pto', '2K5', { mode: 'Velocity (frequency)' });
    const T = signals(m.p); const tags = T.sigs.filter((s: any) => s.src === 'card').map((s: any) => `${s.tag}@${s.addr}:${s.dir}`);
    check('card signals: AI counts / EU / WB / OR, DO bits, HSC, PTO, CPU (channels that are Off give none)', ['2K2.AI0@IW64:ain', '2K2.AI1@IW66:ain', '2K2.AI0.EU@:ain', '2K2.AI1.WB@:in', '2K3.Q0@Q4.0:out', '2K3.Q7@Q4.7:out', '2K3.FAULT@:in', '2K4.CV@ID1000:ain', '2K4.RESET@:out', '2K5.FREQ@QD1000:aout', '2K1.RUN@:in'].every(x => tags.includes(x)) && !tags.some((x: string) => x.startsWith('2K2.AI2')), tags);
    const names = stIo(T).map(x => x.name); check('Structured Text knows them by tag (_2K2_AI0, _2K3_Q0, _2K4_CV)', ['_2K2_AI0', '_2K2_AI0_EU', '_2K3_Q0', '_2K4_CV', '_2K5_FREQ'].every(n => names.includes(n)), names.filter(n => n.startsWith('_2K')));
    const mt = E.machineTags(m.p).filter(r => /2K\d/.test(r.elec)).map(r => `${r.tag}|${r.plc}|${r.status}`);
    check('Machine tags list each card link (tag ↔ card channel ↔ address)', mt.includes('1Z5|IW64|linked') && mt.includes('1A1|IW66|linked') && mt.includes('1Y1|Q4.0|linked') && mt.includes('1A1|ID1000|linked'), mt);
    // renaming a tag (Machine tags pencil) follows into the card Link fields, and a card's own rename into Structured Text
    m.p.programs = { ...(m.p.programs || {}), pz: { id: 'pz', name: 'Z', language: 'ST', code: 'PROGRAM P\nVAR x : LREAL; END_VAR\nx := _2K2_AI0 + _2K2_AI1_EU;\nEND_PROGRAM' } };
    S.project.value = m.p; S.readOnly.value = false; S.resetHistory();
    const ok1 = TL.applyRename(S.project.value, '1Z5', '1B9'); const ok2 = TL.applyRename(S.project.value, '2K2', '2K8'); const q: any = S.project.value;
    const card = cards(q).find(c => c.kind === 'ai')!; check('rename 1Z5 → 1B9 updates AI0’s Link; rename card 2K2 → 2K8 updates its ST names', ok1 && ok2 && card.v.l0 === '1B9' && card.tag === '2K8' && /_2K8_AI0 \+ _2K8_AI1_EU/.test(q.programs.pz.code), { l0: card.v.l0, tag: card.tag, code: q.programs.pz.code });
    void cpu; check('CPU scan time is the program scan time', Math.abs((cpuScan(m.p, 'Any') || 0) - 0.02) < 1e-12, cpuScan(m.p, 'Any'));
  });

  // ---------- 2. gauge → AI → ST → DO → valve → cylinder; HSC; temperature; over-range / wire break ----------
  sect('2 AI → ST → DO → cylinder', () => {
    const m = machine();
    m.put('std:e_plc_ai4', '2K2', { addr: 'IW64', res: '16 bit (15 bit + sign)', filt: 0, upd: 0.005, r0: '4–20 mA', l0: '1Z5', lo0: 0, hi0: 250, r1: '0–10 V', l1: '1A1', lo1: 0, hi1: 300, u1: 'mm',
      r2: '4–20 mA', l2: '1Z5', lo2: 0, hi2: 100, r3: '4–20 mA', l3: 'NOPE' });
    m.put('std:e_plc_do8t', '2K3', { addr: 'Q4.0', l0: '1Y1' });
    m.put('std:e_plc_hsc', '2K4', { l0: '1A1', mode: 'A/B quadrature ×4', ppmm: 100, fmax: 100 }); m.put('std:e_plc_hsc', '2K6', { addr: 'ID1004', l0: '1A1', mode: 'A/B quadrature ×1', ppmm: 100, fmax: 0.5 });
    m.put('std:e_plc_temp', '2K5', { s0: 'Pt100', l0: 'oil', s1: 'Type K', l1: 'NOPE', filt: 0 });
    m.put('std:e_plc_di8', '2K9', { addr: 'I6.0', l0: '1A1−', l1: '1A1+', delay: 0 }); let di0Start: any = null;
    const code = `PROGRAM Main
VAR p_bar, x_mm : LREAL; armed : BOOL; END_VAR
p_bar := SCALE_X(MIN := 0.0, VALUE := NORM_X(MIN := 0, VALUE := _2K2_AI0, MAX := 27648), MAX := 250.0);
x_mm := _2K2_AI1_EU;
IF p_bar > 100.0 THEN armed := TRUE; END_IF;
_2K3_Q0 := armed AND x_mm < 250.0;
END_PROGRAM`;
    const samples: any[] = []; let qOnAt = -1, pAt: any = null;
    const r = runLinked(m.p, st(code), 3.0, { each: (t, rt, sim) => { const Q = rt.out[sig(r0T(), '2K3.Q0').id]; if (di0Start == null) di0Start = [rt.sim[sig(r0T(), '2K9.I0').id], rt.sim[sig(r0T(), '2K9.I1').id]]; if (Q && qOnAt < 0) { qOnAt = t; pAt = { bar: gaugeBar(sim, '1Z5'), ai: rt.sim[sig(r0T(), '2K2.AI0').id] }; } if (Math.abs(t - Math.round(t * 2) / 2) < 1e-6) samples.push({ t, x: actX(sim, '1A1').x * 1000, ai0: rt.sim[sig(r0T(), '2K2.AI0').id], bar: gaugeBar(sim, '1Z5'), cv: rt.sim[sig(r0T(), '2K4.CV').id] }); } });
    function r0T() { return signals(m.p); }
    const T = r.T; const g = (tag: string) => r.rt.sim[sig(T, tag).id];
    check('no PLC fault', !r.rt.fault && r.rt.state === 'running', r.rt.fault);
    check('the gauge pressure reaches the program as counts: DO Q0 switches on once p > 100 bar', qOnAt > 0 && pAt.bar > 100 && Math.abs(pAt.ai - pAt.bar / 250 * 27648) <= 27648 * 0.02, { qOnAt, pAt });
    const x = actX(r.sim, '1A1').x * 1000; const bar = gaugeBar(r.sim, '1Z5');
    check('DO Q0 → solenoid 1Y1 → cylinder 1A1 extends and stops at 250 mm (AI1 0–10 V position)', x > 240 && x < 262 && !r.rt.out[sig(T, '2K3.Q0').id], { x, samples });
    const exp = Math.round(bar / 250 * 27648); check('AI0 counts = p / 250 bar × 27648 (16 bit, at rest)', Math.abs(g('2K2.AI0') - exp) <= 3, { counts: g('2K2.AI0'), exp, bar });
    check('AI0.EU in bar matches the gauge', Math.abs(g('2K2.AI0.EU') - bar) < 0.05, { eu: g('2K2.AI0.EU'), bar });
    check('AI1.EU (0–10 V, 0 … 300 mm) = cylinder position', Math.abs(g('2K2.AI1.EU') - x) < 0.2, { eu: g('2K2.AI1.EU'), x });
    check('AI2 (0 … 100 bar range at > 100 bar): over-range flag, value 32767, no wire break', g('2K2.AI2.OR') === true && g('2K2.AI2') === 32767 && g('2K2.AI2.WB') === false, { or: g('2K2.AI2.OR'), v: g('2K2.AI2'), bar });
    check('AI3 linked to a tag not in the run: 0 mA, wire-break flag, 32767', g('2K2.AI3.WB') === true && g('2K2.AI3') === 32767, { wb: g('2K2.AI3.WB'), v: g('2K2.AI3') });
    const cv = g('2K4.CV'); check('HSC ×4, 100 lines/mm counts the cylinder travel: CV = x × 400', Math.abs(cv - x * 400) <= 2, { cv, exp: x * 400 });
    const cv6 = g('2K6.CV'); check('HSC with a 0.5 kHz input limit loses pulses at speed: over-frequency flag, fewer counts', g('2K6.OVF') === true && cv6 < x * 100 - 10, { cv6, full: x * 100, ovf: g('2K6.OVF') });
    const T0 = r.sim.thermal?.T ?? 40; check('Temperature card T0 (Pt100, oil) = oil temperature in 0.1 °C', Math.abs(g('2K5.T0') - Math.round(T0 * 10)) <= 1 && g('2K5.T0.WB') === false, { t0: g('2K5.T0'), T0 });
    check('Temperature card T1 linked to nothing: wire break, 32767', g('2K5.T1.WB') === true && g('2K5.T1') === 32767, { wb: g('2K5.T1.WB'), v: g('2K5.T1') });
    check('DI card linked to cylinder ends: I0 (1A1−) true at rest, false once it moved; I1 (1A1+) false', di0Start?.[0] === true && di0Start?.[1] === false && g('2K9.I0') === false && g('2K9.I1') === false, { start: di0Start, end: [g('2K9.I0'), g('2K9.I1')] });
    void samples;
  });

  // ---------- 3. AO → proportional valve ----------
  sect('3 AO → proportional valve', () => {
    const swap = (hyd: any) => { const v = hyd.components.find((c: any) => c.tag === '1V1'); v.ref = 'std:v_43_prop'; v.values = { ...defaults(geomOf('std:v_43_prop')), ya: '1Y1', yb: '1Y2' }; };
    const speeds: Record<string, number> = {}; const cmds: Record<string, number> = {};
    // small openings, so the valve meters the flow (wide open, the fixed pump's 22 L/min sets the speed): 3 % and 6 % of ±10 V
    for (const [lbl, counts] of [['25 %', -6912], ['50 %', -13824], ['3 %', -829], ['6 %', -1659]] as [string, number][]) { // negative: towards solenoid a (extend)
      const m = machine('s_basic_cyl', swap); m.put('std:e_plc_ao2', '2K7', { r0: '±10 V', l0: '1V1', lo0: -100, hi0: 100, stop: 'Zero (0 V / 0 mA)', r1: 'Off' });
      let x0 = 0, x1 = 0;
      const r = runLinked(m.p, st(`PROGRAM Main\n_2K7_AQ0 := ${counts};\nEND_PROGRAM`), 1.2, { each: (t, rt, sim) => { if (Math.abs(t - 0.6) < 1e-6) x0 = actX(sim, '1A1').x; if (Math.abs(t - 0.8) < 1e-6) x1 = actX(sim, '1A1').x; } });
      const v = r.sim.els.find((e: any) => e.kind === 'valve' && e.tag === '1V1'); cmds[lbl] = r.sim.live.get(v.el.key)?.cmd?.get(); speeds[lbl] = Math.abs(x1 - x0) / 0.2;
      if (lbl === '50 %') { r.rt.stop(); r.ad.detach(); const after = r.sim.live.get(v.el.key)?.cmd?.get(); check('AO STOP value Zero: the valve is centred when the PLC stops', Math.abs(after) < 1e-9, after); }
      if (lbl === '25 %') { const m2 = machine('s_basic_cyl', swap); m2.put('std:e_plc_ao2', '2K7', { r0: '±10 V', l0: '1V1', stop: 'Hold the last value', r1: 'Off' }); const r2 = runLinked(m2.p, st(`PROGRAM Main\n_2K7_AQ0 := -6912;\nEND_PROGRAM`), 0.2);
        r2.rt.stop(); r2.ad.detach(); const v2 = r2.sim.els.find((e: any) => e.kind === 'valve' && e.tag === '1V1'); const held = r2.sim.live.get(v2.el.key)?.cmd?.get();
        const m3 = machine('s_basic_cyl', swap); m3.put('std:e_plc_ao2', '2K7', { r0: '±10 V', l0: '1V1', stop: 'Substitute value', sub: 10, r1: 'Off' }); const r3 = runLinked(m3.p, st(`PROGRAM Main\n_2K7_AQ0 := -6912;\nEND_PROGRAM`), 0.2);
        r3.rt.stop(); r3.ad.detach(); const v3 = r3.sim.els.find((e: any) => e.kind === 'valve' && e.tag === '1V1'); const subst = r3.sim.live.get(v3.el.key)?.cmd?.get();
        check('AO STOP value Hold keeps −0.25, Substitute 10 % gives +0.10', Math.abs(held + 0.25) < 1e-6 && Math.abs(subst - 0.1) < 1e-6, { held, subst }); }
    }
    check('AO counts → valve command (±10 V: −6912 → −0.25, −13824 → −0.50)', Math.abs(cmds['25 %'] + 0.25) < 1e-6 && Math.abs(cmds['50 %'] + 0.5) < 1e-6, cmds);
    check('the cylinder extends; wide open (25 %, 50 %) the pump flow sets its speed', speeds['25 %'] > 0.1 && Math.abs(speeds['50 %'] - speeds['25 %']) < 0.01, speeds);
    check('metering: twice the opening (6 % vs 3 %) runs the cylinder about twice as fast', speeds['3 %'] > 0.002 && speeds['6 %'] / speeds['3 %'] > 1.6 && speeds['6 %'] / speeds['3 %'] < 2.4, { speeds, ratio: speeds['6 %'] / speeds['3 %'] });
    // PWM on one proportional solenoid
    const m = machine('s_basic_cyl', swap); m.put('std:e_plc_pto', '2K8', { mode: 'PWM (duty cycle)', l0: '1Y1' });
    const r = runLinked(m.p, st(`PROGRAM Main\n_2K8_EN := TRUE; _2K8_DUTY := 40.0;\nEND_PROGRAM`), 0.3);
    const v = r.sim.els.find((e: any) => e.kind === 'valve' && e.tag === '1V1'); const cmd = r.sim.live.get(v.el.key)?.cmd?.get();
    check('PWM 40 % on solenoid 1Y1 (side a) → valve command −0.40', Math.abs(cmd + 0.4) < 1e-9, cmd);
  });

  // ---------- 4. PTO ----------
  sect('4 PTO', () => {
    const m = machine(); m.put('std:e_plc_pto', '2K9', { mode: 'Position (move to target)', fmax: 20000, acc: 100000, ppmm: 200 }); m.put('std:e_plc_pto', '2K10', { addr: 'QD1004', mode: 'Velocity (frequency)', fmax: 50000, acc: 100000 });
    let doneAt = -1, fpk = 0, f2 = 0;
    const r = runLinked(m.p, st(`PROGRAM Main\nVAR t : TON; END_VAR\n_2K9_EN := TRUE; _2K9_TARGET := 10000; t(IN := TRUE, PT := T#100ms); _2K9_START := t.Q;\n_2K10_EN := TRUE; _2K10_FREQ := -5000.0;\nEND_PROGRAM`), 1.2,
      { each: (t, rt) => { const T = r1T(); if (rt.sim[sig(T, '2K9.DONE').id] && doneAt < 0) doneAt = t; fpk = Math.max(fpk, rt.sim[sig(T, '2K9.FACT').id] || 0); if (Math.abs(t - 0.2) < 1e-6) f2 = rt.sim[sig(T, '2K10.FACT').id]; } });
    function r1T() { return signals(m.p); }
    const T = r.T; const g = (tag: string) => r.rt.sim[sig(T, tag).id];
    // 10 000 pulses at 20 kHz, 100 kHz/s: 0.2 s up (2 000), 0.3 s at speed (6 000), 0.2 s down (2 000) = 0.7 s after START at 0.1 s
    check('PTO position move: exactly 10 000 pulses, DONE about 0.8 s, top frequency 20 kHz', g('2K9.POS') === 10000 && doneAt > 0.77 && doneAt < 0.84 && Math.abs(fpk - 20000) < 1, { pos: g('2K9.POS'), doneAt, fpk });
    check('PTO velocity mode: −5 kHz reached by 0.2 s (ramp 100 kHz/s), at-speed flag, position counts down', Math.abs(f2 + 5000) < 1 && g('2K10.ATSPEED') === true && g('2K10.POS') < -4000, { f2, pos: g('2K10.POS') });
  });

  // ---------- 5. CPU and the electric side ----------
  sect('5 electric', () => {
    const m = machine();
    const cpu = m.put('std:e_plc_cpu', '2K1', { scan: 0.005 }); m.rail(cpu, 'L+', '+24V'); m.rail(cpu, 'M', '0V');
    // a 4–20 mA loop: +24 V → 1250 Ω → AI0 (250 Ω input) = 16 mA
    const ai = m.put('std:e_plc_ai4', '2K2', { r0: '4–20 mA', filt: 0, lo0: 0, hi0: 250 }); const res = m.put('std:e_resistor', '2R1', { r: 1250 }); m.rail(res, '1', '+24V'); m.wire(res, '2', ai, 'AI0');
    // transistor outputs: Q0 a lamp, Q1 a 10 Ω short circuit
    const dq = m.put('std:e_plc_do8t', '2K3', { addr: 'Q4.0', imax: 0.5 }); m.rail(dq, 'L+', '+24V'); m.rail(dq, 'M', '0V');
    const h1 = m.put('std:e_lamp', '2H1'); m.wire(dq, 'Q0', h1, geomOf('std:e_lamp').ports[0].key); m.rail(h1, geomOf('std:e_lamp').ports[1].key, '0V');
    const rs = m.put('std:e_resistor', '2R2', { r: 10 }); m.wire(dq, 'Q1', rs, '1'); m.rail(rs, '2', '0V');
    // relay outputs: 1L from +24 V, Q0 a lamp (operate 10 ms, release 5 ms)
    const rq = m.put('std:e_plc_do8r', '2K4', { addr: 'Q5.0', ton: 0.01, toff: 0.005 }); m.rail(rq, '1L', '+24V'); const h2 = m.put('std:e_lamp', '2H2'); m.wire(rq, 'Q0', h2, geomOf('std:e_lamp').ports[0].key); m.rail(h2, geomOf('std:e_lamp').ports[1].key, '0V');
    // DI card: a pushbutton from +24 V to I0, input delay 3 ms
    const di = m.put('std:e_plc_di8', '2K5', { addr: 'I4.0', delay: 0.003 }); const pb = m.put('std:e_pb_no', '2S1'); m.rail(pb, geomOf('std:e_pb_no').ports[0].key, '+24V'); m.wire(pb, geomOf('std:e_pb_no').ports[1].key, di, 'I0');
    // safety relay: two NC channels, reset button, output 13-14 to a lamp
    const sr = m.put('std:e_safety_relay', '2K6', { reset: 'Monitored manual (on release of S33–S34)', disc: 0.5 }); m.rail(sr, 'A1', '+24V'); m.rail(sr, 'A2', '0V');
    const c1 = m.put('std:e_pb_nc', '2S2'), c2 = m.put('std:e_pb_nc', '2S3'), rb = m.put('std:e_pb_no', '2S4'); const pnc = geomOf('std:e_pb_nc').ports, pno = geomOf('std:e_pb_no').ports;
    m.wire(sr, 'S11', c1, pnc[0].key); m.wire(c1, pnc[1].key, sr, 'S12'); m.wire(sr, 'S21', c2, pnc[0].key); m.wire(c2, pnc[1].key, sr, 'S22'); m.wire(sr, 'S33', rb, pno[0].key); m.wire(rb, pno[1].key, sr, 'S34');
    const h3 = m.put('std:e_lamp', '2H3'); m.rail(sr, '13', '+24V'); m.wire(sr, '14', h3, geomOf('std:e_lamp').ports[0].key); m.rail(h3, geomOf('std:e_lamp').ports[1].key, '0V');
    // AO → VFD set point
    const vfd = m.put('std:e_vfd', '3T1', { tup: 0.5, tdown: 0.5 }); m.rail(vfd, 'L', 'L1'); m.rail(vfd, 'N', 'N'); m.rail(vfd, 'DI1', '+24V'); m.rail(vfd, 'DCOM', '0V');
    m.put('std:e_plc_ao2', '2K7', { addr: 'QW80', r0: 'Off', r1: '0–10 V', l1: '3T1', lo1: 0, hi1: 100 });
    const code = `PROGRAM Main
VAR n : INT; END_VAR
n := n + 1;
_2K3_Q0 := TRUE; _2K3_Q1 := n > 10;
_2K4_Q0 := n >= 20;
_2K7_AQ1 := 13824;
END_PROGRAM`;
    const tr: any = {}; const ev: any[] = [];
    const ops = (L: any, comp: string, down: boolean) => L.operate(comp, down);
    const r = runLinked(m.p, st(code), 3.0, { elec: true, core, dt: 0.001, each: (t, rt, sim, L) => {
      const T = rT(); const near = (x: number) => Math.abs(t - x) < 5e-4;
      if (near(0.05)) { tr.run = rt.sim[sig(T, '2K1.RUN').id]; tr.scan = rt.sim[sig(T, '2K1.SCAN').id]; tr.ai = rt.sim[sig(T, '2K2.AI0').id]; tr.ma = (L.pst(ai.id + ':AI0')?.i || 0) * 1000; tr.h1 = L.pst(h1.id)?.on; }
      const rel = L.pst(h2.id)?.on; if (rel && tr.relayOn == null) tr.relayOn = t; if (rt.out[sig(T, '2K4.Q0').id] && tr.cmdOn == null) tr.cmdOn = t;
      if (near(0.3)) { tr.flt = rt.sim[sig(T, '2K3.FAULT').id]; tr.q1 = L.pst(dq.id + ':Q1')?.closed; tr.h1b = L.pst(h1.id)?.on; }
      if (near(0.4)) ops(L, pb.id, true); if (L.pst(di.id + ':I0')?.on && tr.diElec == null) tr.diElec = t; if (rt.sim[sig(T, '2K5.I0').id] && tr.diProg == null) tr.diProg = t;
      if (near(0.5)) tr.safe0 = L.safety(sr.id); if (near(0.6)) ops(L, rb.id, true); if (near(0.65)) ops(L, rb.id, false);
      if (near(0.7)) { tr.safe1 = L.safety(sr.id); tr.h3 = L.pst(h3.id)?.on; tr.saf = rt.sim[sig(T, '2K6.OK').id]; }
      if (near(0.8)) ops(L, c1.id, true); if (near(0.85)) { tr.safe2 = L.safety(sr.id); ops(L, c1.id, false); }
      if (near(0.95)) tr.safe3 = L.safety(sr.id); // closed again, still off until reset
      if (near(1.0)) ops(L, rb.id, true); if (near(1.05)) ops(L, rb.id, false); if (near(1.1)) tr.safe4 = L.safety(sr.id);
      if (near(1.2)) ops(L, c2.id, true); if (near(1.9)) { tr.safe5 = L.safety(sr.id); } // only channel 2 open for 0.7 s: discrepancy
      if (near(2.0)) { ops(L, rb.id, true); } if (near(2.05)) ops(L, rb.id, false); if (near(2.1)) tr.safe6 = L.safety(sr.id);
      if (near(2.2)) { ops(L, c1.id, true); } if (near(2.3)) { ops(L, c1.id, false); ops(L, c2.id, false); } if (near(2.4)) { ops(L, rb.id, true); } if (near(2.45)) ops(L, rb.id, false); if (near(2.5)) tr.safe7 = L.safety(sr.id);
      if (near(2.9)) { tr.vfd = L.pst(vfd.id)?.speed; tr.rAi = L.partRead(ai.id); tr.rCpu = L.partRead(cpu.id); tr.rDq = L.partRead(dq.id); tr.rSr = L.partRead(sr.id); }
      void ev; } });
    function rT() { return signals(m.p); }
    check('CPU scan time 5 ms is used; CPU RUN with 24 V', r.rt.dt === 0.005 && tr.run === true && tr.scan === 5, { dt: r.rt.dt, run: tr.run, scan: tr.scan });
    check('wired 4–20 mA loop (+24 V, 1250 Ω, 250 Ω input ≈ 16 mA) → AI0 counts = (mA − 4) / 16 × 27648', Math.abs(tr.ma - 16) < 0.05 && Math.abs(tr.ai - (tr.ma - 4) / 16 * 27648) <= 2, { mA: tr.ma, counts: tr.ai, exp: (tr.ma - 4) / 16 * 27648 });
    check('transistor Q0 lights its lamp', tr.h1 === true, tr.h1);
    check('transistor Q1 into 10 Ω (2.4 A > 0.5 A): switched off, card FAULT flag, Q0 still on', tr.flt === true && tr.q1 === false && tr.h1b === true, { flt: tr.flt, q1: tr.q1, h1: tr.h1b });
    check('relay output closes 10 ms after the program\'s command', tr.cmdOn > 0 && Math.abs(tr.relayOn - tr.cmdOn - 0.01) < 0.0021, { cmd: tr.cmdOn, lamp: tr.relayOn });
    check('DI card: the program sees the button after its 3 ms input delay', tr.diElec != null && tr.diProg != null && tr.diProg - tr.diElec >= 0.003 - 1e-9 && tr.diProg - tr.diElec < 0.003 + 0.0051, { elec: tr.diElec, prog: tr.diProg });
    check('safety relay: both channels closed but no reset yet → outputs off', tr.safe0 && !tr.safe0.ok && tr.safe0.c1 && tr.safe0.c2, tr.safe0);
    check('safety relay: reset (on release) → outputs on, lamp on 13-14, PLC status OK', tr.safe1?.ok === true && tr.h3 === true && tr.saf === true, { s: tr.safe1, h3: tr.h3, saf: tr.saf });
    check('safety relay: channel 1 opens → off; closing it again stays off until reset; reset → on', tr.safe2?.ok === false && tr.safe3?.ok === false && tr.safe4?.ok === true, { s2: tr.safe2, s3: tr.safe3, s4: tr.safe4 });
    check('safety relay: only channel 2 open for 0.7 s → discrepancy lock-out; reset does not help; both open, both closed, reset → on', tr.safe5?.flt === true && tr.safe6?.ok === false && tr.safe6?.flt === true && tr.safe7?.ok === true && tr.safe7?.flt === false, { s5: tr.safe5, s6: tr.safe6, s7: tr.safe7 });
    check('AO 0–10 V 13824 counts (5 V) → VFD 3T1 set point 50 %, the drive runs at 50 %', Math.abs((tr.vfd ?? 0) - 0.5) < 0.01, tr.vfd);
    check('readouts on the electric sheet: AI shows mA and counts, CPU RUN, DO bits with FAULT, safety relay state', /AI0 16\.0 mA · 207\d\d/.test(tr.rAi?.text || '') && tr.rCpu?.text === 'RUN' && /Q 11000000 · FAULT/.test(tr.rDq?.text || '') && /outputs ON/.test(tr.rSr?.text || ''), { ai: tr.rAi, cpu: tr.rCpu, dq: tr.rDq, sr: tr.rSr });
    // CPU without 24 V: STOP, every output off
    const m2 = machine(); const cpu2 = m2.put('std:e_plc_cpu', '2K1', {}); m2.rail(cpu2, 'M', '0V'); const dq2 = m2.put('std:e_plc_do8t', '2K3', { addr: 'Q4.0', l0: '1Y1' }); m2.rail(dq2, 'L+', '+24V'); m2.rail(dq2, 'M', '0V');
    const r2 = runLinked(m2.p, st(`PROGRAM Main\n_2K3_Q0 := TRUE;\nEND_PROGRAM`), 0.5, { elec: true, core });
    const T2 = r2.T; check('CPU without 24 V: RUN flag false, DO Q0 off on the terminal and at the valve (cylinder still)', r2.rt.sim[sig(T2, '2K1.RUN').id] === false && r2.L.pst(dq2.id + ':Q0')?.closed === false && Math.abs(actX(r2.sim, '1A1').x) < 1e-4, { run: r2.rt.sim[sig(T2, '2K1.RUN').id], q0: r2.L.pst(dq2.id + ':Q0'), x: actX(r2.sim, '1A1').x });
    void cpu;
  });

  // ---------- 6. Blocks TONR / NORM_X / SCALE_X, and their ST translation ----------
  sect('6 Blocks logic', () => {
    const m = machine(); m.put('std:e_plc_ai4', '2K2', { r0: '4–20 mA' }); const T = signals(m.p); const ai0 = sig(T, '2K2.AI0').id; const iy = T.sigs.find((s: any) => s.dir === 'in' && s.src === 'plc')!.id; const qy = T.sigs.find((s: any) => s.dir === 'out' && s.src === 'plc')!.id;
    const vars = [P.vdef('vb', 'Bar', 'FLOAT', '0'), P.vdef('ve', 'Et', 'FLOAT', '0'), P.vdef('vq', 'Done', 'BOOL', 'FALSE')];
    const tops = [P.hat('hy_main', 0, 0, [
      blk('hy_tonr', { NAME: 'TR' }, { IN: P.inp(iy), PT: P.n(1), R: P.cmp(P.ain(ai0), 'LT', P.n(0)) }),
      P.set('ve', Vb(blk('hy_timer_et', { NAME: 'TR' }))), P.set('vq', Vb(blk('hy_timer_q', { NAME: 'TR' }))),
      P.set('vb', Vb(blk('hy_scalex', {}, { V: Vb(blk('hy_normx', {}, { V: P.ain(ai0), MIN: P.n(0), MAX: P.n(27648) })), MIN: P.n(0), MAX: P.n(250) }))),
      blk('controls_if', {}, { IF0: P.v('vq'), DO0: { block: P.out(qy, true) } })])];
    const bp: any = { id: 'b1', name: 'B', language: 'Blocks', scanMs: 10, vars, ws: P.ws(tops) };
    const script = (t: number, s: any) => { s[iy] = (t >= 0.1 && t < 0.5) || (t >= 1.0 && t < 1.8); s[ai0] = t < 2.0 ? 13824 : -100; };
    const runIt = (pr: any) => { const c = compile(pr, T); if (!c.ok) throw new Error(c.issues.map(i => i.text).join('; ')); const rt: any = new Plc(pr, c, T, { name: 't', read() { }, write() { } }); rt.sim = {}; rt.start(); const tr: any[] = [];
      for (let i = 0; i < 250; i++) { script(+(i * rt.dt).toFixed(9), rt.sim); rt.scan(); tr.push([+(+rt.v.ve || 0).toFixed(6), rt.v.vq, +(+rt.v.vb || 0).toFixed(6), !!rt.out[qy]]); } return { rt, tr, c }; };
    const A = runIt(bp); const at = (i: number) => A.tr[i];
    // IN true 0.1 … 0.5 s (0.4 s), then from 1.0 s: total 1 s reached at 1.6 s; reset by AI < 0 from 2.0 s
    check('Blocks TONR: 0.4 s kept while the input is off, done at 1.6 s, cleared by its reset', Math.abs(at(80)[0] - 0.4) < 0.011 && at(80)[1] === false && at(158)[1] === false && at(162)[1] === true && at(162)[0] === 1 && at(205)[1] === false && at(205)[0] === 0, { a80: at(80), a158: at(158), a162: at(162), a205: at(205) });
    check('Blocks NORM_X → SCALE_X: 13824 counts → 125 bar', at(50)[2] === 125, at(50));
    const tr = blocksToST(bp, T); check('Blocks with TONR / NORM_X / SCALE_X translate to ST', tr.ok && /NORM_X\(/.test(tr.code) && /SCALE_X\(/.test(tr.code), { missing: tr.missing, problems: tr.problems });
    if (tr.ok) { const B = runIt({ id: 's1', name: 'S', language: 'ST', scanMs: 10, code: tr.code, fromBlocks: tr.meta }); const stv: any = {}; (B.c as any).stVars?.().forEach((x: any) => { stv[x.name] = x.value; });
      const ev = (x: any) => x.rt.events.map((e: any) => `${e.t.toFixed(3)} ${e.v}`).join('|');
      check('the ST translation gives the same output changes, scan for scan', ev(A) === ev(B), { blocks: ev(A), st: ev(B) });
      check('… and the same TONR time and scaled value at the end', Math.abs(+stv.ET - A.rt.v.ve) < 1e-9 && Math.abs(+stv.BAR - A.rt.v.vb) < 1e-9, { st: [stv.ET, stv.BAR], blocks: [A.rt.v.ve, A.rt.v.vb] }); }
    // ST native TONR in the app runtime
    const S2 = runIt(st(`PROGRAM Main\nVAR t : TONR; END_VAR\nt(IN := ${stName(T.byId.get(iy).tag)}, PT := T#1s, R := FALSE);\nEND_PROGRAM`));
    check('ST TONR compiles and runs in the app', S2.rt.state === 'running' && !S2.rt.fault, S2.rt.fault);
  });

  const failed = R.filter(r => !r.ok);
  return { summary: { checks: R.length, passed: R.length - failed.length, failed: failed.length }, failed: failed.length, results: R };
}
