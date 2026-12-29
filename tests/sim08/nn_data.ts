// Training rows for the line networks (flow direction, readout smoothing): every golden fluid circuit and the fluid
// sample sheets, on both engines, one display frame (1/60 s, some runs 1/30 s) at a time.
// NNOUT=<dir> node tests/node/run.mjs app tests/sim08/nn_data.ts out.json  -> <dir>/lines.f32 + lines.json
import { kvSet } from '@app/db';
import { initPacks } from '@app/library/packs';
import { primeValves } from '../node/compare';
import { FLOW_F, SMOOTH_F } from '@app/neural/lines';
import { loadEngine, goldenScens, sampleScens, makeSim, runScen, jitter, seeded } from './nn_scen';
const proc = (globalThis as any).process; const fs = proc.getBuiltinModule('node:fs');
export async function run(api: any, { appDir }: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks(); await loadEngine(appDir);
  const dir = proc.env.NNOUT || '/tmp/nn'; fs.mkdirSync(dir, { recursive: true });
  const COLS = 6 + FLOW_F + SMOOTH_F; // run, line, t, raw, sm, shown(+hyd*10) , flow feats, smooth feats ... s goes in col 5 below
  const chunks: Float32Array[] = []; const runs: any[] = []; let rows = 0; const lineIds = new Map<string, number>();
  const base = [...goldenScens(), ...sampleScens(['s_basic_cyl', 's_regen', 's_meter_out', 's_press', 's_pneu_recip', 's_sequence'])];
  const rnd = seeded(808); const scens = [...base]; for (let v = 1; v <= +(proc.env.JIT || 0); v++) base.forEach(sc => scens.push(jitter(sc, 0.25, rnd, '~' + v)));
  for (const sc of scens) for (const eng of ['core'] as const) for (const fd of [1 / 60, 1 / 30]) {
    if (fd > 0.02 && !/^g(2|5|11|15|20|23)(~1)?$/.test(sc.id)) continue; // a few runs at 30 frames a second
    let sim: any; try { sim = makeSim(sc, eng); } catch (e: any) { runs.push({ id: sc.id, eng, error: String(e.message) }); continue; }
    const ri = runs.length; const buf: number[] = [];
    sim.nnLines = { flow: false, smooth: false, stats: { hidden: 0, shown: 0, refused: 0, ms: 0 }, tap: (rs: any[]) => { for (const r of rs) { const lk = sc.id + '|' + r.key; if (!lineIds.has(lk)) lineIds.set(lk, lineIds.size);
      buf.push(ri, lineIds.get(lk)!, r.t, r.raw, r.sm, r.s, ...r.flow, ...r.smooth); } } };
    const res = runScen(sim, sc, () => fd, () => true, 120000);
    try { sim.destroy?.(); } catch { }
    chunks.push(Float32Array.from(buf)); rows += buf.length / COLS;
    runs.push({ id: sc.id, eng, fd, frames: res.frames, ms: res.ms, rows: buf.length / COLS, error: sim.coreError || '' });
    proc.stderr.write(`${sc.id} ${eng} ${fd.toFixed(3)} frames ${res.frames} rows ${buf.length / COLS} ${res.ms} ms\n`);
  }
  const all = new Float32Array(rows * COLS); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  fs.writeFileSync(dir + '/lines.f32', Buffer.from(all.buffer));
  fs.writeFileSync(dir + '/lines.json', JSON.stringify({ cols: COLS, rows, flowF: FLOW_F, smoothF: SMOOTH_F, layout: 'run, line, t, raw, sm, s, flow[14], smooth[18]', runs }, null, 1));
  return { rows, runs: runs.length, failed: false };
}
