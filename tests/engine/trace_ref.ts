// hydra-core trace of one sample sheet: env CASE (substring of sample id), PHASE, T0, T1, DT
import { SAMPLES } from '@app/symbols';
import { sampleProject } from '@app/project';
import { Sim } from '@app/designer/sim';
import { primeValves } from '../node/compare';
import { loadAppCore } from '../node/core';
export async function run(api: any, ctx: { appDir: string }) {
  primeValves(api); await loadAppCore(ctx.appDir);
  const env = (globalThis as any).process.env; const s = SAMPLES.find(x => x.id.includes(env.CASE))!; const p: any = sampleProject(s.id);
  const sh: any = Object.values(p.circuits).find((x: any) => x.type === 'hydraulic' || x.type === 'pneumatic');
  const sim = new Sim(p, sh.id, { beta: 1.4e9, rho: 870, pilotAuto: true }); const vs = sim.els.filter((e: any) => e.kind === 'valve') as any[];
  const ph = +env.PHASE, t0 = +env.T0, t1 = +env.T1, dt = +env.DT;
  for (let k = 0; k <= ph; k++) { if (k == 1) vs.forEach(v => v.command(0, sim)); if (k == 2) vs.forEach(v => v.command(v.n - 1, sim)); const end = k == ph ? k + t0 : k + 1; sim.run(end - sim.t, 1e9); }
  const lines: string[] = [];
  for (let t = t0; t < t1 - 1e-12; t += dt) { let l = sim.t.toFixed(4) + ' p=[' + [...sim.p].map(x => (x / 1e5).toFixed(2)).join(' ') + ']';
    sim.els.forEach((e: any) => { if (e.kind === 'actuator') l += ` ${e.tag} x=${(e.state.x * 1e3).toFixed(3)}mm v=${e.state.v.toFixed(4)}`; if (e.kind === 'valve') l += ` ${e.tag}=${e.state.pos}`; });
    lines.push(l); sim.run(dt, 1e9); }
  console.log(lines.join('\n')); return { summary: null };
}
