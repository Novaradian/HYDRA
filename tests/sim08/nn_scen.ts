// Shared scenario runner for the 0.8 neural-network data and tests: runs a golden circuit (or a sample sheet with
// a valve sequence) on the app's own Sim / CoreSim, one display frame at a time, calling measure() every frame like
// the screen does, and hands every frame to a callback.
import * as S from '@app/store';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { GOLDEN } from '../engine/golden_cases';
import { buildProject, Golden, Step } from '../engine/golden_lib';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');

export async function loadEngine(appDir: string) { const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined); useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm'))); }

export type Scen = { id: string; p: any; shId: string; steps: Step[]; settings?: any };
const posOf = (n: number, rest: number, pos: any) => pos === 'a' ? 0 : pos === 'b' ? n - 1 : pos === 'rest' ? rest : pos === 'on' ? (n === 2 ? 1 - rest : pos) : pos;

export function goldenScens(): Scen[] {
  return (GOLDEN as Golden[]).filter(g => !g.plc && !(g as any).elec).map(g => { const { p, shId } = buildProject(g); return { id: 'g' + g.id, p, shId, steps: g.steps, settings: g.settings }; });
}
/** fluid sample sheets: idle, then every directional valve to one end, the other end and back */
export function sampleScens(ids: string[]): Scen[] {
  const out: Scen[] = [];
  for (const sid of ids) { const p: any = sampleProject(sid); for (const sh of Object.values(p.circuits) as any[]) { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') continue;
    out.push({ id: sid + '/' + sh.name, p, shId: sh.id, steps: [{ t: 1 }, { cmd: '*', pos: 'a' } as any, { t: 2 }, { cmd: '*', pos: 'b' } as any, { t: 2 }, { cmd: '*', pos: 'rest' } as any, { t: 1 }] }); } }
  return out;
}

export function makeSim(sc: Scen, eng: 'classic' | 'core', extra: any = {}) {
  const st = { beta: 1.4e9, rho: 870, pilotAuto: true };
  const so = { ...(S.settings.value.solver as any), ...(sc.settings || {}), ...extra };
  void eng; return new CoreSim(sc.p, sc.shId, st, so);
}

/** run the scenario frame by frame; frame() is called after every measure(); stops early when frame() returns false */
export function runScen(sim: any, sc: Scen, frameDt: (k: number) => number, frame: (sim: any) => boolean | void, wallMs = 60000) {
  const t0 = Date.now(); let k = 0; let stop = false;
  const el = (tag: string) => sim.els.find((e: any) => e.tag === tag);
  const adv = (end: number) => { while (sim.t < end - 1e-9 && !sim.halt && !stop) { const h = Math.min(frameDt(k++), end - sim.t); sim.run(h, 1e9); sim.measure(); if (frame(sim) === false) stop = true; if (Date.now() - t0 > wallMs) { stop = true; (sim as any).wallOut = true; } } };
  for (const stp of sc.steps as any[]) {
    if (stop || sim.halt) break;
    if ('t' in stp) adv(sim.t + stp.t);
    else if ('wait' in stp) { const e = el(stp.wait); const end = sim.t + stp.max; const ok = () => stp.ge != null ? e.state.x * 1000 >= stp.ge : e.state.x * 1000 <= stp.le; while (!ok() && sim.t < end - 1e-9 && !sim.halt && !stop) adv(Math.min(end, sim.t + 0.05)); }
    else if ('cmd' in stp) { const list = stp.cmd === '*' ? sim.els.filter((e: any) => e.kind === 'valve' && typeof e.command === 'function' && (e.n || 0) >= 2) : [el(stp.cmd)];
      for (const e of list) { try { e.command(posOf(e.n, e.rest ?? 0, stp.pos), sim); } catch { /* not commandable */ } } }
    else if ('live' in stp) { const [tag, nm, v] = stp.live; const key = el(tag)?.key; const L = sim.live.get(key)?.[nm]; if (L) L.set(v); }
    else if ('toggle' in stp) { const e = el(stp.toggle); if (sim.toggle) sim.toggle(e.key); else e.state.open = !e.state.open; }
  }
  return { frames: k, ms: Date.now() - t0 };
}

/** a copy of the scenario's parts with every positive number value scaled by exp(N(0, sigma)) (angles, positions and
 *  tables left alone); rnd is a seeded generator so the data can be made again */
export function jitter(sc: Scen, sigma: number, rnd: () => number, tag: string): Scen {
  const p = JSON.parse(JSON.stringify(sc.p)); const sh = p.circuits[sc.shId];
  const gauss = () => { const u = Math.max(1e-12, rnd()), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  for (const c of sh.components) for (const [k, v] of Object.entries(c.values || {})) { if (typeof v !== 'number' || !(v > 0) || /angle|start|pos|rest|n$|count|boxes|temp|tamb|tset/i.test(k)) continue; c.values[k] = v * Math.exp(sigma * gauss()); }
  return { ...sc, id: sc.id + tag, p };
}
export function seeded(seed: number) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
