// ST breakpoints through the app's PLC runtime (no browser): the editor's marks ('st:<line>') stop the ST VM mid-scan,
// the runtime pauses ('break', bpAt = 'st:<line>'), and resuming finishes the same scan. Checked on hydra-core with the
// s_basic_cyl timer program from the M3 test: the PLC event log and the cylinder must end the same as without breakpoints.
import * as S from '@app/store';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { signals } from '@app/plc/signals';
import { compile } from '@app/plc/compile';
import { Plc } from '@app/plc/runtime';
import { simAdapter } from '@app/plc/link';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');

function runLinked(p: any, pr: any, sheet: string, engine: 'core', bps: string[], tEnd: number, so: any) {
  const T = signals(p); const c = compile(pr, T); if (!c.ok) throw new Error(c.issues.filter(i => i.level === 'err').map(i => i.text).join('; '));
  const sim: any = new CoreSim(p, sheet, { beta: 1.4e9, rho: 870, pilotAuto: true }, so); void engine;
  const ad: any = simAdapter(p, pr, c, sim, T); const rt: any = new Plc(pr, c, T, ad); rt.sim = {}; rt.bps = new Set(bps); rt.start();
  const s1 = T.sigs.find(s => s.tag === '1S1')!;
  const stops: any[] = [];
  const hook: any = (s: any) => { let k = 0; while (ad.tBase + rt.t <= s.t + 1e-9 && k < 20) {
    rt.sim[s1.id] = rt.t >= 0.1 - 1e-9;
    let res = rt.scan(); k++;
    while (res === 'break') { stops.push({ at: rt.bpAt, t: rt.t, simT: s.t, state: rt.state, outBefore: { ...rt.out } }); rt.resume(); res = rt.scan(); }
  } };
  hook.nextAt = () => ad.tBase + rt.t; sim.hooks.push(hook);
  const act = sim.els.find((e: any) => e.kind === 'actuator');
  while (sim.t < tEnd - 1e-9) sim.run(0.02, 1e9);
  return { events: rt.events.map((e: any) => `${e.t.toFixed(4)} ${e.id}=${e.v}`), x: act.state.x, scans: rt.scanNo, stops, state: rt.state, fault: rt.fault };
}

export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 500) });
  const so = S.settings.value.solver as any;
  const p: any = sampleProject('s_basic_cyl'); const sheet = (Object.values(p.circuits) as any[]).find(s => s.type === 'hydraulic').id;
  // lines: 1 PROGRAM, 2 VAR, 3 timer, 4 output, 5 END_PROGRAM
  const pr: any = { id: 'st1', name: 'Timer', language: 'ST', scanMs: 10, code: 'PROGRAM Main\nVAR t1 : TON; END_VAR\nt1(IN := _1S1, PT := T#300ms);\n_1Y1 := t1.Q;\nEND_PROGRAM' };
  for (const eng of ['core'] as const) {
    let ref: any, brk: any;
    try { ref = runLinked(p, pr, sheet, eng, [], 1.0, so); brk = runLinked(p, pr, sheet, eng, ['st:4', 'blk_not_st'], 1.0, so); }
    catch (e: any) { check(`${eng}: runs`, false, e.message); continue; }
    check(`${eng}: no stops without breakpoints`, ref.stops.length === 0);
    check(`${eng}: a breakpoint on line 4 stops every scan`, brk.stops.length === brk.scans && brk.scans > 90, { stops: brk.stops.length, scans: brk.scans });
    check(`${eng}: each stop reports line 4 and pauses the runtime`, brk.stops.every((s: any) => s.at === 'st:4' && s.state === 'paused'), brk.stops[0]);
    // the stop is mid-scan: in the scan where the output turns on (0.40 s), the stop sees it still off
    const y1 = signals(p).sigs.find(s => s.tag === '1Y1')!.id; const on = brk.events.find((e: string) => e.includes(y1 + '=true'));
    const tOn = on ? parseFloat(on) : NaN; const st = brk.stops.find((s: any) => Math.abs(s.t - tOn) < 1e-9);
    check(`${eng}: at the stop in the scan where 1Y1 turns on, 1Y1 is still off`, !!st && !st.outBefore[y1], { tOn, stop: st && { t: st.t, y1: st.outBefore[y1] } });
    check(`${eng}: same PLC event log as without breakpoints`, JSON.stringify(brk.events) === JSON.stringify(ref.events), { ref: ref.events, brk: brk.events });
    check(`${eng}: cylinder ends at the same position`, Math.abs(brk.x - ref.x) < 1e-9, { ref: ref.x, brk: brk.x });
    check(`${eng}: no fault`, !brk.fault && brk.state === 'running', { state: brk.state, fault: brk.fault });
  }
  const failed = R.filter(r => !r.ok).length;
  return { summary: { checks: R.length, failed }, rows: R, failed };
}
