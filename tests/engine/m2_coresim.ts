// M2 check (no browser): the app's simulation (engine/coresim.ts, hydra-core loaded through the shipped glue
// assets/engine/core.js + the WebAssembly file) runs every fluid sample sheet. Checked per sheet:
//  1. it starts with the recorded part list, runs 6 s of a valve script and stops without an error
//  2. everything the screen reads works on it: every part's readout, measure() (line flows, alerts), pressures
//  3. the AI/MCP simSummary answers on hydra-core with the recorded actuator end states and times (golden/expected/m2_coresim.json;
//     the end states are also the classic solver's, recorded before it was removed), also for a saved setting engine = 'classic'
//  4. live sliders, valve clicks and shut-off taps reach hydra-core (a valve click moves the cylinder)
import * as S from '@app/store';
import { CoreSim, useCore, coreReady } from '@app/engine/coresim';
import { simSummary } from '@app/ai/simrun';
import { sampleProject } from '@app/project';
import { SAMPLES } from '@app/symbols';
import { valvePositions } from '@app/designer/geom';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => { R.push({ name, ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 400) }); };
  check('engine loads through the shipped glue', coreReady(), core.version);
  const so = S.settings.value.solver as any; const EXP = JSON.parse(fs.readFileSync(appDir + '/../golden/expected/m2_coresim.json', 'utf8'));
  for (const smp of SAMPLES.filter((x: any) => /^s_/.test(x.id))) {
    const p: any = sampleProject(smp.id);
    for (const sh of Object.values(p.circuits) as any[]) {
      if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') continue; const nm = `${smp.id}/${sh.name}`;
      let cs: CoreSim | null = null;
      try { cs = new CoreSim(p, sh.id, { beta: 1.4e9, rho: 870, pilotAuto: true }, so); }
      catch (e: any) { check(nm + ': the simulation builds', false, e.message); continue; }
      const exP = EXP.parts[nm]; check(nm + ': part list as recorded', !!exP && cs.els.length === exP.n && JSON.stringify(cs.els.map((e: any) => e.kind)) === JSON.stringify(exP.kinds), `${cs.els.length} / recorded ${exP?.n}`);
      const valves = cs.els.filter((e: any) => e.kind === 'valve') as any[]; const acts = cs.els.filter((e: any) => e.kind === 'actuator') as any[];
      let err = ''; const t0 = Date.now();
      try {
        cs.run(0.3, 1e9); if (valves[0]) valves[0].command(0, cs); for (let i = 0; i < 30; i++) { cs.run(0.1, 1e9); acts.forEach(a => { a._mx = Math.max(a._mx || 0, Math.abs(a.state.x)); }); } if (valves[0]) valves[0].command(valvePositions(valves[0].el.g.valve) - 1, cs); cs.run(2.7, 1e9);
      } catch (e: any) { err = e.message; }
      check(nm + ': 6 s run without error', !err && !cs.coreError && Math.abs(cs.t - 6) < 1e-6, err || cs.coreError || `t=${cs.t}`);
      let rerr = ''; try { cs.measure(); cs.els.forEach((e: any) => e.read?.(cs)); } catch (e: any) { rerr = e.message; }
      check(nm + ': readouts and line flows work on hydra-core', !rerr, rerr);
      check(nm + ': pressures are finite', Array.from(cs.p).every(Number.isFinite), Array.from(cs.p).slice(0, 6));
      if (acts.length && valves.length) {
        const moved = acts.some(a => a._mx > 1e-3);
        check(nm + ': a valve click moves an actuator on hydra-core', moved, acts.map(a => `${a.tag} max x=${(a._mx * 1000).toFixed(1)} mm, end x=${(a.state.x * 1000).toFixed(1)} mm`));
      }
      // live slider reaches the core: set the first pump's speed/displacement to zero and watch the delivery stop
      const pump: any = cs.els.find((e: any) => e.kind === 'pump'); const L = pump && cs.live.get(pump.key);
      if (L) { const k = L.n ? 'n' : L.disp ? 'disp' : Object.keys(L)[0]; let ok = true, info = k; try { L[k].set(0); cs.run(0.5, 1e9); const q = cs.coreState.els.find((x: any) => x.key === pump.key)?.state?.q; info = `${k}=0, pump delivery now ${q}`; ok = typeof q !== 'number' || Math.abs(q) < 1e-7; } catch (e: any) { ok = false; info = e.message; } check(nm + ': live slider on hydra-core (' + info + ')', ok && !cs.coreError, cs.coreError); }
      const shut: any = cs.els.find((e: any) => e.kind === 'shutoff'); if (shut) { const before = cs.coreState.els.find((x: any) => x.key === shut.key)?.state?.open; cs.toggle(shut.key); const after = cs.coreState.els.find((x: any) => x.key === shut.key)?.state?.open; check(nm + ': shut-off tap toggles in hydra-core', before !== after, `${before} → ${after}`); }
      R[R.length - 1].ms = Date.now() - t0; cs.destroy();
    }
  }
  // PLC path: hooks run after every v0.8.0 time step, a hook writing a solenoid (sol.on / sol.a) reaches hydra-core
  { const p: any = sampleProject('s_basic_cyl'); const sh: any = Object.values(p.circuits).find((c: any) => c.type === 'hydraulic');
    const cs = new CoreSim(p, sh.id, { beta: 1.4e9, rho: 870, pilotAuto: true }, so); const v: any = cs.els.find((e: any) => e.kind === 'valve'); const a: any = cs.els.find((e: any) => e.kind === 'actuator');
    let calls = 0, lastT = -1, mono = true; cs.hooks.push((s: any) => { calls++; if (s.t <= lastT) mono = false; lastT = s.t; if (v.sol) { const on = s.t >= 0.5; v.sol.on = on; v.sol.a = on; v.sol.b = false; } });
    cs.run(3, 1e9);
    check('PLC hook: called every time step, time increasing', calls >= 3 / cs.dt - 2 && mono, `${calls} calls, dt ${cs.dt}`);
    check('PLC hook: solenoid written by the hook moves the cylinder in hydra-core', !!v.sol && a.state.x > 0.05, `sol ${JSON.stringify(v.sol)}, x ${(a.state.x * 1000).toFixed(1)} mm`); cs.destroy(); }
  // AI / MCP summary: hydra-core answers with the recorded actuator end states and switching times; a saved setting from a build
  // that had the classic solver (engine: 'classic') runs on hydra-core too
  const base = S.settings.value;
  for (const sid of ['s_basic_cyl', 's_regen', 's_meter_out']) {
    const p: any = sampleProject(sid); const sh: any = Object.values(p.circuits).find((c: any) => c.type === 'hydraulic'); const ex = EXP.summaries[sid];
    S.settings.value = { ...base, solver: { ...base.solver } } as any; const b = simSummary(p, sh.name, null, 6, ex.events);
    S.settings.value = { ...base, solver: { ...base.solver, engine: 'classic' } } as any; const c = simSummary(p, sh.name, null, 6, ex.events);
    const ends = (x: any) => x.actuators.map((q: any) => q.tag + ':' + q.end).join(',');
    const times = (x: any) => x.actuators.map((q: any) => [...(q.extended_at || []), ...(q.retracted_at || [])]).flat();
    check(`${sid}: simSummary runs on hydra-core and reports it`, b.engine === 'hydra-core' && !b.note, `${b.engine} ${b.note || ''}`);
    check(`${sid}: simSummary end states as recorded (hydra-core ${ends(ex.core)}, classic ${ends(ex.classic)} / now ${ends(b)})`, ends(b) === ends(ex.core) && ends(b) === ends(ex.classic), { now: b.actuators, recorded: ex.core.actuators });
    check(`${sid}: simSummary extend / retract times as recorded on hydra-core (±0.02 s)`, JSON.stringify(times(b).length) === JSON.stringify(times(ex.core).length) && times(b).every((t: number, i: number) => Math.abs(t - times(ex.core)[i]) <= 0.02), { now: times(b), recorded: times(ex.core) });
    check(`${sid}: a saved engine setting 'classic' runs on hydra-core with the same result`, c.engine === 'hydra-core' && JSON.stringify(c.actuators) === JSON.stringify(b.actuators), `${c.engine}`);
  }
  S.settings.value = base;
  const failed = R.filter(r => !r.ok);
  return { summary: { checks: R.length, failed: failed.length, fails: failed.map(f => f.name + ' — ' + f.info) }, rows: R, failed: failed.length };
}
