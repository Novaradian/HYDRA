// M4 check (no browser): the electric sheets of the five electric samples run on hydra-core's electric solver,
// linked to the fluid sheets and the PLC by tags, with the fluid side on hydra-core (the only engine).
//  - s_dol: start / stop latch with seal-in contact, E-stop, run lamp, motor (this is golden #28 drawn in the app)
//  - s_interlock: forward / reverse contactors can never both pull in
//  - s_basic_cyl: pump start button → contactor → motor → pump runs; PLC (ST) reads the pushbutton through its
//    input terminal and drives solenoid 1Y1 through its output and the coil; the cylinder extends
//  - s_press: the press inputs see the start button and the limit switches watching the cylinder
//  - s_sequence: the sample's ST program runs its A+ B+ A- B- cycle with real coils and limit switches
import * as S from '@app/store';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { signals } from '@app/plc/signals';
import { compile } from '@app/plc/compile';
import { Plc } from '@app/plc/runtime';
import { simAdapter } from '@app/plc/link';
import { buildNet, ElecLink as ElecLink0, ELEC } from '@app/elec/esim';
import { DriveSet } from '@app/designer/drives';
// 0.8: pumps follow their motor through the prime-mover layer (designer/drives.ts), as Simulate does
class ElecLink extends ElecLink0 { D: any = null; detach() { const sim: any = this.sim; super.detach(); this.D?.release(sim); } attach() { super.attach(); const sim: any = this.sim; if (sim?.drives) { const D = new DriveSet(sim.drives).attach(sim, true); this.D = D; const h: any = (s: any) => D.update(s, (t: string) => this.motorSpeedByTag(t), s.dt); sim.hooks.push(h); D.update(sim, (t: string) => this.motorSpeedByTag(t), 0); } return this; } }
import * as SimMod from '@app/designer/sim';
import * as E from '@app/designer/elec';
import { geomOf } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
type R = { name: string; ok: boolean; info: string };

