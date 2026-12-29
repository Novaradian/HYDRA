// M6 check (no browser), after the switch: hydra-core is the only engine. Checked:
//  1. every path runs hydra-core whatever engine a saved setting names (none, 'hydra-core', or 'classic' from a build that had
//     the classic solver): Simulate (simStart) and the AI/MCP simSummary; the classic solver's code is gone
//  2. hydra-core not loaded: Simulate does not start, and the notifications say why (no other solver takes over)
//  3. saved projects: every sample saved to HYDRA's project JSON and opened again runs on hydra-core with exactly the
//     same results as before saving (pressures and actuator positions after a valve script)
//  4. the engine file in the app folder is the one hydra-core reports (version); it has no step guide (removed Dec 28)
import * as S from '@app/store';
import * as SimMod from '@app/designer/sim';
import { CoreSim, useCore, coreReady } from '@app/engine/coresim';
import { simSummary } from '@app/ai/simrun';
import { sampleProject, toJson, fromJson } from '@app/project';
import { SAMPLES } from '@app/symbols';
import { valvePositions } from '@app/designer/geom';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
export async function run(_api: any, { appDir }: any) {
  const g: any = globalThis; if (!g.requestAnimationFrame) { g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => { }; }
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => { R.push({ name, ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 400) }); };
  const base = S.settings.value; const withEngine = (e: any) => { const so: any = { ...base.solver }; if (e) so.engine = e; else delete so.engine; S.settings.value = { ...base, elecSolver: false, solver: so } as any; };

  // 1: which engine each path uses
  check('engine loaded through the shipped glue', coreReady(), core.version);
  const p0: any = sampleProject('s_basic_cyl'); const sh0: any = Object.values(p0.circuits).find((c: any) => c.type === 'hydraulic');
  for (const setting of [undefined, 'hydra-core', 'classic', 'something else']) {
    withEngine(setting); S.project.value = p0; let kind = '', err = '';
    try { const ok = SimMod.simStart(sh0.id); kind = !ok ? 'not started' : (SimMod.SIM instanceof CoreSim && SimMod.SIM.engine === 'hydra-core' ? 'hydra-core' : 'other'); SimMod.simStop(); } catch (e: any) { err = e?.message || String(e); }
    check(`Simulate with engine setting ${setting ?? '(none)'} runs hydra-core`, kind === 'hydra-core' && !err, { kind, err });
    const v: any = new SimMod.Sim(p0, sh0.id).els.find((e: any) => e.kind === 'valve');
    const sm: any = simSummary(p0, sh0.name, null, 2, [{ t: 0.2, tag: v.tag, pos: 'a' }] as any);
    check(`simSummary with engine setting ${setting ?? '(none)'} reports hydra-core`, sm.engine === 'hydra-core' && !sm.note, `${sm.engine} ${sm.note || ''}`);
  }
  { const P: any = SimMod.Sim.prototype; const gone = ['residual', 'resid', 'solve', 'restr'].filter(k => k in P); const mods: any = SimMod;
    check('the classic solver is gone (no Newton step, residual or fallback in the app)', !gone.length && !('coreFallback' in mods) && !('elecOff' in mods) && !('DEFAULT_ENGINE' in mods) && !('engineOf' in mods), gone); }
  // 2: hydra-core not loaded (as when lib/hydra-core.js cannot load): no run, a message in the notifications
  { withEngine(undefined); S.project.value = p0; useCore(null as any); const n0 = S.notes.value.length; let ok = true, err = '';
    try { ok = SimMod.simStart(sh0.id); await new Promise(r => setTimeout(r, 50)); } catch (e: any) { err = e?.message || String(e); }
    const msg = S.notes.value.slice(n0).map((x: any) => x.text).join(' | ');
    check('hydra-core cannot load: the run does not start and the notifications say why', !ok && !SimMod.SIM && !err && /hydra-core engine could not load/.test(msg), { ok, err, msg });
    useCore(core); if (SimMod.SIM) SimMod.simStop(); }
  withEngine(undefined);

  // 3: saved projects run the same after saving and opening
  for (const smp of SAMPLES.filter((x: any) => /^s_/.test(x.id))) {
    const p: any = sampleProject(smp.id); let q: any; try { q = fromJson(toJson(p)).p; } catch (e: any) { check(`${smp.id}: project JSON opens again`, false, e.message); continue; }
    for (const sh of Object.values(p.circuits) as any[]) {
      if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') continue; const nm = `${smp.id}/${sh.name}`;
      const runOn = (pp: any) => { const s = new CoreSim(pp, sh.id, { beta: 1.4e9, rho: 870, pilotAuto: true }, base.solver);
        const vs = s.els.filter((e: any) => e.kind === 'valve') as any[]; s.run(0.2, 1e9); vs.forEach(v => v.command?.(0, s)); s.run(1.5, 1e9); const xMid = s.els.filter((e: any) => e.kind === 'actuator').map((a: any) => a.state.x); vs.forEach(v => v.command?.(valvePositions(v.el.g.valve) - 1, s)); s.run(1.5, 1e9);
        const out = { t: s.t, xMid, p: Array.from(s.p), x: s.els.filter((e: any) => e.kind === 'actuator').map((a: any) => a.state.x), err: s.coreError }; s.destroy(); return out; };
      let a: any, b: any, err = ''; try { a = runOn(p); b = runOn(q); } catch (e: any) { err = e?.message || String(e); }
      check(`${nm}: same results on hydra-core after saving and opening the project`, !err && !a.err && JSON.stringify(a) === JSON.stringify(b), err || a?.err || { midBefore: a?.xMid, midAfter: b?.xMid, endBefore: a?.x, endAfter: b?.x });
    }
  }

  // an empty sheet on hydra-core (the engine used to abort on a sheet with no equations)
  { const pp: any = sampleProject('s_basic_cyl'); const sh: any = Object.values(pp.circuits).find((c: any) => c.type === 'hydraulic'); const empty: any = { ...sh, items: [], wires: [], lines: [] };
    for (const k of Object.keys(sh)) if (Array.isArray(sh[k])) empty[k] = [];
    pp.circuits = { ...pp.circuits, [sh.id]: empty }; let err = '', t = 0;
    try { const s = new CoreSim(pp, sh.id, {}, base.solver); s.run(1, 1e9); t = s.t; err = s.coreError; s.destroy(); } catch (e: any) { err = e?.message || String(e); }
    check('an empty sheet runs on hydra-core without an error', !err && Math.abs(t - 1) < 1e-9, err || `t=${t}`); }

  // 4: the engine file
  check('hydra-core version reported by the shipped engine file', typeof core.version === 'string' && core.version.length > 0, core.version);
  { const pp: any = sampleProject('s_basic_cyl'); const sh: any = Object.values(pp.circuits).find((c: any) => c.type === 'hydraulic');
    const s = new CoreSim(pp, sh.id, {}, base.solver); s.run(0.5, 1e9); const cs = s.coreStats; s.destroy();
    check('no step guide in the shipped engine (removed Dec 28: the engine reports no guide)', !!cs && cs.guide === undefined, cs && Object.keys(cs)); }

  S.settings.value = base;
  const failed = R.filter(r => !r.ok);
  return { summary: { checks: R.length, failed: failed.length, fails: failed.map(f => f.name + ' — ' + f.info) }, rows: R, failed: failed.length };
}
