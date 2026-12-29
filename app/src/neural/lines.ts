// HYDRA 0.8 neural networks on the lines of a running simulation (display only: nothing here goes back into a solver).
//  - flow direction ("flowdir"): from what a line shows now and over the last frames, it predicts the direction the
//    line will keep over the next 0.1 s (forward, backward or none). It may only hide an arrow that the physics shows,
//    never turn one round: when it is confident the flow is about to stop or reverse, the arrow is held back.
//  - readout smoothing ("smooth"): estimates the flow a 25 ms centred average would show (that needs the future, so a
//    plain filter lags); the readout and the arrow speed use it in place of the 50 ms running average.
// The same functions build the training rows (tests/sim08/nn_data.ts), so app and training see identical inputs.
// Dec 28: both learn from the run itself while you work (neural/learning.ts LineLearn): 0.1 s after a frame the
// solver's own line flow says which way the line really went and what the settled flow was.
import { Mlp, LIVE } from './mlp';
import type { LineLearn } from './learning';
import { NETS } from './weights';

export const FLOW_F = 14, SMOOTH_F = 18, HIST = 8;
/** Dec 28 fix: the arrow network holds an arrow back only when it is at least this sure the flow stops. With the Dec 28
 *  guards (asked only while the flow falls two frames running) the trained 0.6 hid more arrows wrongly than rightly
 *  (held-out falling frames: 85.8 % right against 87.3 % for physics alone); 0.8, chosen on the training circuits
 *  (92.0 → 94.0 %), gives 88.3 % on the held-out ones. */
export const HIDE_ABOVE = 0.8;
/** Dec 28 (evening): the networks look only at a line whose real flow has run without a gap, and that has kept its state, for
 *  STEADY s; an arrow held back stays held back at most HOLD_MAX s while the physics still shows the line */
export const STEADY = 0.3, HOLD_MAX = 0.12;
const RHO0 = 1.185;
export const deadOf = (hyd: boolean) => hyd ? 0.05 / 60000 : RHO0 * 1 / 60000;
type Hist = { raw: number[]; dt: number[]; sm: number[]; sign: number; tFlip: number; pPrev: number };
export type LineCtx = { key: string; nn: number; hyd: boolean; raw: number; sm: number; dtm: number; deadA: boolean; deadB: boolean; volShare: number; sto: number; p: number; h: Hist };

let flowNet: Mlp | null | undefined, smoothNet: Mlp | null | undefined;
const net = (k: 'flowdir' | 'smooth') => { try { return NETS[k] ? new Mlp(NETS[k] as any) : null; } catch { return null; } };
export function flowdirNet() { if (flowNet === undefined) flowNet = net('flowdir'); return flowNet; }
export function smoothNet_() { if (smoothNet === undefined) smoothNet = net('smooth'); return smoothNet; }

/** inputs of the flow-direction network for one line (qs = this frame's largest shown flow of the same medium) */
export function flowFeatures(c: LineCtx, qs: number, out = new Float64Array(FLOW_F)) {
  const d = deadOf(c.hyd), h = c.h, n = h.sm.length;
  out[0] = c.sm / qs; out[1] = c.raw / qs; out[2] = Math.sign(c.sm) * Math.log10(1 + Math.abs(c.sm) / d); out[3] = (c.raw - c.sm) / qs;
  out[4] = (n >= 1 ? h.sm[n - 1] : c.sm) / qs; out[5] = (n >= 2 ? h.sm[n - 2] : c.sm) / qs; out[6] = Math.log10(Math.min(10, h.tFlip) + 1e-3);
  out[7] = Math.tanh(c.sto / qs); out[8] = Math.tanh((c.p - h.pPrev) / Math.max(c.dtm, 1e-4) / (c.hyd ? 1e8 : 1e6)); out[9] = Math.log10(Math.max(c.p, 0) / 1e5 + 1);
  out[10] = c.deadA ? 1 : 0; out[11] = c.deadB ? 1 : 0; out[12] = c.hyd ? 1 : 0; out[13] = c.volShare;
  return out;
}
/** inputs of the smoothing network: the last 8 raw flows and frame times, scaled by the largest of them */
export function smoothFeatures(c: LineCtx, out = new Float64Array(SMOOTH_F)) {
  const h = c.h, d = deadOf(c.hyd); const xs = [c.raw, ...h.raw.slice(-(HIST - 1)).reverse()], ts = [c.dtm, ...h.dt.slice(-(HIST - 1)).reverse()];
  while (xs.length < HIST) xs.push(xs[xs.length - 1]); while (ts.length < HIST) ts.push(ts[ts.length - 1] || 1 / 60);
  let s = d; for (const x of xs) s = Math.max(s, Math.abs(x));
  for (let k = 0; k < HIST; k++) { out[k] = xs[k] / s; out[HIST + k] = Math.log2(Math.max(1e-4, ts[k]) * 60); }
  out[16] = c.sm / s; out[17] = c.hyd ? 1 : 0;
  return { x: out, s };
}

