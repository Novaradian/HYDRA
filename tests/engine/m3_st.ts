// M3 check (no browser): Structured Text programs run in the app's PLC runtime on hydra-core's ST VM, linked to the
// circuit on hydra-core (the only engine). Checked against the hand expectations and the values recorded before the classic
// solver was removed (golden/expected/m3_st.json; the classic solver gave the same event log). Checked:
//  1. the compiler reports errors with line numbers; circuit names are known without declaring them
//  2. an on-delay timer program drives a real solenoid: on CoreSim the output turns on exactly at the scan time
//     (input + 300 ms), the cylinder extends, and the PLC event log and scan count are as recorded
//  3. the s_sequence sample's ST program (text only in v0.8.0) runs its A+ B+ A- B- cycle at the recorded times
import * as S from '@app/store';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { signals } from '@app/plc/signals';
import { compile } from '@app/plc/compile';
import { stIo } from '@app/plc/st';
import { Plc } from '@app/plc/runtime';
import { simAdapter } from '@app/plc/link';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
type R = { name: string; ok: boolean; info: string };

function runLinked(p: any, pr: any, sheet: string, engine: 'core', script: (t: number, rt: any, T: any) => void, tEnd: number, so: any) {
  const T = signals(p); const c = compile(pr, T); if (!c.ok) throw new Error(c.issues.filter(i => i.level === 'err').map(i => i.text).join('; '));
  const sim: any = new CoreSim(p, sheet, { beta: 1.4e9, rho: 870, pilotAuto: true }, so); void engine;
  const ad: any = simAdapter(p, pr, c, sim, T); const rt: any = new Plc(pr, c, T, ad); rt.sim = {}; rt.start();
  const hook: any = (s: any) => { let k = 0; while (ad.tBase + rt.t <= s.t + 1e-9 && k < 20) { script(rt.t, rt, T); rt.scan(); k++; } };
  hook.nextAt = () => ad.tBase + rt.t; sim.hooks.push(hook);
  const trace: { t: number; x: number[] }[] = []; const acts = sim.els.filter((e: any) => e.kind === 'actuator');
  while (sim.t < tEnd - 1e-9) { sim.run(0.02, 1e9); trace.push({ t: sim.t, x: acts.map((a: any) => a.state.x) }); }
  return { rt, sim, trace, T, c };
}

