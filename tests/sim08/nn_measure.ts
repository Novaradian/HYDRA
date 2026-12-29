// 0.8 (Dec 28): how well the two line networks work today, measured on circuits they never saw in training (the
// held-out circuits of tools/neural/train_lines.py: golden 5, 7, 14, 16, 21, 23 and the press sample) and on the
// basic cylinder sample at uneven frame times (the flowpath.ts conditions).
//  Arrow direction: every display frame, every line: what the screen shows (physics rule only, and physics + network)
//    against what the line really does over the next 0.1 s (lines_prep.py label). right %, wrong way, arrow but it stops,
//    arrow missing.
//  Number smoothing: every frame of every line that shows flow: the readout against the settled value (a centred 25 ms
//    Gaussian average of the solver's flow, lines_prep.py target), as a share of the line's largest flow: rms error of
//    the raw flow, the 50 ms average (physics only) and what the screen shows with the network, plus frame-to-frame jitter.
// CHECKOUT=<file.json> also writes the shipped check sets of both networks (held-out rows, bounded) for neural/checkset.ts.
// Runs on the Dec 28 tree too (only uses attachNets and the line tap).
// node tests/node/run.mjs app tests/sim08/nn_measure.ts out.json
import { kvSet } from '@app/db';
import { initPacks } from '@app/library/packs';
import { primeValves } from '../node/compare';
import { attachNets } from '@app/neural/setup';
import { loadEngine, goldenScens, sampleScens, makeSim, runScen, jitter, seeded, type Scen } from './nn_scen';
const proc = (globalThis as any).process; const fs = proc.getBuiltinModule('node:fs');
const deadOf = (hyd: boolean) => hyd ? 0.05 / 60000 : 1.185 / 60000;

