// Snapshot of everything a stock part does: drawing, ports, fields, and every sample circuit simulated (on hydra-core) and
// rule-checked. Compare two snapshots with compare.mjs.
import * as S from '@app/store';
import { STD, STD_VALVES, SAMPLES, stdValveDef, valveAsStd } from '@app/symbols';
import { cleanSvg } from '@app/tools';
import { geomOf } from '@app/designer/geom';
import { fieldsFor, defaults } from '@app/designer/fields';
import { Sim } from '@app/designer/sim';
import { sampleProject } from '@app/project';
import { ruleCheck } from '@app/designer/model';
import { plcIo } from '@app/designer/elec';
import { loadAppCore } from './core';

export const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16) + ':' + s.length; };
const r = (x: number) => !isFinite(x) ? String(x) : Math.abs(x) < 1e-9 ? 0 : +x.toPrecision(7);
export const bare = (d: any) => ({ ...d, boxes: (d.boxes || []).map((b: any) => ({ ...b, paths: (b.paths || []).map(({ thr, chk, ...p }: any) => p) })) });
export function primeValves(api: any) { // what startValveRenderer does once the hidden Valve Creator is up
  const items = STD_VALVES.map(v => valveAsStd(v, stdValveDef(v, api.newDefinition))); const svgs: Record<string, string> = {};
  items.forEach(it => { svgs[it.id] = cleanSvg(api.svgOf(bare(it.valve))); }); S.stdValveItems.value = items; S.valveSvgs.value = { ...S.valveSvgs.value, ...svgs };
}
export const geomSnap = (ref: string) => { const g: any = geomOf(ref); return { cls: g.cls, letter: g.letter, kind: g.kind, ready: g.ready, name: g.name, inner: hash(g.inner), bb: g.bb.map(r), ports: g.ports.map((p: any) => [p.key, p.name, r(p.x), r(p.y), p.dir, p.role, p.domain]), specs: hash(JSON.stringify(g.specs)),
  valve: g.valve ? hash(JSON.stringify(g.valve)) : null, vparts: g.vparts ? [hash(g.vparts.stat), hash(g.vparts.move), g.vparts.boxes, g.vparts.rest, g.vparts.cx] : null, anim: g.anim ? [hash(g.anim.stat), hash(g.anim.move), g.anim.travel, r(g.anim.s0)] : null,
  fields: hash(JSON.stringify(fieldsFor(g).map(f => [f.key, f.label, f.qty, f.def, f.options, f.min, f.max, f.sim, f.unit]))), defaults: hash(JSON.stringify(defaults(g))) }; };
// run a sheet: 1 s as drawn, 1 s with every valve in box 0 (a), 1 s with every valve in its last box (b)
export function simSnap(p: any, shId: string, T = 1) {
  const sim = new Sim(p, shId, { beta: 1.4e9, rho: 870, pilotAuto: true }); const out: any = { els: sim.els.map(e => [e.tag, e.kind]), issues: sim.issues.map(i => i.level + ':' + i.text), phases: [] };
  const vs = sim.els.filter((e: any) => e.kind === 'valve') as any[];
  const snap = () => ({ t: r(sim.t), p: [...sim.p].map(x => r(x)), els: sim.els.map((e: any) => [e.tag, e.state ? JSON.stringify(e.state, (k, v) => typeof v === 'number' ? r(v) : v) : '', e.read ? (() => { try { return e.read(sim).text; } catch (x: any) { return 'ERR ' + x.message; } })() : '']), alerts: [...sim.alerts.values()] });
  sim.run(T, 1e9); sim.measure(); out.phases.push(snap());
  vs.forEach(v => v.command(0, sim)); sim.run(T, 1e9); sim.measure(); out.phases.push(snap());
  vs.forEach(v => v.command(v.n - 1, sim)); sim.run(T, 1e9); sim.measure(); out.phases.push(snap());
  out.finite = out.phases.every((ph: any) => ph.p.every((x: any) => typeof x === 'number'));
  sim.destroy();
  return out;
}
export async function run(api: any, ctx?: { appDir: string }) {
  primeValves(api); if (ctx?.appDir) await loadAppCore(ctx.appDir);
  const refs = [...STD.map(x => 'std:' + x.id), ...STD_VALVES.map(v => 'std:' + v.id)];
  const parts: any = {}; refs.forEach(ref => { parts[ref] = geomSnap(ref); });
  const samples: any = {};
  for (const s of SAMPLES) { const p: any = sampleProject(s.id); const sheets: any = {};
    Object.values(p.circuits).forEach((sh: any) => { const o: any = { type: sh.type, n: sh.components.length, rules: ruleCheck(sh, p).map((i: any) => i.level + ':' + i.text) };
      if (sh.type === 'hydraulic' || sh.type === 'pneumatic') { try { o.sim = simSnap(p, sh.id); } catch (e: any) { o.sim = 'ERR ' + e.message; } }
      sheets[sh.name] = o; });
    let io: any; try { io = plcIo(p).map((x: any) => [x.addr, x.dir, x.sym, x.net, x.devices.map((d: any) => d.ref.comp.tag)]); } catch (e: any) { io = 'ERR ' + e.message; }
    samples[s.id] = { sheets, io }; }
  const nSim = Object.values(samples).reduce((a: number, s: any) => a + Object.values(s.sheets).filter((x: any) => x.sim).length, 0);
  return { summary: { parts: refs.length, samples: SAMPLES.length, simulatedSheets: nSim }, parts, samples };
}