export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const R: R[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 500) });
  const so = S.settings.value.solver as any; const EXP = JSON.parse(fs.readFileSync(appDir + '/../golden/expected/m3_st.json', 'utf8'));

  // ---- 1. compiler messages ----
  const p1: any = sampleProject('s_basic_cyl'); const T1 = signals(p1);
  const names = stIo(T1).map(x => x.name);
  check('circuit names for s_basic_cyl', names.includes('_1S1') && names.includes('_1Y1'), names);
  const bad = compile({ id: 'x', name: 'x', language: 'ST', code: 'PROGRAM P\nVAR END_VAR\n_1Y1 := Nope;\nEND_PROGRAM' } as any, T1);
  check('unknown name → error with its line', !bad.ok && bad.issues.some(i => i.level === 'err' && /line 3/.test(i.text) && /NOPE/.test(i.text)), bad.issues);
  const syn = compile({ id: 'x', name: 'x', language: 'ST', code: 'PROGRAM P\nVAR a : BOOL; END_VAR\na := TRUE\nEND_PROGRAM' } as any, T1);
  check('missing ; → error with a line number', !syn.ok && syn.issues.some(i => i.level === 'err' && /line \d/.test(i.text)), syn.issues);
  const shadow = compile({ id: 'x', name: 'x', language: 'ST', code: 'PROGRAM P\nVAR _1Y1 : BOOL; END_VAR\n_1Y1 := TRUE;\nEND_PROGRAM' } as any, T1);
  check('a local that hides a circuit name is warned about', shadow.ok && shadow.issues.some(i => i.level === 'warn' && /_1Y1/.test(i.text)), shadow.issues);

  // ---- 2. timer drives a solenoid ----
  const sheet1 = (Object.values(p1.circuits) as any[]).find(s => s.type === 'hydraulic').id;
  const pr1: any = { id: 'st1', name: 'Timer', language: 'ST', scanMs: 10, code: 'PROGRAM Main\nVAR t1 : TON; END_VAR\nt1(IN := _1S1, PT := T#300ms);\n_1Y1 := t1.Q;\nEND_PROGRAM' };
  const s1 = T1.sigs.find(s => s.tag === '1S1')!; const y1 = T1.sigs.find(s => s.tag === '1Y1')!;
  const script1 = (t: number, rt: any) => { rt.sim[s1.id] = t >= 0.1 - 1e-9; };
  const res: any = {};
  for (const eng of ['core'] as const) {
    try { res[eng] = runLinked(p1, pr1, sheet1, eng, script1, 2.0, so); }
    catch (e: any) { check(`timer program runs on ${eng}`, false, e.message); }
  }
  for (const eng of ['core'] as const) {
    const r = res[eng]; if (!r) continue;
    const ev = r.rt.events.filter((e: any) => e.id === y1.id);
    check(`${eng}: 1Y1 turns on once, at 0.40 s (input 0.10 s + 300 ms)`, ev.length === 1 && ev[0].v === true && Math.abs(ev[0].t - 0.4) < 1e-9, ev);
    const x = r.trace.map((q: any) => q.x[0]); const before = r.trace.filter((q: any) => q.t <= 0.4 + 1e-9).every((q: any) => Math.abs(q.x[0]) < 1e-4);
    check(`${eng}: cylinder still at rest until 0.40 s, then it moves`, before && Math.max(...x.map(Math.abs)) > 0.01, { maxX: Math.max(...x) });
    check(`${eng}: no PLC fault`, !r.rt.fault && r.rt.state === 'running', r.rt.fault);
  }
  if (res.core) {
    const a = res.core.rt.events.map((e: any) => `${e.t.toFixed(3)} ${res.core.T.byId.get(e.id)?.tag} ${e.v}`).join('|');
    check('PLC event log as recorded (the classic solver gave the same)', a === EXP.timer.events.core && a === EXP.timer.events.classic, { now: a, recorded: EXP.timer.events.core });
    const sc = res.core.rt.scanNo; check('number of scans as recorded (2 s at 10 ms)', sc === EXP.timer.scans.core && Math.abs(sc - 200) <= 1, { now: sc, recorded: EXP.timer.scans.core });
  }

  // ---- 3. the s_sequence sample's own ST program ----
  const p3: any = sampleProject('s_sequence'); const T3 = signals(p3);
  const prId = Object.keys(p3.programs).find(k => p3.programs[k].language === 'ST')!; const pr3: any = p3.programs[prId];
  const c3 = compile(pr3, T3);
  check('s_sequence: its ST program compiles', c3.ok, c3.issues.filter(i => i.level !== 'ok'));
  if (c3.ok) {
    const sheet3 = (Object.values(p3.circuits) as any[]).find(s => s.type === 'hydraulic').id; const st = T3.sigs.find(s => s.tag === '1S1')!;
    for (const eng of ['core'] as const) {
      try {
        const r = runLinked(p3, pr3, sheet3, eng, (t, rt) => { rt.sim[st.id] = t >= 0.05 && t < 0.3; }, 12, so);
        const seq: string[] = []; r.rt.events.forEach((e: any) => seq.push(`${r.T.byId.get(e.id)?.tag}${e.v ? '+' : '-'}@${e.t.toFixed(2)}`));
        const order = r.rt.events.filter((e: any) => e.v).map((e: any) => r.T.byId.get(e.id)?.tag).join(' ');
        const xs = r.trace.map((q: any) => q.x); const ext = [0, 1].map(i => Math.max(...xs.map((x: any) => x[i] ?? 0)));
        const end = xs[xs.length - 1];
        check(`s_sequence on ${eng}: outputs come on in the order 1Y1 2Y1 1Y2 2Y2 and both cylinders go out and back`, order === '1Y1 2Y1 1Y2 2Y2' && ext.every((v: number) => v > 0.05) && end.every((v: number) => Math.abs(v) < 0.01), { seq: seq.join(' '), ext, end });
        res['seq_' + eng] = seq.join(' ');
        check(`s_sequence on ${eng}: output times as recorded`, seq.join(' ') === EXP.sequence.core, { now: seq.join(' '), recorded: EXP.sequence.core, classic: EXP.sequence.classic });
      } catch (e: any) { check(`s_sequence runs on ${eng}`, false, e.message); }
    }
  }
  const failed = R.filter(r => !r.ok).length;
  return { summary: { checks: R.length, passed: R.length - failed, failed }, failed, results: R, seq: { core: res.seq_core } };
}