type Row = { t: number; raw: number; sm: number; phys: number; shown: number; s: number; ff: Float32Array; sf: Float32Array; hyd: boolean };
function record(sc: Scen, frameDt: (k: number) => number, nnOn: boolean) {
  const sim: any = makeSim(sc, 'core', {}); attachNets(sim, { nn: { flow: nnOn, smooth: nnOn, specs: false } }, true);
  if (!sim.nnLines) sim.nnLines = { flow: false, smooth: false, stats: { hidden: 0, shown: 0, refused: 0, ms: 0 } };
  const L = new Map<string, Row[]>(); let frame: any[] = [];
  sim.nnLines.tap = (rs: any[]) => { frame = rs; };
  runScen(sim, sc, frameDt, (s: any) => { for (const r of frame) { const a = L.get(r.key) || L.set(r.key, []).get(r.key)!;
    a.push({ t: r.t, raw: r.raw, sm: r.sm, phys: r.shown, shown: s.pipeQ.get(r.key) ?? 0, s: r.s, ff: Float32Array.from(r.flow), sf: Float32Array.from(r.smooth), hyd: r.hyd }); } frame = []; }, 180000);
  try { sim.destroy?.(); } catch { }
  return L;
}
const dirOf = (q: number) => q > 0 ? 1 : q < 0 ? 2 : 0;
/** label of one row: lines_prep.py (direction over the next 0.1 s) and the smoothing target (centred Gaussian, 25 ms) */
function labels(a: Row[]) {
  const n = a.length; const lab = new Int8Array(n).fill(-1); const tgt = new Float64Array(n).fill(NaN); const dd = deadOf(a[0]?.hyd);
  let j = 0, lo = 0, hi = 0;
  for (let i = 0; i < n; i++) { const t = a[i].t;
    while (j < n && a[j].t <= t + 0.1 + 1e-9) j++;
    if (j - (i + 1) >= 2 && j < n) { let m = 0; for (let k = i + 1; k < j; k++) m += a[k].raw; m /= j - i - 1;
      if (Math.abs(m) < dd) lab[i] = 0; else { let same = 0; for (let k = i + 1; k < j; k++) if (Math.sign(a[k].raw) === Math.sign(m)) same++; lab[i] = same / (j - i - 1) >= 5 / 6 - 1e-9 ? (m > 0 ? 1 : 2) : 0; } }
    while (lo < n && a[lo].t < t - 0.075) lo++; while (hi < n && a[hi].t <= t + 0.075) hi++;
    if (a[n - 1].t >= t + 0.075 && t - 0.075 >= a[0].t) { let sw = 0, sx = 0; for (let k = lo; k < hi; k++) { const w = Math.exp(-0.5 * ((a[k].t - t) / 0.025) ** 2); sw += w; sx += w * a[k].raw; } tgt[i] = sx / sw; } }
  return { lab, tgt };
}
function score(all: Map<string, Row[]>[]) {
  const A = { rows: 0, physRight: 0, netRight: 0, physWrongWay: 0, netWrongWay: 0, physStops: 0, netStops: 0, physMissed: 0, netMissed: 0, asked: 0, hidden: 0 };
  const M = { rows: 0, raw: 0, avg: 0, net: 0, jRaw: 0, jAvg: 0, jNet: 0, jTgt: 0, jn: 0, asked: 0 };
  const chkF: any[] = [], chkS: any[] = []; const cnt = { nA: 0, nN: 0, cN: 0 };
  for (const L of all) L.forEach(a => { if (a.length < 4) return; const { lab, tgt } = labels(a); const dd = deadOf(a[0].hyd); let qmax = dd * 10; for (const r of a) qmax = Math.max(qmax, Math.abs(r.raw));
    for (let i = 0; i < a.length; i++) { const r = a[i]; const pd = dirOf(r.phys), nd = dirOf(r.shown);
      // the flow-arrow network is asked only while the line shows flow and its 50 ms average falls two frames running
      const falling = i >= 2 && Math.abs(r.sm) < 0.98 * Math.abs(a[i - 1].sm) && Math.abs(a[i - 1].sm) < 0.98 * Math.abs(a[i - 2].sm);
      const askedF = pd !== 0 && falling;
      if (lab[i] >= 0) { const l = lab[i]; A.rows++; if (pd === l) A.physRight++; if (nd === l) A.netRight++;
        if (pd && l && pd !== l) A.physWrongWay++; if (nd && l && nd !== l) A.netWrongWay++; if (pd && !l) A.physStops++; if (nd && !l) A.netStops++; if (!pd && l) A.physMissed++; if (!nd && l) A.netMissed++;
        if (askedF) { A.asked++; if (pd && !nd) A.hidden++; chkF.push({ x: Array.from(r.ff), phys: pd, label: l }); cnt.nA++; } else { cnt.nN++; if (pd === l) cnt.cN++; } }
      // smoothing: rows that show flow and whose instantaneous flow and average differ (where the network is asked)
      if (pd && Number.isFinite(tgt[i]) && !(nd === 0)) { const moving = Math.abs(r.raw - r.sm) > 0.005 * Math.abs(r.sm) + 0.1 * dd;
        const e = (v: number) => (v - tgt[i]) / qmax; M.rows++; M.raw += e(r.raw) ** 2; M.avg += e(r.sm) ** 2; M.net += e(r.shown) ** 2;
        if (moving) { M.asked++; chkS.push({ x: Array.from(r.sf), raw: r.raw, sm: r.sm, s: r.s, tgt: tgt[i], qn: qmax }); }
        const p = a[i - 1]; if (i > 0 && p && dirOf(p.phys) && dirOf(p.shown) && Number.isFinite(tgt[i - 1])) { M.jn++; M.jRaw += ((r.raw - p.raw) / qmax) ** 2; M.jAvg += ((r.sm - p.sm) / qmax) ** 2; M.jNet += ((r.shown - p.shown) / qmax) ** 2; M.jTgt += ((tgt[i] - tgt[i - 1]) / qmax) ** 2; } } } });
  const pc = (x: number, n: number) => n ? +(100 * x / n).toFixed(3) : null; const rms = (x: number, n: number) => n ? +(100 * Math.sqrt(x / n)).toFixed(3) : null;
  return { arrows: { frames: A.rows, rightPhysicsOnly: pc(A.physRight, A.rows), rightWithNetwork: pc(A.netRight, A.rows), wrongWayPhysics: pc(A.physWrongWay, A.rows), wrongWayNetwork: pc(A.netWrongWay, A.rows),
      arrowButStopsPhysics: pc(A.physStops, A.rows), arrowButStopsNetwork: pc(A.netStops, A.rows), missedPhysics: pc(A.physMissed, A.rows), missedNetwork: pc(A.netMissed, A.rows), askedFrames: A.asked, hiddenByNetwork: A.hidden, unit: '% of line-frames' },
    smoothing: { frames: M.rows, askedFrames: M.asked, rmsErrorRaw: rms(M.raw, M.rows), rmsError50msAverage: rms(M.avg, M.rows), rmsErrorWithNetwork: rms(M.net, M.rows),
      jitterRaw: rms(M.jRaw, M.jn), jitter50msAverage: rms(M.jAvg, M.jn), jitterWithNetwork: rms(M.jNet, M.jn), jitterOfSettledValue: rms(M.jTgt, M.jn), unit: '% of the line\'s largest flow (error = noise + lag against the settled value)' },
    chkF, chkS, cnt };
}
export async function run(api: any, { appDir }: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks(); await loadEngine(appDir);
  // SET=train: the training circuits instead (to choose a setting without looking at the held-out rows)
  const HELD = /^g(5|7|14|16|21|23)$/; const held0 = proc.env.SET === 'train' ? [...goldenScens().filter(s => !HELD.test(s.id)), ...sampleScens(['s_basic_cyl', 's_regen', 's_meter_out', 's_sequence', 's_pneu_recip'])]
    : [...goldenScens().filter(s => HELD.test(s.id)), ...sampleScens(['s_press'])];
  // and four copies of each with every part value scaled at random (as in training: nn_data.ts JIT, same seed)
  const rj = seeded(808); const held = [...held0]; for (let v = 1; v <= 4; v++) held0.forEach(sc => held.push(jitter(sc, 0.25, rj, '~' + v)));
  const fp = sampleScens(['s_basic_cyl']);
  let seed = 7; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const runs = { held: held.map(sc => record(sc, () => 1 / 60, true)), flowpath: fp.map(sc => record(sc, () => (12 + 8 * rnd()) / 1000, true)) };
  const H = score(runs.held), F = score(runs.flowpath);
  const out = proc.env.CHECKOUT;
  if (out) { // bounded, evenly spaced samples of the held-out rows
    const pick = (a: any[], n: number) => a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.floor(i * a.length / n)]);
    fs.writeFileSync(out, JSON.stringify({ flowdir: { rows: pick(H.chkF, 400), counts: H.cnt }, smooth: { rows: pick(H.chkS, 400) }, circuits: held0.map(s => s.id) })); }
  const strip = (x: any) => ({ arrows: x.arrows, smoothing: x.smoothing });
  return { failed: false, summary: { heldOut: strip(H), flowpathLike: strip(F), circuits: held0.map(s => s.id), variants: held.length } };
}
