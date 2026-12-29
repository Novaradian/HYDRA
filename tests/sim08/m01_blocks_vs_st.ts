// 0.8: the press machine m01 run twice on the same engine, once with its own Blocks program and once with the
// Structured Text copy made from it (Export > Structured Text copy). The operator script covers SETUP homing, two AUTO
// cycles (13 steps, the parallel unclamp / eject branch, the force PID), MANUAL jog, an E-stop with Reset, and an
// alarm with acknowledge. Compared every scan: output changes, analog outputs, every sequence step, alarms (code,
// active, acknowledged), the operator message, the mode, the PID values and the Parts counter. Must be identical.
import * as S from '@app/store';
import * as SimMod from '@app/designer/sim';
import * as PS from '@app/plc/state';
import { useCore } from '@app/engine/coresim';
import { buildMachine } from '@app/machines';
import { signals } from '@app/plc/signals';
import { blocksToST, stProgramFrom } from '@app/plc/toST';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;
export async function run(_api: any, ctx: { appDir: string }) {
  const { appDir } = ctx;
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => { };
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const base = S.settings.value;
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 900) });
  const runOn = (engine: 'hydra-core', lang: 'Blocks' | 'ST') => {
    S.settings.value = { ...base, elecSolver: false, solver: { ...base.solver, engine } } as any;
    const p: any = buildMachine('m01_press'); const T = signals(p); const progId = PS.activeProgId(p)!;
    let lines = 0;
    if (lang === 'ST') { const tr = blocksToST(p.programs[progId], T); if (!tr.ok) throw new Error('does not translate: ' + [...tr.missing, ...tr.problems].join(', '));
      p.programs[progId] = stProgramFrom(p.programs[progId], tr, progId, p.programs[progId].name + ' (ST)'); lines = tr.code.split('\n').length;
      if (env.DUMP) fs.writeFileSync(env.DUMP + '.st', tr.code); }
    S.project.value = p;
    const tag = (t: string) => ([...T.byId.values()].find((s: any) => s.tag === t) as any)?.id;
    const start = tag('0S2'), hot = tag('0B3');
    const c = PS.run(progId); if (!c?.ok) throw new Error('program does not compile: ' + JSON.stringify(c?.issues?.filter((i: any) => i.level === 'err').slice(0, 3)));
    const r: any = PS.RT.value; const rt = r.rt; const sim: any = SimMod.SIM; if (!r.link || !sim) throw new Error('PLC did not link to the machine simulation');
    const log: string[] = []; const prev: Record<string, string> = {};
    const rec = (k: string, v: string) => { if (prev[k] !== v) { log.push(`${rt.t.toFixed(3)} ${k}=${v}`); prev[k] = v; } };
    const num = (x: any) => typeof x === 'number' ? +x.toPrecision(9) : x;
    const scan0 = rt.scan.bind(rt);
    rt.scan = () => { const res = scan0();
      Object.keys(rt.seqs).sort().forEach(nm => rec('seq ' + nm, String(rt.seqs[nm]?.cur ?? '')));
      rec('state', rt.state); rec('mode', String(rt.mode)); rec('msg', String(rt.message ?? ''));
      rec('alarms', rt.alarms.map((a: any) => `${a.code}:${a.active ? 'A' : '-'}${a.acked ? 'k' : ''}`).join(','));
      rec('aout', JSON.stringify(Object.keys(rt.aout).sort().map(k => [T.byId.get(k)?.tag || k, num(+rt.aout[k])])));
      Object.keys(rt.pids || {}).sort().forEach(k => { const q = rt.pids[k]; rec('pid ' + k, [q.out, q.sp, q.pv, q.e].map(x => typeof x === 'number' ? +x.toPrecision(7) : x).join(' ')); /* PV and error to 7 digits: the VM sums in another order (last-bit differences); the output itself is compared to 9 digits in aout */ });
      rec('Parts', String(rt.counters['Parts']?.CV ?? ''));
      return res; };
    const until = (cond: () => boolean, tMax: number) => { const t0 = sim.t; while (!cond() && sim.t - t0 < tMax) { sim.run(0.02, 1e9); if (sim.coreError) throw new Error('hydra-core: ' + sim.coreError); } return cond(); };
    const press = () => { until(() => false, 0.3); PS.setInput(progId, start, true); until(() => false, 0.2); PS.setInput(progId, start, false); };
    const steps: Record<string, any> = {};
    until(() => false, 0.5);
    rt.v.v_mode = 2; press(); steps.homed = until(() => !!rt.v.v_homed, 60);
    rt.v.v_mode = 0; until(() => false, 0.2);
    const cv0 = rt.counters['Parts']?.CV ?? 0; press(); steps.cycle1 = until(() => (rt.counters['Parts']?.CV ?? 0) > cv0, 120);
    // MANUAL jog: ram down then up
    rt.v.v_mode = 1; until(() => false, 0.2); rt.v.v_j1p = true; until(() => false, 0.4); rt.v.v_j1p = false; rt.v.v_j1m = true; until(() => false, 0.6); rt.v.v_j1m = false;
    // E-stop in the middle of a cycle, release, Reset
    rt.v.v_mode = 2; press(); until(() => !!rt.v.v_homed, 60); rt.v.v_mode = 0; until(() => false, 0.2); press(); until(() => rt.seqs['AUTO']?.cur === 'S5', 60);
    PS.estop(true); until(() => false, 0.5); PS.estop(false); until(() => false, 0.3); PS.reset(); until(() => false, 1.0); steps.afterEstop = rt.state;
    // oil hot: fault alarm F-101 and the horn, then cool again and acknowledge
    if (hot) { rt.force[hot] = true; until(() => false, 1.5); delete rt.force[hot]; until(() => false, 0.5); rt.ack?.(); PS.reset(); until(() => false, 0.5); steps.hotAlarm = log.some(x => /F-101:A/.test(x)); }
    // home and run a second cycle
    rt.v.v_mode = 2; press(); steps.homed2 = until(() => !!rt.v.v_homed, 60); rt.v.v_mode = 0; until(() => false, 0.2);
    const cv1 = rt.counters['Parts']?.CV ?? 0; press(); steps.cycle2 = until(() => (rt.counters['Parts']?.CV ?? 0) > cv1, 120);
    const outs = rt.events.map((e: any) => `${e.t.toFixed(3)} ${T.byId.get(e.id)?.tag || e.id}=${e.v ? 1 : 0}`);
    const v = Object.fromEntries(Object.keys(rt.v).sort().map(k => [k, num(rt.v[k])]));
    const res = { engine, lang, steps, outs, log, v, t: +rt.t.toFixed(3), lines, fault: rt.fault?.text || '' };
    PS.stop(); SimMod.simStop(); return res;
  };
  const firstDiff = (x: string[], y: string[]) => { for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return { i, blocks: x[i], st: y[i], before: x.slice(Math.max(0, i - 3), i) }; return null; };
  const out: any = {};
  for (const eng of ['hydra-core'] as const) {
    let A: any, B: any;
    try { A = runOn(eng, 'Blocks'); } catch (e: any) { check(`${eng}: Blocks program runs`, false, e.message); continue; }
    try { B = runOn(eng, 'ST'); } catch (e: any) { check(`${eng}: Structured Text copy runs`, false, e.message); continue; }
    check(`${eng}: Blocks run homes, cycles twice, survives E-stop + Reset`, A.steps.homed && A.steps.cycle1 && A.steps.homed2 && A.steps.cycle2 && A.steps.afterEstop === 'running', A.steps);
    check(`${eng}: Structured Text run does the same`, B.steps.homed && B.steps.cycle1 && B.steps.homed2 && B.steps.cycle2 && B.steps.afterEstop === 'running', B.steps);
    check(`${eng}: same output changes, same times`, JSON.stringify(A.outs) === JSON.stringify(B.outs), { n: [A.outs.length, B.outs.length], first: firstDiff(A.outs, B.outs) });
    check(`${eng}: same steps, alarms, messages, mode, analog outputs, PID and counter every scan`, JSON.stringify(A.log) === JSON.stringify(B.log), { n: [A.log.length, B.log.length], first: firstDiff(A.log, B.log) });
    const vd = Object.keys(A.v).filter(k => JSON.stringify(A.v[k]) !== JSON.stringify(B.v[k]));
    check(`${eng}: same variables at the end`, !vd.length, Object.fromEntries(vd.map(k => [k, [A.v[k], B.v[k]]])));
    check(`${eng}: no fault`, !A.fault && !B.fault, [A.fault, B.fault]);
    out[eng] = { outputEvents: A.outs.length, logLines: A.log.length, endT: A.t, stLines: B.lines, steps: A.steps };
    if (env.DUMP) fs.writeFileSync(env.DUMP + '-' + eng + '.json', JSON.stringify({ A, B }, null, 1));
  }
  S.settings.value = base;
  const failed = R.filter(r => !r.ok).length;
  return { summary: { checks: R.length, failed, ...out }, rows: R, failed };
}
