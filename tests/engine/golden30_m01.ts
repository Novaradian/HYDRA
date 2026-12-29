// Golden #30 (spec): the press machine m01 with its PLC program. Runs the machine exactly as the app does (Logic Coder
// Run: the PLC in lock-step with the machine sheet's simulation) on hydra-core with the operator script:
//   SETUP, press START → homing until the program says homed; AUTO, press START → one full cycle (the Parts counter
//   counts up). The PLC program is the machine's own Blockly program on the TypeScript PLC runtime
//   (spec: Blockly stays on that runtime until Blockly → ST parity is shown).
// Compared with the run recorded before the classic solver was removed (golden/expected/golden30_m01.json): every PLC
// output change and every AUTO / HOMING step change, in order, each within one scan (the program's scan time), and the
// cycle time (START press to the counter step), which must also stay the one accepted in golden/accepted.json (row 30).
import * as S from '@app/store';
import * as SimMod from '@app/designer/sim';
import * as PS from '@app/plc/state';
import { useCore } from '@app/engine/coresim';
import { buildMachine } from '@app/machines';
import { signals } from '@app/plc/signals';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;
type Rec = { t: number; what: string };
export async function run(_api: any, ctx: { appDir: string }) {
  const { appDir } = ctx;
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => { };
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const base = S.settings.value;
  const runOn = (engine: 'hydra-core') => {
    S.settings.value = { ...base, elecSolver: false, solver: { ...base.solver, ...(env.CORE_TOL ? { tol: +env.CORE_TOL } : {}) } } as any;
    const p: any = buildMachine('m01_press'); S.project.value = p;
    const progId = PS.activeProgId(p)!; const T = signals(p);
    const sigByTag = (tag: string) => [...T.byId.values()].find((s: any) => s.tag === tag) as any;
    const startId = sigByTag('0S2')?.id; if (!startId) throw new Error('no 0S2 Cycle start input');
    const c = PS.run(progId); if (!c?.ok) throw new Error('program does not compile: ' + JSON.stringify(c?.issues?.filter((i: any) => i.level === 'err').slice(0, 3)));
    const r: any = PS.RT.value; const rt = r.rt; const sim: any = SimMod.SIM; if (!r.link || !sim) throw new Error('PLC did not link to the machine simulation');
    if (sim.engine !== engine) throw new Error(`asked for ${engine}, got ${sim.engine}`);
    // record step changes after every scan (outputs are recorded by the runtime itself in rt.events)
    const steps: Rec[] = []; const last: Record<string, string> = {}; const scan0 = rt.scan.bind(rt);
    rt.scan = () => { const res = scan0(); for (const nm of ['HOMING', 'AUTO']) { const cur = rt.seqs[nm]?.cur ?? ''; if (cur !== (last[nm] ?? '')) { steps.push({ t: rt.t, what: `${nm}:${cur}` }); last[nm] = cur; } } return res; };
    const press = (on: boolean) => PS.setInput(progId, startId, on);
    const ains = [...T.byId.values()].filter((x: any) => x.dir === 'ain'); const trace: any[] = [];
    const until = (cond: () => boolean, tMax: number) => { const t0 = sim.t; while (!cond() && sim.t - t0 < tMax) { sim.run(0.02, 1e9); if (env.DUMP) trace.push([+rt.t.toFixed(3), ...ains.map((x: any) => +(+rt.inp[x.id] || 0).toFixed(2))]); if (sim.coreError) throw new Error('hydra-core: ' + sim.coreError); if (rt.state === 'fault') throw new Error('PLC fault: ' + JSON.stringify(rt.fault)); } return cond(); };
    const wall0 = Date.now();
    until(() => false, 0.5); // let the pump start and the system settle
    rt.v.v_mode = 2; press(true); until(() => false, 0.2); press(false);
    const homed = until(() => !!rt.v.v_homed, 60);
    rt.v.v_mode = 0; until(() => false, 0.2);
    const cv0 = rt.counters['Parts']?.CV ?? 0; const tStart = rt.t; press(true); until(() => false, 0.2); press(false);
    const probe: any[] = [];
    if (env.PROBE) { until(() => rt.seqs['AUTO']?.cur === 'S8', 60); for (let k = 0; k < 4; k++) { until(() => false, 0.1);
      probe.push({ t: +rt.t.toFixed(2), els: sim.els.filter((e: any) => /1V[1-5]|1A1|1Z2/.test(String(e.tag || ''))).map((e: any) => { let rd: any = null; try { rd = e.read?.(sim); } catch { } return { tag: e.tag || e.el?.comp?.tag, kind: e.kind, key: e.key, state: e.state, q: sim.qOf(e.key), read: rd?.text }; }) }); } }
    const cycled = until(() => (rt.counters['Parts']?.CV ?? 0) > cv0, 120);
    const tCycle = rt.t - tStart;
    const outs: Rec[] = rt.events.map((e: any) => ({ t: e.t, what: `${T.byId.get(e.id)?.tag || e.id}=${e.v ? 1 : 0}` }));
    const res = { engine, probe, traceCols: ains.map((x: any) => x.tag + ' ' + (x.desc || '')), trace, homed, cycled, tStart, tCycle, dt: rt.dt, outs, steps, wallMs: Date.now() - wall0, simT: sim.t, warns: (sim.coreWarns || []).slice(0, 5) };
    PS.stop(); SimMod.simStop(); return res;
  };
  const EXP = JSON.parse(fs.readFileSync(appDir + '/../golden/expected/golden30_m01.json', 'utf8')); const A = EXP.core;
  const B = runOn('hydra-core'); S.settings.value = base;
  const dt = B.dt; const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 600) });
  check('hydra-core: homes and runs one AUTO cycle', B.homed && B.cycled, { homed: B.homed, cycled: B.cycled });
  // event logs: the same events in the same order as recorded, each within one scan
  const cmp = (name: string, a: Rec[], b: Rec[]) => {
    const n = Math.max(a.length, b.length); let firstBad = -1, worst = 0;
    for (let i = 0; i < n; i++) { const x = a[i], y = b[i]; if (!x || !y || x.what !== y.what) { if (firstBad < 0) firstBad = i; break; } worst = Math.max(worst, Math.abs(x.t - y.t)); if (Math.abs(x.t - y.t) > dt + 1e-9 && firstBad < 0) firstBad = i; }
    const at = firstBad >= 0 ? { index: firstBad, recorded: a[firstBad], now: b[firstBad] } : null;
    check(`${name}: as recorded, same order and each within one scan (${(dt * 1000).toFixed(0)} ms)`, firstBad < 0, at ? { firstDifference: at, counts: [a.length, b.length] } : { events: a.length, largestShift_ms: +(worst * 1000).toFixed(1) });
    return { firstBad, worst };
  };
  const o = cmp('PLC output log', A.outs, B.outs); const s = cmp('step log (HOMING, AUTO)', A.steps, B.steps);
  check(`cycle time as recorded within one scan (${(dt * 1000).toFixed(0)} ms)`, B.cycled && Math.abs(A.tCycle - B.tCycle) <= dt + 1e-9, { recorded_s: +A.tCycle.toFixed(3), now_s: +B.tCycle.toFixed(3) });
  if (env.DUMP) fs.writeFileSync(env.DUMP, JSON.stringify({ B }, null, 1));
  // your decision (golden/accepted.json, row 30) accepted hydra-core's cycle time when the classic solver still ran next to it;
  // the run must still give that cycle time (within one scan)
  let accepted = false;
  { let rows: any[] = []; const f = env.ACCEPTED || (ctx?.appDir ? ctx.appDir + '/../golden/accepted.json' : 'golden/accepted.json');
    try { rows = JSON.parse(fs.readFileSync(f, 'utf8')).rows || []; } catch { }
    const dec = rows.find((x: any) => String(x.id) === '30');
    accepted = dec?.decision === 'accept' && Math.abs(+dec.coreCycle_s - B.tCycle) <= dt + 1e-9;
    check('cycle time is still the one accepted in golden/accepted.json (row 30)', accepted, { accepted_s: dec?.coreCycle_s, now_s: +B.tCycle.toFixed(3) }); }
  const failed = R.filter(r => !r.ok).length;
  return { summary: { checks: R.length, failed, accepted, cycle_s: { recorded: +A.tCycle.toFixed(3), hydraCore: +B.tCycle.toFixed(3), classicRecorded: EXP.classic.tCycle }, outputEvents: [A.outs.length, B.outs.length], stepEvents: [A.steps.length, B.steps.length], wallMs: B.wallMs, largestShift_ms: { outputs: +(o.worst * 1000).toFixed(1), steps: +(s.worst * 1000).toFixed(1) }, fails: R.filter(r => !r.ok).map(r => r.name + ' — ' + r.info) }, rows: R, failed, logs: { hydraCore: { steps: B.steps, outs: B.outs, tStart: B.tStart, tCycle: B.tCycle } } };
}