export type LineTap = (rows: { key: string; t: number; flow: Float64Array; smooth: Float64Array; s: number; raw: number; sm: number; shown: number; hyd: boolean }[]) => void;
export type LineNN = { flow: boolean; smooth: boolean; tap?: LineTap; learn?: LineLearn | null; stats: { hidden: number; shown: number; refused: number; ms: number } };
/** for the live map: what the two networks decided on each line lately (only while the map is open) */
export const LINE_LIVE = new Map<string, { t: number; raw: number; sm: number; shown: number; hideP: number; hid: boolean; asked: boolean; smoothed: boolean; hyd: boolean }>();

/** called by Sim.measure() after the line flows are known. raw = tree solution, sm = 50 ms average, nq = what the
 *  screen shows (changed in place when the networks are on). */
export function applyLineNets(s: any, raw: Map<string, number>, sm: Map<string, number>, nq: Map<string, number>, dtm: number, deg: Map<string, number>) {
  const o: LineNN = s.nnLines; if (!o || !(dtm > 0)) return;
  const f = s.f; const t0 = (globalThis as any).performance?.now?.() ?? Date.now();
  const H: Map<string, Hist> = s.nnHist || (s.nnHist = new Map());
  // volume of each net held in its lines, for the share of one line
  if (!s.nnVol) { const v = new Float64Array(s.n); f.pipeEnds.forEach((_: any, key: string) => { const nn = f.pipeNode.get(key); v[nn] += f.pipeVol?.get(key) ?? 0; }); s.nnVol = v; }
  const sto: Float64Array = s.storageRate(); let qsH = deadOf(true) * 10, qsP = deadOf(false) * 10;
  sm.forEach((v, key) => { const nn = f.pipeNode.get(key); if (s.hyd[nn]) qsH = Math.max(qsH, Math.abs(v)); else qsP = Math.max(qsP, Math.abs(v)); });
  const fn = o.flow ? flowdirNet() : null, sn = o.smooth ? smoothNet_() : null; const rows: any[] = [];
  // time budget: on a very large sheet the networks look at a share of the lines each frame (round robin, at most about
  // 3 ms a frame); the other lines reuse their last answer, so the screen stays smooth
  const B = o as any; B.frame = (B.frame || 0) + 1; const per = B.perLine || 0.03; const cap = Math.max(40, Math.floor(3 / per));
  const stride = sm.size > cap ? Math.ceil(sm.size / cap) : 1; let li = -1, evals = 0; const te0 = (globalThis as any).performance?.now?.() ?? Date.now();
  sm.forEach((smv, key) => { li++;
    const nn = f.pipeNode.get(key); const hyd = !!s.hyd[nn]; const ends = f.pipeEnds.get(key) || [];
    let h = H.get(key); if (!h) { h = { raw: [], dt: [], sm: [], sign: Math.sign(smv), tFlip: 0, pPrev: s.p[nn] }; H.set(key, h); }
    const c: LineCtx = { key, nn, hyd, raw: raw.get(key) ?? 0, sm: smv, dtm, deadA: (deg.get(ends[0]) || 0) <= 1, deadB: (deg.get(ends[1]) || 0) <= 1,
      volShare: (f.pipeVol?.get(key) ?? 0) / Math.max(1e-12, s.nnVol[nn]), sto: sto[nn] || 0, p: s.p[nn], h };
    const qs = hyd ? qsH : qsP; const ff = flowFeatures(c, qs); const sf = smoothFeatures(c);
    const shownPhys = nq.get(key) ?? 0;
    // Dec 28 fix: a line the open-path rule hides (shownPhys 0) stays hidden and the networks are not asked about it
    const hh = h as any; const live = shownPhys !== 0; const ev = live && (stride === 1 || li % stride === B.frame % stride || !hh.wasLive); if (ev) evals++; hh.wasLive = live;
    let shown = shownPhys;
    // smoothing: its answer stands only between the instantaneous flow and the 50 ms average, in the physics' direction
    // (Dec 28 fix: with uneven frame times it read up to 60 % off, e.g. 36.6 L/min on a 23.2 L/min pump line)
    // 0.8 speed: only asked while the instantaneous flow and the average differ (in steady flow its answer is the flow itself)
    // Dec 28 (evening) fix, "still minor jitter": the networks are asked only about a line whose real flow has run without
    // a gap for STEADY s and that has kept its state that long. On a pulsing line (a valve chattering, flow dropping to
    // zero and back every few frames) the arrow network saw "falling" every pulse and hid and showed the arrow many times a
    // second, and the smoothing network followed the pulses; there the line shows its averaged flow, as the physics rule has it.
    const Ls = s.lineSt?.get(key); const steady = !Ls || (s.t - Ls.gap >= STEADY && s.t - Ls.tc >= STEADY);
    const moving = steady && Math.abs(c.raw - smv) > 0.005 * Math.abs(smv) + 0.1 * deadOf(hyd);
    if (sn && live && moving) { if (ev) sn.tag = key; const y = ev ? sn.run(sf.x) : hh.ys; if (ev) hh.ys = y; if (y) { const lo = Math.min(c.raw, smv), hi = Math.max(c.raw, smv); const v = Math.min(hi, Math.max(lo, c.raw + y[0] * sf.s)); shown = Math.sign(v) !== Math.sign(shownPhys) || v === 0 ? shownPhys : v; } }
    // flow direction: it may hide an arrow only while the flow is really falling (two frames in a row), so steady flow never flickers
    const falling = h.sm.length >= 2 && Math.abs(smv) < 0.98 * Math.abs(h.sm[h.sm.length - 1]) && Math.abs(h.sm[h.sm.length - 1]) < 0.98 * Math.abs(h.sm[h.sm.length - 2]);
    let hideP = -1, hid = false; const smoothed = shown !== shownPhys;
    // an arrow the network held back stays held back until the physics turns the line off (one change on the screen, not a
    // blink); if the physics still shows the line HOLD_MAX s later the network was wrong: the arrow comes back and the
    // network is not asked about that line for the next second
    if (!live) hh.hidT = undefined;
    else if (hh.hidT != null) { if (s.t - hh.hidT < HOLD_MAX) { shown = 0; hid = true; } else if (s.t - hh.hidT >= HOLD_MAX + 1) hh.hidT = undefined; }
    if (!hid && hh.hidT == null && fn && live && falling && steady && shown !== 0) { if (ev) fn.tag = key; const y = ev ? fn.run(ff) : hh.yf; if (ev) hh.yf = y; // classes: 0 none, 1 forward (+), 2 backward (−)
      if (!y) o.stats.refused++; else { const want = shown > 0 ? 1 : 2; hideP = y[0]; if (y[0] > HIDE_ABOVE && y[0] > y[want]) { shown = 0; hid = true; hh.hidT = s.t; o.stats.hidden++; } else o.stats.shown++; } }
    if (LIVE.watch && live) { LINE_LIVE.set(key, { t: s.t, raw: c.raw, sm: smv, shown, hideP, hid, asked: hideP >= 0, smoothed, hyd }); if (LINE_LIVE.size > 400) LINE_LIVE.delete(LINE_LIVE.keys().next().value as string); }
    // learning from the run (after the networks answered; nothing here changes what is shown)
    // (only steady lines give examples: the networks are asked only about those)
    if (o.learn) o.learn.see(key, s.t, c.raw, hyd, ff, sf.x, sf.s, smv, shownPhys, live && falling && steady, live && moving, steady);
    if (o.flow || o.smooth) nq.set(key, shown);
    if (o.tap) rows.push({ key, t: s.t, flow: Float64Array.from(ff), smooth: Float64Array.from(sf.x), s: sf.s, raw: c.raw, sm: smv, shown: shownPhys, hyd });
    // history for the next frame
    const sg = Math.sign(smv); if (sg !== h.sign && sg !== 0) { h.sign = sg; h.tFlip = 0; } else h.tFlip += dtm;
    h.raw.push(c.raw); h.dt.push(dtm); h.sm.push(smv); if (h.raw.length > HIST) { h.raw.shift(); h.dt.shift(); } if (h.sm.length > 2) h.sm.shift(); h.pPrev = s.p[nn];
  });
  if (o.tap) o.tap(rows);
  if (evals) { const d = (((globalThis as any).performance?.now?.() ?? Date.now()) - te0) / evals; B.perLine = 0.9 * per + 0.1 * Math.max(0.002, d); }
  o.stats.ms += ((globalThis as any).performance?.now?.() ?? Date.now()) - t0;
}
