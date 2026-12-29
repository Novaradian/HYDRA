// 0.8: pumps run only from a prime mover; hydraulic motors consume oil and turn their load.
// Presses Simulate the app's way (Sim.simStartSheet) on hydra-core (the only engine), and checks:
//  M1 pump with its drawn electric motor: rated flow; motor switched off: 0 flow
//  M2 pump with no motor drawn: 0 flow, and the Simulation tab says why
//  M3 pump whose motor is on the electric sheet (tags): 0 flow until Pump start, rated flow after
//  M4 motor too small for the pressure: it stalls and the run says so
//  M5 hydraulic motor in place of the cylinder: speed = Q × ηv / Vg, torque = Δp × Vg × ηm / 2π; winch load torque = m g r
//  M6 pump / motor unit with nothing on its shaft: works as a motor (no oil of its own)
import * as S from '@app/store';
import * as Sim from '@app/designer/sim';
import { useCore } from '@app/engine/coresim';
import '@app/elec/esim';
import * as EM from '@app/elec/esim';
import * as E from '@app/designer/elec';
import { geomOf } from '@app/designer/geom';
import { sampleProject } from '@app/project';
import { primeValves } from '../node/compare';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
export async function run(api: any, { appDir }: any) {
  primeValves(api);
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {};
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const R: any[] = []; const check = (name: string, ok: boolean, info: any) => R.push({ name, ok: !!ok, info: JSON.stringify(info).slice(0, 700) });
  const base = S.settings.value;
  const hyd = (p: any) => E.fluidSheets(p)[0];
  const noElec = (p: any) => { E.elecSheets(p).forEach(sh => { delete p.circuits[sh.id]; const n = p.nodes[sh.id]; if (n) { Object.values(p.nodes).forEach((x: any) => { x.children = (x.children || []).filter((c: string) => c !== sh.id); }); delete p.nodes[sh.id]; } }); return p; };
  const comp = (p: any, tag: string) => hyd(p).components.find((c: any) => c.tag === tag);
  const step = (sec: number) => { const s: any = Sim.SIM; const n = Math.round(sec / 0.02); for (let i = 0; i < n; i++) { (Sim as any).drivesTick?.(0.02); s.run(0.02, 1e9); } };
  const pumpQ = () => { const s: any = Sim.SIM; const e = s.els.find((x: any) => x.kind === 'pump'); return e ? +((e.read?.(s)?.val ?? 0) * 60000).toFixed(2) : null; };
  const start = (p: any, sheet: string) => { S.project.value = p; Sim.simStop(); S.notes.value = []; return Sim.simStartSheet(sheet); };
  const notes = () => (Sim.SIM?.issues || []).filter((i: any) => /driv|motor|shaft/i.test(i.text)).map((i: any) => i.text);
  { const en = 'hydra-core';
    S.settings.value = { ...base, elecSolver: true, solver: { ...base.solver } } as any;
    // M1
    { const p = noElec(sampleProject('s_basic_cyl')); start(p, hyd(p).id); step(1.0); const on = pumpQ();
      const pk = (Sim.SIM as any).els.find((x: any) => x.kind === 'pump').key; Sim.setLive(pk, 'drv', 0); step(1.0); const off = pumpQ(); Sim.setLive(pk, 'drv', 1); step(1.0); const again = pumpQ();
      check(`${en} M1: pump with its electric motor drawn: rated flow; motor off: no flow; on again: rated flow`, on! > 20 && off === 0 && again! > 20, { on, off, again, notes: notes() }); }
    // M2
    { const p = noElec(sampleProject('s_basic_cyl')); const m = comp(p, '1M1'); hyd(p).components = hyd(p).components.filter((c: any) => c !== m); start(p, hyd(p).id); step(1.0);
      const q = pumpQ(); const s: any = Sim.SIM; const pmax = +(Math.max(...Array.from(s.p as number[])) / 1e5).toFixed(2);
      check(`${en} M2: pump with nothing driving it: no flow, no pressure, and a note says why`, q === 0 && pmax < 1 && notes().some((t: string) => /nothing driving its shaft/.test(t)), { q, pmax, notes: notes() }); }
    // M3
    { const p = sampleProject('s_basic_cyl'); start(p, hyd(p).id); step(1.0); const before = pumpQ(); const L: any = (EM as any).ELEC;
      const b = L?.b.ops.find((o: any) => o.tag === '1S3'); if (b) { L.operate(b.comp, true); step(0.4); L.operate(b.comp, false); } step(1.5); const after = pumpQ();
      check(`${en} M3: pump driven by motor 1M1 on the electric sheet: no flow until Pump start, rated flow after`, before === 0 && after! > 20, { before, after, notes: notes() }); }
    // M4
    { const p = noElec(sampleProject('s_basic_cyl')); comp(p, '1M1').values = { ...(comp(p, '1M1').values || {}), p: 300 }; start(p, hyd(p).id); step(2.0);
      const s: any = Sim.SIM; const w = [...s.warn].filter((x: string) => /stalled/.test(x)); const q = pumpQ();
      check(`${en} M4: a 0.3 kW motor on a 160 bar pump stalls; the pump stops and the run says so`, w.length > 0 && q === 0, { q, warn: w }); }
    // M5: the cylinder replaced by a hydraulic motor (two directions); constant torque 50 N·m, then a winch 60 kg on a 300 mm drum (88 N·m; 200 kg would need 400 bar and holds at the 160 bar relief, as it should)
    for (const load of ['Constant torque', 'Winch (hanging mass)']) {
      const p = noElec(sampleProject('s_basic_cyl')); const c = comp(p, '1A1'); c.ref = 'std:h_motor_2dir'; c.tag = '1M2'; c.values = { lmode: load, torque: 50, lmass: 60, drum: 0.3 };
      start(p, hyd(p).id); const s: any = Sim.SIM; const v = s.els.find((x: any) => x.kind === 'valve'); const mo = s.els.find((x: any) => x.kind === 'motor');
      step(0.5); const idle = mo ? mo.state.w : null; Sim.simClickValve(v.key, 0); step(3.0); Sim.simClickValve(v.key, 0); step(1.0);
      const w = Math.abs(mo.state.w); const rpm = w * 60 / (2 * Math.PI); const vals = mo.el.values; const vg = vals.vg, ev = (vals.ev ?? 96) / 100, em = (vals.em ?? 92) / 100;
      const a = mo.nodes[0], bb = mo.nodes[1]; const dp = Math.abs(s.p[a] - s.p[bb]); const Tl = load.startsWith('Winch') ? 60 * 9.81 * 0.15 : 50;
      const Thyd = dp * vg * em / (2 * Math.PI); const Q = (s.els.find((x: any) => x.kind === 'pump').read(s).val); const relief = s.p.reduce((m: number, x: number) => Math.max(m, x), 0) / 1e5;
      const rpmFromQ = Q * ev / vg * 60; // all pump flow goes through the motor unless the relief opens
      check(`${en} M5 ${load}: hydraulic motor turns from the oil; torque from Δp matches its load; speed from flow`, idle === 0 && rpm > 50 && Math.abs(Thyd - Tl - 0.02 * w) / Tl < 0.08 && (relief > 150 || Math.abs(rpm - rpmFromQ) / rpmFromQ < 0.1),
        { rpm: +rpm.toFixed(0), rpmFromQ: +rpmFromQ.toFixed(0), dpBar: +(dp / 1e5).toFixed(1), Thyd: +Thyd.toFixed(1), Tload: +Tl.toFixed(1), vgcc: vg * 1e6, pmaxBar: +relief.toFixed(0), read: mo.read?.(s)?.text }); }
    // M6
    { const p = noElec(sampleProject('s_basic_cyl')); const c = comp(p, '1A1'); c.ref = 'std:h_pumpmotor'; c.tag = '1M2'; c.values = { torque: 20 };
      start(p, hyd(p).id); const s: any = Sim.SIM; const pmEl = s.els.find((x: any) => x.el?.comp?.id === c.id); const v = s.els.find((x: any) => x.kind === 'valve');
      step(0.5); Sim.simClickValve(v.key, 0); step(2.0); const w = pmEl?.state?.w ?? null;
      check(`${en} M6: pump / motor with nothing on its shaft works as a motor (kind ${pmEl?.kind})`, pmEl?.kind === 'motor' && Math.abs(w) > 1, { kind: pmEl?.kind, rpm: w != null ? +(Math.abs(w) * 30 / Math.PI).toFixed(0) : null }); }
    // M7 (Dec 28 bug "pump is still runs without motor is being connected to it"): the motor drawn near the pump but its
    // shaft not joined to the pump's shaft (moved 12 mm left and 20 mm down): no flow, and the note says why; joined again
    // (its shaft end on the pump's shaft end): rated flow; anywhere on the sheet with the pump's "Driven by" = its tag: rated flow
    { const p = noElec(sampleProject('s_basic_cyl')); const m = comp(p, '1M1'); const pm = comp(p, '1P1'); m.x = pm.x - 44; m.y = pm.y + 20; start(p, hyd(p).id); step(1.0); const apart = pumpQ(); const why = notes();
      const p2 = noElec(sampleProject('s_basic_cyl')); const m2 = comp(p2, '1M1'); const pm2 = comp(p2, '1P1'); m2.x = pm2.x - 32; m2.y = pm2.y; start(p2, hyd(p2).id); step(1.0); const joined = pumpQ();
      const p3 = noElec(sampleProject('s_basic_cyl')); const m3 = comp(p3, '1M1'); const pm3 = comp(p3, '1P1'); m3.x = pm3.x + 80; m3.y = pm3.y - 120; pm3.values = { ...(pm3.values || {}), drive: '1M1' }; start(p3, hyd(p3).id); step(1.0); const tagged = pumpQ();
      check(`${en} M7: a motor drawn near the pump but not joined to its shaft does not drive it; joined: rated flow; "Driven by" its tag: rated flow`, apart === 0 && why.some((t: string) => /nothing driving its shaft/.test(t)) && joined! > 20 && tagged! > 20, { apart, joined, tagged, why }); }
    Sim.simStop();
  }
  S.settings.value = base;
  return { pass: R.filter(r => r.ok).length, fail: R.filter(r => !r.ok).length, results: R, failed: R.filter(r => !r.ok).length };
}
