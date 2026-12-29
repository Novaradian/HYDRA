// 0.8: m01 press readouts (pump, cooler, return lines) on hydra-core, the only engine: snapshot every tagged part's readout
// during S4 and S6 and check them against the hand checks and the values recorded before the classic solver was removed
// (golden/expected/m01_readouts.json: hydra-core then, and the classic solver as the old reference)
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
  const EXP = JSON.parse(fs.readFileSync(ctx.appDir + '/../golden/expected/m01_readouts.json', 'utf8')).rows;
  { const engine = 'hydra-core';
    S.settings.value = { ...base, elecSolver: false, solver: { ...base.solver } } as any;
    const p: any = buildMachine('m01_press'); S.project.value = p;
    const progId = PS.activeProgId(p)!; const T = signals(p);
    const startId = ([...T.byId.values()].find((s: any) => s.tag === '0S2') as any).id;
    PS.run(progId); const r: any = PS.RT.value; const rt = r.rt; const sim: any = SimMod.SIM;
    const until = (cond: () => boolean, tMax: number) => { const t0 = sim.t; while (!cond() && sim.t - t0 < tMax) sim.run(0.02, 1e9); return cond(); };
    const press = (on: boolean) => PS.setInput(progId, startId, on);
    const snap = (label: string) => { try { sim.measure(); } catch { }
      const els = sim.els.map((e: any) => { let rd: any = null; try { rd = e.read?.(sim); } catch { } return { tag: e.tag || e.key, kind: e.kind, sym: e.el?.sym || e.el?.comp?.id || '', nodes: (e.nodes || []).map((n: number) => n >= 0 ? +(sim.p[n] / 1e5).toFixed(3) : null), state: e.state ? JSON.parse(JSON.stringify(e.state, (k, v) => typeof v === 'number' ? +v.toPrecision(4) : v)) : null, read: rd ? (rd.text || '') + (rd.detail ? ' | ' + rd.detail : '') : '' }; });
      return { label, t: +sim.t.toFixed(3), step: rt.seqs['AUTO']?.cur, engine: sim.engine, els }; };
    const snaps: any[] = [];
    until(() => false, 0.5); snaps.push(snap('idle 0.5 s'));
    rt.v.v_mode = 2; press(true); until(() => false, 0.2); press(false); until(() => !!rt.v.v_homed, 60);
    rt.v.v_mode = 0; until(() => false, 0.2); press(true); until(() => false, 0.2); press(false);
    until(() => rt.seqs['AUTO']?.cur === 'S4', 30); until(() => false, 1.0); snaps.push(snap('S4 +1 s'));
    until(() => rt.seqs['AUTO']?.cur === 'S6', 30); until(() => false, 1.0); snaps.push(snap('S6 +1 s'));
    out[engine] = snaps;
  }
  fs.writeFileSync(env.OUT || '/tmp/m01_readouts.json', JSON.stringify(out, null, 1));
  // checks: the pump, shut-off tap and cooler readouts are filled from hydra-core's flows, the pump's L/min and drive kW agree
  // with its own outlet pressure (Q·p/ηm), and every value stays where it was recorded (hydra-core before this change; the pump
  // flow also within 5 % of the classic solver's, as the old check had it)
  const rows: any[] = []; const num = (t: string, re: RegExp) => { const m = re.exec(t); return m ? +m[1] : NaN; };
  const near = (a: number, b: number, rel: number, abs: number) => Number.isFinite(a) && Math.abs(a - b) <= Math.max(abs, rel * Math.abs(b));
  out['hydra-core'].forEach((sn: any, i: number) => { const ex = EXP[i].core, cl = EXP[i].classic;
    const f = (arr: any[], kind: string, tag: string) => arr.find((e: any) => e.kind === kind && String(e.tag).endsWith(tag));
    const pH = f(sn.els, 'pump', '0P1');
    const qH = num(pH.read, /([\d.]+) L\/min/), kwH = num(pH.read, /drive ([\d.]+) kW/);
    const barH = num(pH.read, /· ([\d.]+) bar/); const kwExp = qH / 60000 * barH * 1e5 / 0.9 / 1000;
    rows.push({ name: `${sn.label}: pump 0P1 flow matches the classic solver's recorded flow within 5 %`, ok: qH > 1 && Math.abs(qH - cl.pumpQ) <= 0.05 * cl.pumpQ, info: { qH, classic: cl.pumpQ } });
    rows.push({ name: `${sn.label}: pump 0P1 flow and pressure as recorded on hydra-core`, ok: near(qH, ex.pumpQ, 0.01, 0.15) && near(barH, ex.pumpBar, 0.01, 0.3), info: { qH, barH, recorded: [ex.pumpQ, ex.pumpBar] } });
    rows.push({ name: `${sn.label}: pump 0P1 drive power = Q·p/ηm`, ok: kwH > 0.1 && Math.abs(kwH - kwExp) <= 0.02 * kwExp + 0.01, info: { kwH, kwExp: +kwExp.toFixed(2) } });
    const sh = f(sn.els, 'shutoff', '0V4'); const qs = num(sh.read, /(-?[\d.]+) L\/min/);
    rows.push({ name: `${sn.label}: shut-off 0V4 shows hydra-core's flow (recorded ${ex.shutQ} L/min)`, ok: near(qs, ex.shutQ, 0.02, 0.3), info: sh.read });
    const co = f(sn.els, 'thermal', '0E1'); const qco = num(co.read, /([\d.]+) L\/min/); const dp = co.nodes[0] - co.nodes[1];
    rows.push({ name: `${sn.label}: cooler 0E1 flow follows its pressure drop (recorded ${ex.coolerQ} L/min)`, ok: Number.isFinite(qco) && (dp > 0.05 ? qco > 1 : true) && near(qco, ex.coolerQ, 0.02, 0.3), info: { read: co.read, dp } }); });
  const failed = rows.filter(r => !r.ok).length;
  return { summary: { checks: rows.length, failed }, rows, failed };
}
