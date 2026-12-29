// 0.8: the Simulate loop with jittered frame lengths (1 … 50 ms of simulated time per frame), the electric link on, prime
// movers and line flows every frame, on s_basic_cyl: SEEDS runs (default 150) of 200 frames must finish without a solver
// error. Before the fix in crates/hydra-sim/src/events.rs, 2 of 150 stopped with "stop time is less than current state time"
// (diffsol ended a step a few ulp past its stop and aimed the next one backwards); the classic solver used to take over then.
// LOG=1 with SEED_ONLY=<n> writes that run's engine calls to /tmp/frame_jitter_log.json (replay: cargo run --example replay).
import * as S from '@app/store';
import * as Sim from '@app/designer/sim';
import { useCore } from '@app/engine/coresim';
import '@app/elec/esim';
import { sampleProject } from '@app/project';
import { primeValves } from '../node/compare';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;
export async function run(api: any, { appDir }: any) {
  primeValves(api); const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {};
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const c0 = await holder.HydraCore.load(fs.readFileSync(env.WASM || appDir + '/assets/engine/hydra_core.wasm')); const LOG: any[] = [];
  useCore(!env.LOG ? c0 : { ...c0, create: (j: any) => { const h = c0.create(j); LOG.length = 0; LOG.push(['create', j]); const w: any = { ...h };
    for (const k of ['run', 'command', 'setLive', 'setSol', 'toggle']) w[k] = (...a: any[]) => { LOG.push([k, ...a]); return (h as any)[k](...a); }; return w; } });
  const out: any[] = []; const only = +(env.SEED_ONLY || 0); const base = S.settings.value;
  for (let seed = 1; seed <= +(env.SEEDS || 150); seed++) {
    if (only && seed !== only) continue;
    let x = seed * 9301 + 49297; const rnd = () => { x = (x * 9301 + 49297) % 233280; return x / 233280; };
    const p: any = sampleProject('s_basic_cyl'); S.project.value = p; S.settings.value = { ...base, elecSolver: true } as any;
    const sh: any = Object.values(p.circuits).find((c: any) => c.type === 'hydraulic'); Sim.simStop(); Sim.simStart(sh.id);
    const s: any = Sim.SIM; let err = '';
    for (let k = 0; k < 200 && !err; k++) { const dt = Math.min(0.05, (1 + 49 * rnd() * rnd()) / 1000); Sim.drivesTick(dt); try { s.run(dt, 1e9); } catch (e: any) { err = String(e.message); } if (s.coreError) err = s.coreError; try { s.measure(); } catch (e: any) { err = 'measure ' + e.message; } }
    out.push({ seed, t: +s.t.toFixed(4), err }); if (only && env.LOG) fs.writeFileSync('/tmp/frame_jitter_log.json', JSON.stringify(LOG)); Sim.simStop();
  }
  S.settings.value = base;
  const bad = out.filter(r => r.err);
  return { summary: { runs: out.length, errors: bad.length, first: bad.slice(0, 3) }, out, failed: bad.length };
}