export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const R: R[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 600) });
  const so = S.settings.value.solver as any; const opts = { beta: 1.4e9, rho: 870, pilotAuto: true };
  const compByTag = (p: any, tag: string, id?: string) => E.elecParts(p).find(e => e.comp.tag === tag && (!id || (e.g.item?.simAs || e.g.item?.id) === id))!.comp.id;
  const mk = (_eng: string, p: any, sheet: string) => new CoreSim(p, sheet, opts, so);
  const go = (sim: any, t: number) => { while (sim.t < t - 1e-9) sim.run(Math.min(0.02, t - sim.t), 1e9); };

  // ---- netlists ----
  for (const sid of ['s_basic_cyl', 's_press', 's_sequence', 's_dol', 's_interlock']) {
    const p: any = sampleProject(sid); const b = buildNet(p);
    const kinds: Record<string, number> = {}; b.net.parts.forEach((x: any) => kinds[x.k] = (kinds[x.k] || 0) + 1);
    check(`${sid}: netlist built with a supply`, !!kinds.src && !b.issues.some(i => i.level === 'warn'), { nodes: b.net.nodes, kinds, issues: b.issues });
  }

  // ---- s_dol: golden #28 in the app ----
  for (const eng of ['core']) {
    const p: any = sampleProject('s_dol'); const sheet = E.elecSheets(p)[0].id; let sim: any;
    try { sim = mk(eng, p, sheet); } catch (e: any) { check(`s_dol ${eng}: electric sheet opens as a simulation`, false, e.message); continue; }
    const L = new ElecLink(p, sim, core).attach();
    const start = compByTag(p, '1S3'), stop = compByTag(p, '1S2'), estop = compByTag(p, '1S1'), coil = compByTag(p, '1K1', 'e_coil'), lamp = compByTag(p, '1H1'), motor = compByTag(p, '1M1');
    const rail = [...L.b.compOf.entries()].find(([id, c]) => id.endsWith(':rail') && c.tag === '+24V')![0];
    go(sim, 0.1); const off0 = !L.part(coil).on;
    L.operate(start, true); go(sim, 0.2); L.operate(start, false); go(sim, 1.0);
    const latched = L.part(coil).on && L.part(lamp).on && L.part(motor).on;
    L.operate(stop, true); go(sim, 1.1); L.operate(stop, false); go(sim, 1.5); const stopped = !L.part(coil).on && !L.part(lamp).on;
    L.operate(start, true); go(sim, 1.6); L.operate(start, false); go(sim, 2.0); const again = L.part(coil).on;
    L.el.set(rail, 'closed', 0); go(sim, 2.2); const lost = !L.part(coil).on; L.el.set(rail, 'closed', 1); go(sim, 3.0); const noRestart = !L.part(coil).on;
    L.operate(start, true); go(sim, 3.1); L.operate(start, false); L.operate(estop); go(sim, 3.5); const eOff = !L.part(coil).on; L.operate(start, true); go(sim, 3.6); L.operate(start, false); const eHeld = !L.part(coil).on;
    L.operate(estop); go(sim, 4.0);
    const pulls = L.events.filter(x => x.part === coil && x.text === 'pulled in').map(x => +x.t.toFixed(4));
    check(`s_dol ${eng}: latches on Start, drops on Stop and on supply loss, no restart, E-stop holds it off (golden #28)`, off0 && latched && stopped && again && lost && noRestart && eOff && eHeld, { off0, latched, stopped, again, lost, noRestart, eOff, eHeld, pulls });
    check(`s_dol ${eng}: coil pulls in 20 ms after Start, exactly at 0.12 s`, Math.abs(pulls[0] - 0.12) < 1e-6, pulls);
    L.detach();
  }

  // ---- s_interlock ----
  {
    const p: any = sampleProject('s_interlock'); const sim: any = mk('core', p, E.elecSheets(p)[0].id); const L = new ElecLink(p, sim, core).attach();
    const fwd = compByTag(p, '1S2'), rev = compByTag(p, '1S3'), k1 = compByTag(p, '1K1', 'e_coil'), k2 = compByTag(p, '1K2', 'e_coil');
    L.operate(fwd, true); go(sim, 0.2); const a = L.part(k1).on && !L.part(k2).on;
    L.operate(rev, true); go(sim, 0.5); const b = L.part(k1).on && !L.part(k2).on; L.operate(fwd, false); go(sim, 0.6);
    const c = !L.part(k1).on && L.part(k2).on; // forward released (no seal-in in this sample) → reverse can pull in
    L.operate(fwd, true); go(sim, 1.0); const d = !L.part(k1).on && L.part(k2).on;
    const both = L.events.some(x => x.text === 'pulled in') && !(L.part(k1).on && L.part(k2).on);
    check('s_interlock: forward and reverse never pull in together', a && b && c && d && both, { a, b, c, d, ev: L.events.map(x => [x.t.toFixed(3), x.part.slice(-4), x.text]) });
    L.detach();
  }

  // ---- s_basic_cyl: pump contactor and PLC through the terminals ----
  for (const eng of ['core']) {
    const p: any = sampleProject('s_basic_cyl'); const sheet = E.fluidSheets(p)[0].id; const sim: any = mk(eng, p, sheet); const L = new ElecLink(p, sim, core).attach();
    const T = signals(p); const pr: any = { id: 'st', name: 'Jog', language: 'ST', scanMs: 10, code: 'PROGRAM Main\n_1Y1 := _1S1;\n_1Y2 := _1S2;\nEND_PROGRAM' };
    const c = compile(pr, T); if (!c.ok) { check(`s_basic_cyl ${eng}: program compiles`, false, c.issues); continue; }
    const ad: any = simAdapter(p, pr, c, sim, T); const rt: any = new Plc(pr, c, T, ad); rt.sim = {}; rt.start();
    const hook: any = (s: any) => { let k = 0; while (ad.tBase + rt.t <= s.t + 1e-9 && k < 20) { rt.scan(); k++; } }; hook.nextAt = () => ad.tBase + rt.t; sim.hooks.push(hook);
    const pumpKey = sim.els.find((e: any) => e.kind === 'pump').el.key; const n0 = L.part(compByTag(p, '1M1', 'e_motor3'));
    const pumpLive = () => { const Lv = sim.live.get(pumpKey); return (Lv.n || Lv.disp).get(); };
    go(sim, 0.1); const pumpOff = pumpLive() === 0 && !n0?.on;
    L.operate(compByTag(p, '1S3'), true); go(sim, 1.0); const pumpOn = pumpLive() > 0;
    L.operate(compByTag(p, '1S1'), true); go(sim, 1.05);
    const inSeen = rt.sim['plc:' + compByTag(p, 'I0.0')] === true; const outSet = !!rt.out['plc:' + compByTag(p, 'Q0.0')];
    const solCoil = L.part(compByTag(p, '1Y1', 'e_sol'));
    go(sim, 4.0); const act = sim.els.find((e: any) => e.kind === 'actuator'); const ext = act.state.x >= act.state.L - 0.002;
    const valve = sim.els.find((e: any) => e.kind === 'valve');
    check(`s_basic_cyl ${eng}: pump starts only with its contactor; PLC reads 1S1 at I0.0, Q0.0 energises coil 1Y1 and the cylinder extends`, pumpOff && pumpOn && inSeen && outSet && solCoil?.on && ext && valve.sol.a, { pumpOff, pumpOn, inSeen, outSet, coil: solCoil, x: act.state.x, L: act.state.L, sol: valve.sol });
    // 0.8 fix: the sample now draws a seal-in (1K1) and a Pump stop button 1S4: releasing 1S3 keeps the pump running, 1S4 stops it after its 0.5 s run-down
    L.operate(compByTag(p, '1S3'), false); go(sim, 4.6); const latched = pumpLive() > 0;
    L.operate(compByTag(p, '1S4'), true); go(sim, 4.75); const coasting = pumpLive() > 0; L.operate(compByTag(p, '1S4'), false); go(sim, 5.6);
    check(`s_basic_cyl ${eng}: Pump start latches (seal-in); Pump stop 1S4 stops the pump after its 0.5 s run-down`, latched && coasting && pumpLive() === 0, { latched, coasting, n: pumpLive() });
    rt.stop(); ad.detach(); L.detach();
  }

  // ---- s_press: inputs ----
  {
    const p: any = sampleProject('s_press'); const sheet = E.fluidSheets(p)[0].id; const sim: any = mk('core', p, sheet); const L = new ElecLink(p, sim, core).attach(); go(sim, 0.1);
    const up = L.plcIn(compByTag(p, 'I0.2')), down = L.plcIn(compByTag(p, 'I0.1')), st0 = L.plcIn(compByTag(p, 'I0.0'));
    L.operate(compByTag(p, '1S1'), true); go(sim, 0.2); const st1 = L.plcIn(compByTag(p, 'I0.0'));
    check('s_press: retracted limit switch 1B2 reads at I0.2, extended 1B1 off, start button reaches I0.0', up && !down && !st0 && st1, { up, down, st0, st1 });
    L.detach();
  }


  // ---- VFD and servo drawn by hand on the electric sheet of s_basic_cyl (no sample has them) ----
  for (const eng of ['core']) {
    const p: any = sampleProject('s_basic_cyl'); const es: any = E.elecSheets(p)[0]; const sh = p.circuits[es.id];
    sh.components.filter((c: any) => c.ref === 'std:e_motor3').forEach((c: any) => c.tag = '9M9'); // the VFD turns the pump instead of the contactor motor
    let n = 0; const mkc = (ref: string, tag: string, values: any = {}) => { const c: any = { id: 'tc' + (++n), ref, tag, x: 400 + n * 30, y: 100, rot: 0, mirror: false, values: { ...defaults(geomOf(ref)), ...values } }; sh.components.push(c); return c; };
    const key = (c: any, name: string) => geomOf(c.ref).ports.find((q: any) => q.name === name)!.key;
    const w = (a: any, pa: string, b: any, pb: string) => sh.pipes.push({ id: 'tw' + (++n), kind: 'wire', a: { c: a.id, p: key(a, pa) }, b: { c: b.id, p: key(b, pb) }, pts: [[0, 0], [1, 1]] });
    const lab = (nm: string) => mkc('std:e_label', nm); const one = (c: any) => geomOf(c.ref).ports[0].name;
    const L1 = lab('L1'), N = lab('N'), P24 = lab('+24V'), M0 = lab('0V'), P24b = lab('+24V'), P24c = lab('+24V'), M0b = lab('0V'), M0c = lab('0V'), P24d = lab('+24V'), P24e = lab('+24V'), M0d = lab('0V'), M0e = lab('0V');
    const U1 = mkc('std:e_vfd', '2U1', { drive: '1M1', tup: 2, tdown: 1, p: 7.5 }) /* 0.8: big enough for the pump at 160 bar (a small drive stalls) */, S1 = mkc('std:e_selector', '2S1'), H1 = mkc('std:e_lamp', '2H1'), H2 = mkc('std:e_lamp', '2H2');
    w(L1, one(L1), U1, 'L'); w(N, one(N), U1, 'N'); w(P24, one(P24), S1, geomOf(S1.ref).ports[0].name); w(S1, geomOf(S1.ref).ports[1].name, U1, 'DI1'); w(U1, 'DCOM', M0, one(M0));
    w(P24b, one(P24b), U1, 'RA'); w(U1, 'RC', H1, 'X1'); w(H1, 'X2', M0b, one(M0b)); w(P24c, one(P24c), U1, 'AA'); w(U1, 'AC', H2, 'X1'); w(H2, 'X2', M0c, one(M0c));
    const A1 = mkc('std:e_servo', '3U1', { pos1: 0.1, vmax: 0.2, amax: 1 }), S2 = mkc('std:e_selector', '3S1'), H3 = mkc('std:e_lamp', '3H1'), L1b = lab('L1'), Nb = lab('N');
    w(L1b, one(L1b), A1, 'L'); w(Nb, one(Nb), A1, 'N'); w(P24d, one(P24d), A1, 'EN'); w(P24e, one(P24e), S2, geomOf(S2.ref).ports[0].name); w(S2, geomOf(S2.ref).ports[1].name, A1, 'IN1'); w(A1, 'COM', M0d, one(M0d)); w(A1, 'PA', H3, 'X1'); w(H3, 'X2', M0e, one(M0e));
    // PA is a contact: feed its other side from +24V through RA? no: PA–PC closes in position, so wire PC to +24V
    const P24f = lab('+24V'); w(P24f, one(P24f), A1, 'PC');
    const b = buildNet(p); const kinds: Record<string, number> = {}; b.net.parts.forEach((x: any) => kinds[x.k] = (kinds[x.k] || 0) + 1);
    if (!kinds.vfd || !kinds.servo) { check(`VFD + servo sheet ${eng}: netlist has both drives`, false, { kinds, issues: b.issues }); continue; }
    const sim: any = mk(eng, p, E.fluidSheets(p)[0].id);
    const pumpKey = sim.els.find((e: any) => e.kind === 'pump').el.key; const Lp = sim.live.get(pumpKey); const pk = Lp?.n ? 'n' : 'disp'; const full = Lp[pk].get(); const Lk = new ElecLink(p, sim, core).attach();
    go(sim, 0.1); const ready = Lk.part(U1.id).ready && Lk.part(H1.id).on && !Lk.part(H2.id).on && Math.abs(Lp[pk].get()) < 1e-12;
    Lk.operate(S1.id); go(sim, 1.1); const half = Math.abs(Lk.part(U1.id).speed - 0.5) < 0.011 && Math.abs(Lp[pk].get() / full - Lk.part(U1.id).speed) < 0.02; // the pump follows a step behind (prime-mover layer)
    go(sim, 2.5); const atS = [Lk.part(U1.id).atSpeed, Lk.part(H2.id).on, Lp[pk].get(), full]; const atSpeed = atS[0] && atS[1] && Math.abs((atS[2] as number) - full) < 1e-6 * full;
    Lk.operate(S1.id); go(sim, 4.0); const stopped = Math.abs(Lk.part(U1.id).speed) < 1e-12 && Lp[pk].get() === 0;
    const atT = Lk.events.filter(x => x.part === U1.id && x.text === 'at speed').map(x => +x.t.toFixed(3));
    check(`VFD ${eng}: ready lamp, ramps the pump to half speed at 1 s and full at 2 s, at-speed lamp, ramps down to stop`, ready && half && atSpeed && stopped, { ready, half, atSpeed, atS, stopped, atT, ev: Lk.events.filter(x => x.part === U1.id).map(x => [x.t.toFixed(3), x.text]), u1: Lk.part(U1.id) });
    go(sim, 4.1); const s0 = Lk.part(A1.id); const home = Math.abs(s0.x) < 1e-6 && Lk.part(H3.id).on;
    Lk.operate(S2.id); go(sim, 4.3); const moving = !Lk.part(H3.id).on && Lk.part(A1.id).x > 0.001; go(sim, 6.0); const there = Math.abs(Lk.part(A1.id).x - 0.1) < 0.0005 && Lk.part(H3.id).on;
    check(`servo ${eng}: in position at home, moves to position 1 (100 mm) when IN1 is on, in-position lamp on again`, home && moving && there, { home, moving, there, st: Lk.part(A1.id) });
    Lk.detach(); const after = Lp[pk].get(); check(`VFD ${eng}: stopping the simulation restores the pump`, after === full, { after, full });
  }


  // ---- the app's own Simulate path: Settings › Electric simulation on, Simulate on the fluid sheet ----
  {
    const g: any = globalThis; if (!g.requestAnimationFrame) { g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {}; }
    const p: any = sampleProject('s_dol'); S.project.value = p; const old = S.settings.value;
    S.settings.value = { ...old, elecSolver: false } as any; const fl = E.fluidSheets(p)[0]?.id || E.elecSheets(p)[0].id;
    let offOk = true; try { SimMod.simStart(fl); offOk = !SimMod.ELECSIM.running(); SimMod.simStop(); } catch (e: any) { offOk = false; }
    S.settings.value = { ...old, elecSolver: true } as any; let started = false, running = false, active = false, stopped = false, issues: any = null, err = '';
    try { started = !!SimMod.simStart(fl); running = SimMod.ELECSIM.running(); active = !!ELEC?.active; issues = SimMod.simView.value?.issues?.filter((i: any) => /^Electric/.test(i.text)).map((i: any) => i.text);
      SimMod.simStop(); stopped = !SimMod.ELECSIM.running() && !ELEC?.active; } catch (e: any) { err = e?.message || String(e); }
    S.settings.value = old;
    check('Simulate with Electric simulation off: the electric solver stays off (old behaviour)', offOk);
    check('Simulate with Electric simulation on: the electric sheets start with the fluid sheet and stop with it', started && running && active && stopped, { started, running, active, stopped, issues, err });
  }

  // ---- s_sequence with real coils and limit switches ----
  for (const eng of ['core']) {
    const p: any = sampleProject('s_sequence'); const sheet = E.fluidSheets(p)[0].id; const sim: any = mk(eng, p, sheet); const L = new ElecLink(p, sim, core).attach();
    const T = signals(p); const pr: any = { ...p.programs?.[0], id: 'seq', language: 'ST', scanMs: 10 }; if (!pr.code) pr.code = (Object.values(p.programs || {})[0] as any)?.code;
    const c = compile(pr, T); if (!c.ok) { check(`s_sequence ${eng}: program compiles`, false, c.issues); L.detach(); continue; }
    const ad: any = simAdapter(p, pr, c, sim, T); const rt: any = new Plc(pr, c, T, ad); rt.sim = {}; rt.start();
    const hook: any = (s: any) => { let k = 0; while (ad.tBase + rt.t <= s.t + 1e-9 && k < 20) { rt.scan(); k++; } }; hook.nextAt = () => ad.tBase + rt.t; sim.hooks.push(hook);
    const start = compByTag(p, '1S1'); go(sim, 0.05); L.operate(start, true); go(sim, 0.3); L.operate(start, false); go(sim, 12);
    const coils = ['1Y1', '2Y1', '1Y2', '2Y2'].map(tg => compByTag(p, tg, 'e_sol'));
    const order = L.events.filter(x => x.text === 'pulled in').map(x => [+x.t.toFixed(3), L.b.compOf.get(x.part)?.tag]);
    const seq = order.map(x => x[1]).join(' ');
    const acts = sim.els.filter((e: any) => e.kind === 'actuator').map((a: any) => +a.state.x.toFixed(4));
    check(`s_sequence ${eng}: coils pull in 1Y1 2Y1 1Y2 2Y2 and both cylinders end retracted`, seq.startsWith('1Y1 2Y1 1Y2 2Y2') && acts.every((x: number) => x < 0.003) && coils.every(cc => !L.part(cc).on), { order, acts });
    rt.stop(); ad.detach(); L.detach();
  }
  // ---- a part the netlist leaves out is reported, never silently ----
  return { pass: R.filter(r => r.ok).length, fail: R.filter(r => !r.ok).length, results: R };
}
