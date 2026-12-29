// Exports every simulated sample sheet as hydra-core circuit JSON, together with the app's own result (hydra-core through
// engine/coresim.ts) for the same 3 phases (1 s as drawn, 1 s all valves box 0, 1 s all valves last box).
import { SAMPLES } from '@app/symbols';
import { sampleProject } from '@app/project';
import { exportSheet } from '@app/engine/export';
import { primeValves, simSnap } from '../node/compare';
import { loadAppCore } from '../node/core';

export async function run(api: any, ctx: { appDir: string }) {
  primeValves(api); await loadAppCore(ctx.appDir);
  const st = { beta: 1.4e9, rho: 870, pilotAuto: true, nu40: 46, temp: 40, tol: 1e-6, hmax: 1e-3 };
  const cases: any[] = [];
  for (const s of SAMPLES) {
    const p: any = sampleProject(s.id);
    Object.values(p.circuits).forEach((sh: any) => {
      if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') return;
      const c: any = { sample: s.id, sheet: sh.name, type: sh.type };
      try { c.circuit = exportSheet(p, sh.id, st).json; } catch (e: any) { c.exportError = e.message; }
      const t0 = Date.now();
      try { c.ref = simSnap(p, sh.id); } catch (e: any) { c.ref = 'ERR ' + e.message; }
      c.refMs = Date.now() - t0;
      cases.push(c);
    });
  }
  return { summary: { cases: cases.length, exportErrors: cases.filter(c => c.exportError).length }, cases };
}
