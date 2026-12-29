// 0.8 investigation: m01 press, fast approach (S4) and press build-up (S6/S7): where does the pump's oil go, on each engine
import * as S from '@app/store';
import * as SimMod from '@app/designer/sim';
import * as PS from '@app/plc/state';
import { useCore } from '@app/engine/coresim';
import { buildMachine } from '@app/machines';
import { signals } from '@app/plc/signals';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;
export async function run(_api: any, ctx: { appDir: string }) {
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => { };
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(ctx.appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(ctx.appDir + '/assets/engine/hydra_core.wasm')));
  const base = S.settings.value; const out: any = {};
  for (const engine of ['hydra-core'] as const) {
    S.settings.value = { ...base, elecSolver: false, solver: { ...base.solver, engine } } as any;
    const p: any = buildMachine('m01_press'); S.project.value = p;
    const progId = PS.activeProgId(p)!; const T = signals(p);
    const startId = ([...T.byId.values()].find((s: any) => s.tag === '0S2') as any).id;
    PS.run(progId); const r: any = PS.RT.value; const rt = r.rt; const sim: any = SimMod.SIM;
    const until = (cond: () => boolean, tMax: number) => { const t0 = sim.t; while (!cond() && sim.t - t0 < tMax) sim.run(0.02, 1e9); return cond(); };
    const press = (on: boolean) => PS.setInput(progId, startId, on);
    until(() => false, 0.5); rt.v.v_mode = 2; press(true); until(() => false, 0.2); press(false); until(() => !!rt.v.v_homed, 60);
    rt.v.v_mode = 0; until(() => false, 0.2); press(true); until(() => false, 0.2); press(false);
    const snap = (label: string) => { try { sim.measure(); } catch { }
      const els = sim.els.filter((e: any) => e.tag).map((e: any) => { let rd: any = null; try { rd = e.read?.(sim); } catch { } return { tag: e.tag, kind: e.kind, id: e.el?.comp?.id || e.el?.sym || '', nodes: (e.nodes || []).map((n: number) => n >= 0 ? +(sim.p[n] / 1e5).toFixed(2) : null), read: rd ? (rd.text || '') + (rd.detail ? ' | ' + rd.detail : '') : '' }; });
      return { label, t: +sim.t.toFixed(3), step: rt.seqs['AUTO']?.cur, els }; };
    const snaps: any[] = []; const xs: any[] = [];
    const cyl = () => sim.els.find((e: any) => /1A1$/.test(String(e.tag)) && e.kind === 'actuator');
    until(() => rt.seqs['AUTO']?.cur === 'S4', 30); const t4 = sim.t;
    for (let k = 0; k < 12 && rt.seqs['AUTO']?.cur === 'S4'; k++) { until(() => false, 0.25); xs.push([+(sim.t - t4).toFixed(2), +(cyl().state.x * 1000).toFixed(1), +(cyl().state.v * 1000).toFixed(1)]); if (k === 8) snaps.push(snap('S4 +2 s')); }
    const ser: any[] = []; { const v2 = sim.els.find((e: any) => /1V2$/.test(String(e.tag))); const v1 = sim.els.find((e: any) => /1V1$/.test(String(e.tag))); const pf = sim.els.find((e: any) => /1V4$/.test(String(e.tag)));
      const pp = (n: number) => n >= 0 ? +(sim.p[n] / 1e5).toFixed(2) : null;
      if (rt.seqs['AUTO']?.cur === 'S4') for (let k = 0; k < 150 && rt.seqs['AUTO']?.cur === 'S4'; k++) { sim.run(0.005, 1e9); ser.push([+sim.t.toFixed(3), +(cyl().state.x * 1000).toFixed(2), +(cyl().state.v * 1000).toFixed(1), ...cyl().nodes.map(pp), ...v2.nodes.map(pp), ...v1.nodes.map(pp), ...pf.nodes.map(pp)]); } }
    out[engine + '_ser'] = ser;
    until(() => rt.seqs['AUTO']?.cur === 'S6', 30); until(() => false, 1.0); snaps.push(snap('S6 +1 s'));
    out[engine] = { xs, snaps };
  }
  fs.writeFileSync(env.OUT || '/tmp/g30probe.json', JSON.stringify(out, null, 1));
  return { summary: { ok: true } };
}
