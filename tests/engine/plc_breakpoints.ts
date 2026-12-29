// Structured Text breakpoints in hydra-core with a circuit running (golden #27: a TON drives solenoid V1 of a cylinder rig).
// A breakpoint stops the PLC mid-scan and the solver at that scan's time; resuming finishes the scan and writes its outputs
// at that same time, so a run with breakpoints must end exactly where a run without them does.
import { buildProject, loadCore } from './golden_lib';
import { GOLDEN } from './golden_cases';
import { exportSheet } from '@app/engine/export';

const env = (globalThis as any).process.env;

export async function run() {
  const core: any = await loadCore(env.WASM || '/home/user/work/hydra-core/target/wasm32-unknown-unknown/release/hydra_wasm.wasm');
  const g: any = GOLDEN.find(x => x.id === 27)!;
  const { p, shId } = buildProject(g);
  const { flat, json } = exportSheet(p, shId, { beta: 1.4e9, rho: 870, pilotAuto: true, nu40: 46, temp: 40, tol: 1e-6, hmax: 1e-3 });
  const byTag = (tag: string) => flat.els.find((x: any) => x.tag === tag);
  const spec = { src: g.plc.st, scan: g.plc.scan, io: g.plc.io.map((b: any) => ({ var: b.var, out: { key: byTag(b.out.tag).key, sol: b.out.sol } })) };
  // program lines: 1 PROGRAM, 2 VAR, 3 t1(...), 4 y1 := t1.Q, 5 END_PROGRAM
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 500) });

  const scenario = (breaks: number[] | null) => {
    const sim = core.create(json); sim.plcLoad(spec); if (breaks) sim.plcBreak(breaks);
    const stops: any[] = []; let st = sim.state();
    const go = (until: number) => {
      let guard = 0;
      while (st.t < until - 1e-9 && guard++ < 100000) {
        st = sim.run(Math.min(0.001, until - st.t));
        const ps = sim.plcState();
        if (ps.paused) {
          const t1 = st.t; const again = sim.run(0.001); // time must stand still while paused
          stops.push({ t: t1, line: ps.paused.line, scanT: ps.paused.t, pou: ps.paused.pou, stood: again.t === t1, vars: ps.vars });
          sim.plcResume(); st = sim.state();
        }
      }
    };
    go(0.2); sim.plcSet('start', true); go(1.0);
    const ps = sim.plcState(); const x = st.els.find((e: any) => e.tag === 'C1').state.x; const v1 = st.els.find((e: any) => e.tag === 'V1').state;
    sim.destroy();
    return { t: st.t, log: ps.log.filter((l: string) => !/paused/.test(l)), pausedLog: ps.log.filter((l: string) => /paused/.test(l)).length, scans: ps.scans, x, pos: v1.pos, tSwitch: v1.tSwitch, stops };
  };

  const ref = scenario(null);
  const brk = scenario([4]);
  check('a run without breakpoints never pauses', ref.stops.length === 0 && ref.pausedLog === 0);
  check('with a breakpoint on line 4 the PLC stops in every scan', brk.stops.length === ref.scans && brk.stops.length > 90, { stops: brk.stops.length, scans: ref.scans });
  check('each stop is on line 4 of MAIN, at the scan time, and the solver waits there', brk.stops.every((s: any) => s.line === 4 && s.pou === 'MAIN' && Math.abs(s.t - s.scanT) < 1e-12 && s.stood),
    brk.stops.find((s: any) => !(s.line === 4 && s.pou === 'MAIN' && Math.abs(s.t - s.scanT) < 1e-12 && s.stood)) || { first: brk.stops[0] && { t: brk.stops[0].t, line: brk.stops[0].line } });
  check('stops come every 10 ms scan', brk.stops.every((s: any, i: number) => i === 0 || Math.abs(s.t - brk.stops[i - 1].t - 0.01) < 1e-9));
  // at a stop line 3 (the timer) has run and line 4 has not: in the scan where y1 turns TRUE (0.71 s in the log), y1 is still FALSE at the stop
  const y1At = (t: number) => { const s = brk.stops.find((x: any) => Math.abs(x.t - t) < 1e-9); return s ? s.vars.find((v: any) => v.name === 'Y1')?.value : 'no stop'; };
  check('mid-scan values: at the 0.71 s stop y1 is still FALSE, at the 0.72 s stop it is TRUE', y1At(0.71) === false && y1At(0.72) === true, { at071: y1At(0.71), at072: y1At(0.72) });
  check('the output log is the same with and without breakpoints', JSON.stringify(brk.log) === JSON.stringify(ref.log), { ref: ref.log, brk: brk.log });
  check('the valve switches at the same time', brk.tSwitch === ref.tSwitch && brk.pos === ref.pos, { ref: ref.tSwitch, brk: brk.tSwitch });
  check('the cylinder ends at the same position (to 1 µm)', Math.abs(brk.x - ref.x) < 1e-6, { ref: ref.x, brk: brk.x });
  check('both runs end at the same time', Math.abs(brk.t - ref.t) < 1e-12, { ref: ref.t, brk: brk.t });
  check('scan counts match', brk.scans === ref.scans, { ref: ref.scans, brk: brk.scans });
  // clearing breakpoints while paused lets the run carry on
  { const sim = core.create(json); sim.plcLoad(spec); sim.plcBreak([3]); let st = sim.run(0.05); const p1 = sim.plcState().paused; sim.plcBreak([]); sim.plcResume(); st = sim.run(0.05);
    check('clearing breakpoints while paused lets the run carry on', !!p1 && p1.line === 3 && p1.t === 0 && !sim.plcState().paused && Math.abs(st.t - 0.05) < 1e-12, { paused: p1, t: st.t }); sim.destroy(); }
  // a line with no statement never stops
  { const sim = core.create(json); sim.plcLoad(spec); sim.plcBreak([2, 5]); const st = sim.run(0.1);
    check('breakpoints on lines without a statement never stop', !sim.plcState().paused && st.t > 0.099); sim.destroy(); }
  const failed = R.filter(r => !r.ok).length;
  return { summary: { checks: R.length, failed, stops: brk.stops.length, refLog: ref.log }, rows: R, failed };
}
