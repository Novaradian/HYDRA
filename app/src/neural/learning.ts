// HYDRA 0.8 (Dec 28, "make neurons learnable, each"): every kept network learns while you work, safely.
//  Arrow direction and Number smoothing learn from the run's own physics: what the solver's line flow really did over
//  the next 0.1 s is the right answer for the arrow, and the settled (centred) flow is the right answer for the readout.
//  Value check learns from your answers under its note ("Correct value" / "Was a slip") and from values you keep.
//  PDF part finder learns from your corrections in the import review and on the imported sheet afterwards.
// Safety gate: a learned update is used only if it does at least as well as the weights in use on that network's
// check set (rows it never trains on: the shipped held-out rows plus your own confirmed rows) and the shipped part of
// that set gets no worse; otherwise the update is dropped. The networks never change a solver number (pressure,
// flow, position, PLC value); they only change what is drawn or shown. Learned weights are kept per user with the
// settings store (bounded), with "Reset to shipped" and "Learn while I work" per network.
import { signal } from '@preact/signals';
import { kvGet, kvSet } from '../db';
import * as S from '../store';
import { LIVE, type Mlp } from './mlp';
import { flowdirNet, smoothNet_, deadOf, HIDE_ABOVE } from './lines';
import { specNet, specFeatures, specScore, domainOf, type SpecField } from './specs';
import { CHECKSET } from './checkset';
import { pdfNet, pdfNetOf } from '../pdfimport/partnet';
import { geomOf } from '../designer/geom';
import { fieldsFor } from '../designer/fields';
import { STD, STD_VALVES } from '../symbols';
import { packItems } from '../library/packs';

export type NetId = 'flowdir' | 'smooth' | 'specs' | 'pdfparts';
export const NET_IDS: NetId[] = ['flowdir', 'smooth', 'specs', 'pdfparts'];
/** plain names (the live map, Settings, nn-uses.md) and the Settings key of each network */
export const PLAIN: Record<NetId, { name: string; does: string; set: 'flow' | 'smooth' | 'specs' | 'pdf'; unit: string }> = {
  flowdir: { name: 'Arrow direction', set: 'flow', unit: 'correct arrows', does: 'Hides a flow arrow on a line whose flow is about to stop, so arrows only show where oil or air is really going. It never turns an arrow round.' },
  smooth: { name: 'Number smoothing', set: 'smooth', unit: 'readout error while flow changes', does: 'Keeps the L/min readouts and line colours steady without lagging behind the real flow.' },
  specs: { name: 'Value check', set: 'specs', unit: 'values judged right', does: 'Shows a note under a part value that looks like a unit slip, for example 1000 times too big.' },
  pdfparts: { name: 'PDF part finder', set: 'pdf', unit: 'real parts ranked above other shapes', does: 'When you import a PDF or a screenshot, judges which shapes are real parts and leaves out title blocks, tables, notes and balloons.' },
};
export const netFor = (id: NetId): Mlp | null => { try { return id === 'flowdir' ? flowdirNet() : id === 'smooth' ? smoothNet_() : id === 'specs' ? specNet() : pdfNetAny(); } catch { return null; } };
/** the PDF part network whether or not the import dialog has it switched on */
function pdfNetAny(): Mlp | null { pdfNetOf(); return pdfNet.net ?? null; }

// ---------------------------------------------------------------------------------------------- the trainer ----
/** a float64 copy of a network that can take gradient steps (hidden tanh; output softmax / sigmoid / linear) */
class Trainer {
  sizes: number[]; W: Float64Array[]; B: Float64Array[];
  constructor(readonly m: Mlp, shipped = false) {
    this.sizes = m.sizes(); const L = this.sizes.length - 1;
    this.W = Array.from({ length: L }, (_, l) => Float64Array.from(shipped ? m.shippedWeightsOf(l) : m.weightsOf(l)));
    this.B = Array.from({ length: L }, (_, l) => Float64Array.from(shipped ? m.shippedBiasOf(l) : m.biasOf(l)));
  }
  clone() { const t = Object.create(Trainer.prototype) as Trainer; (t as any).m = this.m; (t as any).bufs = null; t.sizes = this.sizes; t.W = this.W.map(w => Float64Array.from(w)); t.B = this.B.map(b => Float64Array.from(b)); return t; }
  forward(xn: ArrayLike<number>): Float64Array[] {
    const acts: Float64Array[] = [Float64Array.from(xn)]; const nL = this.W.length;
    for (let l = 0; l < nL; l++) { const R = this.sizes[l + 1], C = this.sizes[l], w = this.W[l], b = this.B[l], a = acts[l], o = new Float64Array(R);
      for (let r = 0; r < R; r++) { let s = b[r]; const off = r * C; for (let c = 0; c < C; c++) s += w[off + c] * a[c]; o[r] = l < nL - 1 ? Math.tanh(s) : s; }
      acts.push(o); }
    const y = acts[nL], out = this.m.out;
    if (out === 'softmax') { let mx = -Infinity; for (const v of y) mx = Math.max(mx, v); let z = 0; for (let i = 0; i < y.length; i++) { y[i] = Math.exp(y[i] - mx); z += y[i]; } for (let i = 0; i < y.length; i++) y[i] /= z; }
    else if (out === 'sigmoid') for (let i = 0; i < y.length; i++) y[i] = 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, y[i]))));
    return acts;
  }
  /** output for raw features, or null where the shipped network refuses the input (outside its training range) */
  predict(x: ArrayLike<number>, strict: boolean): Float64Array | null {
    if (strict && !this.m.familiar(x)) return null; const nL = this.W.length; let a: ArrayLike<number> = this.m.norm(x); const bufs = this.bufs || (this.bufs = this.sizes.slice(1).map(n => new Float64Array(n)));
    for (let l = 0; l < nL; l++) { const R = this.sizes[l + 1], C = this.sizes[l], w = this.W[l], b = this.B[l], o = bufs[l];
      for (let r = 0; r < R; r++) { let s = b[r]; const off = r * C; for (let c = 0; c < C; c++) s += w[off + c] * (a as any)[c]; o[r] = l < nL - 1 ? Math.tanh(s) : s; } a = o; }
    const y = Float64Array.from(a as Float64Array); const out = this.m.out;
    if (out === 'softmax') { let mx = -Infinity; for (const v of y) mx = Math.max(mx, v); let z = 0; for (let i = 0; i < y.length; i++) { y[i] = Math.exp(y[i] - mx); z += y[i]; } for (let i = 0; i < y.length; i++) y[i] /= z; }
    else if (out === 'sigmoid') for (let i = 0; i < y.length; i++) y[i] = 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, y[i]))));
    return y;
  }
  private bufs: Float64Array[] | null = null;
  /** one gradient step: softmax + cross-entropy (t = class), sigmoid + cross-entropy (t = 0..1), linear + squared error */
  step(xn: ArrayLike<number>, t: number, w: number, lr: number) {
    const acts = this.forward(xn); const nL = this.W.length; const y = acts[nL]; let delta = Float64Array.from(y);
    if (this.m.out === 'softmax') delta[t] -= 1; else delta[0] = y[0] - t;
    for (let l = nL - 1; l >= 0; l--) { const R = this.sizes[l + 1], C = this.sizes[l], W = this.W[l], b = this.B[l], a = acts[l]; const prev = l > 0 ? new Float64Array(C) : null;
      for (let r = 0; r < R; r++) { const d = Math.max(-5, Math.min(5, delta[r] * w)); if (!d) continue; const off = r * C;
        for (let c = 0; c < C; c++) { if (prev) prev[c] += W[off + c] * d; W[off + c] -= lr * d * a[c]; } b[r] -= lr * d; }
      if (prev) { for (let c = 0; c < C; c++) prev[c] *= 1 - a[c] * a[c]; delta = prev; } }
  }
}

// -------------------------------------------------------------------------------------------- check sets ----
/** one example. flowdir: y = what the line did (0 none, 1 forward, 2 backward), a = [direction physics shows];
 *  smooth: y = settled flow, a = [instantaneous flow, 50 ms average, scale s, line's largest flow];
 *  specs: y = 1 right value / 0 slip; pdfparts: y = 1 real part / 0 not, w = how many candidates it stands for */
export type Row = { x: Float32Array; y: number; a?: number[]; w?: number };
type Fwd = (x: ArrayLike<number>) => Float64Array | null;
type Eval = { total: number; shipped: number; user: number; n: number; ok?: boolean; note?: string };
const b64 = { enc(a: Float32Array) { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return (globalThis as any).btoa ? btoa(s) : (globalThis as any).Buffer.from(u).toString('base64'); },
  dec(s: string) { const g: any = globalThis; let u: Uint8Array; if (g.atob) { const bin = atob(s); u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); } else u = Uint8Array.from(g.Buffer.from(s, 'base64')); return new Float32Array(u.buffer, u.byteOffset, u.byteLength >> 2).slice(); } };
function unpack(d: { f: string; cols: number; nx: number } | undefined): Row[] {
  if (!d) return []; const A = b64.dec(d.f); const out: Row[] = [];
  for (let i = 0; i + d.cols <= A.length; i += d.cols) { const x = A.slice(i, i + d.nx); const rest = Array.from(A.subarray(i + d.nx, i + d.cols)); out.push({ x, y: rest[0], a: rest.slice(1) }); }
  return out;
}
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
/** the value check's shipped rows, made from the library itself: fields whose hash puts them in the check set (never
 *  trained on), and the other fields as rehearsal rows that are mixed into every update so it does not forget them */
let specRows: { check: Row[]; anchors: Row[] } | null = null;
function specShipped() {
  if (specRows) return specRows; const check: Row[] = [], anchors: Row[] = [];
  const refs = [...new Set([...[...STD, ...STD_VALVES].map((x: any) => 'std:' + x.id), ...packItems.value.map((x: any) => 'std:' + x.id)])].sort();
  for (const ref of refs) { let g: any; try { g = geomOf(ref); } catch { continue; } if (!g) continue;
    for (const f of fieldsFor(g)) { if (typeof f.def !== 'number' || !(f.def > 0)) continue;
      const r: SpecField = { qty: String(f.qty), cls: g.cls || '', domain: domainOf(ref, g), def: f.def, min: (f as any).min ?? null, max: (f as any).max ?? null };
      if (specScore(r, f.def) == null) continue; const toC = hash(ref + '|' + f.key) % 2 === 0; const to = toC ? check : anchors;
      if (toC ? check.length >= 8000 : anchors.length >= 8000) continue;
      for (const [k, y] of [[1, 1], [2, 1], [1000, 0], [0.001, 0]] as const) to.push({ x: Float32Array.from(specFeatures(r, f.def * k)), y }); } }
  return specRows = { check, anchors };
}
let shippedCache: Partial<Record<NetId, { rows: Row[]; counts?: { nA: number; nN: number; cN: number } }>> = {};
function shipped(id: NetId) {
  const c = shippedCache[id]; if (c) return c; const cs: any = CHECKSET;
  const v = id === 'flowdir' ? { rows: unpack(cs.flowdir), counts: cs.flowdir?.counts } : id === 'smooth' ? { rows: unpack(cs.smooth) } : id === 'pdfparts' ? { rows: unpack(cs.pdfparts).map(r => ({ ...r, w: r.a?.[0] ?? 1 })) } : { rows: specShipped().check };
  return shippedCache[id] = v;
}

// ----------------------------------------------------------------------------------------- scores per net ----
// flowdir: share of line-frames whose arrow is right (the network is asked only on falling lines; the other frames are
// what physics shows and are counted, not stored)
function evalFlow(f: Fwd, st: NetState): Eval {
  const sh = shipped('flowdir'); const part = (rows: Row[], cnt: { nA: number; nN: number; cN: number }) => {
    let good = 0; for (const r of rows) { const phys = r.a![0]; const p = f(r.x); let shown = phys; if (p && phys) { const want = phys === 1 ? 1 : 2; if (p[0] > HIDE_ABOVE && p[0] > p[want]) shown = 0; } if (shown === r.y) good++; }
    const nA = Math.max(cnt.nA, rows.length); const estA = rows.length ? good / rows.length * nA : 0; return { good: estA + cnt.cN, n: nA + cnt.nN }; };
  const a = part(sh.rows, sh.counts || { nA: sh.rows.length, nN: 0, cN: 0 }), b = part(st.check, st.counts);
  return { total: 100 * (a.good + b.good) / Math.max(1, a.n + b.n), shipped: 100 * a.good / Math.max(1, a.n), user: b.n ? 100 * b.good / b.n : NaN, n: sh.rows.length + st.check.length };
}
// smooth: rms error of what the readout shows against the settled flow, % of the line's largest flow (minus: higher is better)
function smoothShown(r: Row, p: Float64Array | null) { const [raw, sm, s] = r.a!; if (!p) return sm; const lo = Math.min(raw, sm), hi = Math.max(raw, sm); const v = Math.min(hi, Math.max(lo, raw + p[0] * s)); return Math.sign(v) !== Math.sign(sm) || v === 0 ? sm : v; }
function evalSmooth(f: Fwd, st: NetState): Eval {
  const part = (rows: Row[]) => { let e = 0; for (const r of rows) { const v = smoothShown(r, f(r.x)); e += ((v - r.y) / r.a![3]) ** 2; } return { e, n: rows.length }; };
  const a = part(shipped('smooth').rows), b = part(st.check); const rm = (e: number, n: number) => -100 * Math.sqrt(e / Math.max(1, n));
  return { total: rm(a.e + b.e, a.n + b.n), shipped: rm(a.e, a.n), user: b.n ? rm(b.e, b.n) : NaN, n: a.n + b.n };
}
// specs: share of check values judged right (no note on a right value, a note on a slip)
function evalSpecs(f: Fwd, st: NetState): Eval {
  const part = (rows: Row[]) => { let g = 0; for (const r of rows) { const p = f(r.x); const ok = p ? (p[0] >= 0.5 ? 1 : 0) : 1; if (ok === r.y) g++; } return { g, n: rows.length }; };
  const a = part(shipped('specs').rows), b = part(st.check);
  return { total: 100 * (a.g + b.g) / Math.max(1, a.n + b.n), shipped: 100 * a.g / Math.max(1, a.n), user: b.n ? 100 * b.g / b.n : NaN, n: a.n + b.n };
}
// pdfparts: how often a real part scores above a shape that is not a part (weighted AUC, %), the way the import uses
// the score (ranking, and leaving out what scores below the cut-off). A step may also leave out no more real parts
// below the cut-off, and leave out clearly fewer other shapes, than the weights in use.
function evalPdf(f: Fwd, st: NetState): Eval & { dropped: number; othersDropped: number } {
  const cut = pdfNet.cut; type P = { v: number; y: number; w: number };
  const conv = (rows: Row[]) => rows.map(r => { const p = f(r.x); return { v: p ? p[0] : 0.5, y: r.y > 0.5 ? 1 : 0, w: r.w ?? 1, known: !!p }; });
  const auc = (a: P[]) => { const s = [...a].sort((x, y) => x.v - y.v); let wn = 0, wp = 0, acc = 0; let i = 0;
    while (i < s.length) { let j = i, tn = 0, tp = 0; while (j < s.length && s[j].v === s[i].v) { if (s[j].y) tp += s[j].w; else tn += s[j].w; j++; } acc += tp * (wn + 0.5 * tn); wn += tn; wp += tp; i = j; }
    return wp && wn ? 100 * acc / (wp * wn) : NaN; };
  const a = conv(shipped('pdfparts').rows), b = conv(st.check); const all = [...a, ...b];
  let dr = 0, od = 0, on = 0; for (const q of all) { if (q.y) { if (q.known && q.v < cut) dr++; } else { on += q.w; if (q.known && q.v < cut) od += q.w; } }
  const tot = auc(all); return { total: Number.isFinite(tot) ? tot : 100, shipped: Number.isFinite(auc(a)) ? auc(a) : 100, user: auc(b), n: all.length, dropped: dr, othersDropped: on ? 100 * od / on : 0 };
}
type Spec = { lr: number; epochs: number; minBatch: number; maxBatch: number; strict: boolean; guard: number; eval: (f: Fwd, st: NetState) => Eval; target: (r: Row, m: Mlp) => number; anchors?: () => Row[] };
const SPECS: Record<NetId, Spec> = {
  flowdir: { lr: 0.003, epochs: 2, minBatch: 48, maxBatch: 600, strict: true, guard: 0.05, eval: evalFlow, target: r => r.y },
  smooth: { lr: 0.002, epochs: 2, minBatch: 160, maxBatch: 800, strict: true, guard: 0.02, eval: evalSmooth, target: r => Math.max(-3, Math.min(3, (r.y - r.a![0]) / r.a![2])) },
  specs: { lr: 0.004, epochs: 12, minBatch: 1, maxBatch: 200, strict: false, guard: 0, eval: evalSpecs, target: r => r.y, anchors: () => specShipped().anchors },
  pdfparts: { lr: 0.005, epochs: 12, minBatch: 1, maxBatch: 400, strict: true, guard: 0, eval: evalPdf, target: r => r.y },
};

// ------------------------------------------------------------------------------------------ per-net state ----
export type RoundLog = { at: number; n: number; cur: number; cand: number; adopted: boolean; why?: string };
export type NetState = { train: Row[]; check: Row[]; counts: { nA: number; nN: number; cN: number }; learnedFrom: number; adopted: number; rejected: number; rejectedExamples: number;
  lastAt: number; log: RoundLog[]; seen: number; now?: Eval; base?: Eval; ver: number; evVer: number; evAt: number };
const fresh = (): NetState => ({ train: [], check: [], counts: { nA: 0, nN: 0, cN: 0 }, learnedFrom: 0, adopted: 0, rejected: 0, rejectedExamples: 0, lastAt: 0, log: [], seen: 0, ver: 0, evVer: -1, evAt: 0 });
export const NN: Record<NetId, NetState> = { flowdir: fresh(), smooth: fresh(), specs: fresh(), pdfparts: fresh() };
/** bumps whenever something the live map shows changes (learning, a round, a reset) */
export const learnTick = signal(0);
const tick = () => { learnTick.value++; };
const CHECK_CAP = 400, TRAIN_CAP = 2000;
const addCheck = (id: NetId, r: Row) => { if (!learningOn()) return; const st = NN[id]; st.check.push(r); if (st.check.length > CHECK_CAP) st.check.shift(); st.ver++; };
const addTrain = (id: NetId, r: Row) => { if (!learningOn()) return; const st = NN[id]; st.train.push(r); if (st.train.length > TRAIN_CAP) st.train.shift(); st.seen++; };

/** Dec 28 (evening, "need to add on/off toggle for neural network learning"): the one switch for all learning
 *  (Settings › Solver & fluid › Neural networks, and the live map). Off: the networks still run with the weights they have,
 *  but none of them collects an example or changes its weights; on: each learns as its own "Learn while I work" says.
 *  Saved with the settings as solver.nn.learning (absent = on). */
export function learningOn(): boolean { const nn: any = (S.settings.value.solver as any)?.nn || {}; return nn.learning !== false; }
/** turns all learning on or off (saved with the settings) */
export function setLearning(on: boolean) { const sv: any = S.settings.value.solver || {}; S.saveSettings({ ...S.settings.value, solver: { ...sv, nn: { ...(sv.nn || {}), learning: on } } } as any); if (!on) pending.clear(); tick(); }
/** the user's settings for one network: used at all, learning switched on, and learning while they work */
export function learnOn(id: NetId): boolean { const nn: any = (S.settings.value.solver as any)?.nn || {}; const L = nn.learn || {}; return nn.learning !== false && nn[PLAIN[id].set] !== false && L[PLAIN[id].set] !== false; }

// answers of the weights in use and of the shipped weights on each check row are kept (until the weights change), so a
// learning step only has to run the candidate over the check set
type Memo = WeakMap<object, Float64Array | null>;
const memoCur: Partial<Record<NetId, Memo>> = {}, memoBase: Partial<Record<NetId, Memo>> = {};
const memoFwd = (tr: Trainer, strict: boolean, memo: Memo): Fwd => (x: any) => { if (memo.has(x)) return memo.get(x)!; const y = tr.predict(x, strict); memo.set(x, y); return y; };
const dropMemo = (id: NetId) => { delete memoCur[id]; };
/** scores of a network on its check set now: with the weights in use, and with the shipped weights */
export function scores(id: NetId, fresh_ = false): { now: Eval; base: Eval } | null {
  const m = netFor(id); if (!m) return null; const st = NN[id]; const sp = SPECS[id];
  const stale = !st.now || !st.base || (st.evVer !== st.ver && (fresh_ || Date.now() - st.evAt > 1000));
  if (stale && !fresh_) { warm(id); return st.now && st.base ? { now: st.now, base: st.base } : null; }
  // the check rows change every frame while a run teaches the line networks: the map rescores at most once a second
  if (stale) { st.evAt = Date.now();
    st.now = sp.eval(memoFwd(new Trainer(m), sp.strict, memoCur[id] || (memoCur[id] = new WeakMap())), st); st.base = sp.eval(memoFwd(new Trainer(m, true), sp.strict, memoBase[id] || (memoBase[id] = new WeakMap())), st); st.evVer = st.ver; }
  return { now: st.now!, base: st.base! };
}
/** the map and Settings ask for scores while drawing: the answers on the check rows are worked out in slices of about
 *  20 ms (the Value check has ~7000 rows), then the scores are drawn */
const warming = new Set<NetId>();
function warm(id: NetId) {
  if (warming.has(id)) return; warming.add(id); const m = netFor(id); const sp = SPECS[id]; if (!m) { warming.delete(id); return; }
  const cur = new Trainer(m), base = new Trainer(m, true); const mc = memoCur[id] || (memoCur[id] = new WeakMap()), mb = memoBase[id] || (memoBase[id] = new WeakMap());
  const rows = [...shipped(id).rows, ...NN[id].check]; let i = 0;
  const slice = () => { const t0 = Date.now();
    try { while (i < rows.length && Date.now() - t0 < 20) { const x: any = rows[i++].x; if (!mc.has(x)) mc.set(x, cur.predict(x, sp.strict)); if (!mb.has(x)) mb.set(x, base.predict(x, sp.strict)); } } catch { warming.delete(id); return; }
    if (i < rows.length) { setTimeout(slice, 0); return; }
    warming.delete(id); try { scores(id, true); } catch { /* display only */ } tick(); };
  later(slice);
}
let rng = 12345; const rnd = () => { rng = (Math.imul(rng, 1103515245) + 12345) >>> 0; return rng / 4294967296; };
/** one learning round: train a candidate on the new examples, keep it only if the check set says it is at least as good */
export function learnRound(id: NetId, opt: { force?: boolean } = {}): RoundLog | null { const r = prepRound(id, opt); return r ? finishRound(id, r) : null; }
type Prep = { rows: Row[]; cur: Trainer; cand: Trainer; mc: Memo; mn: Memo };
function prepRound(id: NetId, opt: { force?: boolean }): Prep | null {
  const st = NN[id]; const sp = SPECS[id]; const m = netFor(id); if (!m || !learningOn()) return null;
  if (!opt.force && st.train.length < sp.minBatch) return null; if (!st.train.length) return null;
  const rows = st.train.splice(0).slice(-sp.maxBatch); const cur = new Trainer(m); const cand = cur.clone();
  const anchors = sp.anchors ? sp.anchors() : []; const batch: Row[] = [...rows];
  if (anchors.length) for (let k = 0; k < Math.min(anchors.length, Math.max(96, 8 * rows.length)); k++) batch.push(anchors[Math.floor(rnd() * anchors.length)]);
  const xs = batch.map(r => m.norm(r.x));
  for (let e = 0; e < sp.epochs; e++) { const ord = batch.map((_, i) => i); for (let i = ord.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [ord[i], ord[j]] = [ord[j], ord[i]]; }
    for (const i of ord) cand.step(xs[i], sp.target(batch[i], m), batch[i].w ?? 1, sp.lr); }
  return { rows, cur, cand, mc: memoCur[id] || (memoCur[id] = new WeakMap()), mn: new WeakMap() };
}
function finishRound(id: NetId, P: Prep): RoundLog | null {
  const st = NN[id]; const sp = SPECS[id]; const m = netFor(id); if (!m) return null; const { rows, cur, cand, mc, mn } = P;
  if (!learningOn()) { st.train.unshift(...rows); return null; } // switched off meanwhile: nothing changes, the examples wait
  const ec = sp.eval(memoFwd(cur, sp.strict, mc), st), en = sp.eval(memoFwd(cand, sp.strict, mn), st);
  let why = '';
  if (!(en.total >= ec.total - 1e-9)) why = 'worse on the check set';
  else if (!(en.shipped >= ec.shipped - sp.guard - 1e-9)) why = 'worse on the shipped check rows';
  else if (id === 'pdfparts' && (en as any).dropped > (ec as any).dropped) why = 'would leave out more real parts';
  else if (id === 'pdfparts' && (en as any).othersDropped < (ec as any).othersDropped - 2) why = 'would leave out fewer title blocks, tables and notes';
  else if (cand.W.some(w => w.some(v => !Number.isFinite(v)))) why = 'weights not finite';
  const adopted = !why; const log: RoundLog = { at: Date.now(), n: rows.length, cur: ec.total, cand: en.total, adopted, ...(why ? { why } : {}) };
  if (adopted) { m.setWeights(cand.W, cand.B); memoCur[id] = mn; st.learnedFrom += rows.length; st.adopted++; st.lastAt = log.at; st.now = en; st.evVer = st.ver; save(); }
  else { st.rejected++; st.rejectedExamples += rows.length; st.now = ec; st.evVer = st.ver; save(); }
  st.log.push(log); if (st.log.length > 30) st.log.shift(); tick(); return log;
}
const pending = new Map<NetId, number>(); let tokSeq = 0;
function later(f: () => void) { const g: any = globalThis; if (typeof g.requestIdleCallback === 'function') g.requestIdleCallback(f, { timeout: 2000 }); else setTimeout(f, 0); }
/** a round soon, outside the display frame: the candidate is trained, then run over the check set in slices of about
 *  20 ms between which the app keeps working, then kept or dropped (the Value check's check set is large: ~7000 values) */
export function scheduleRound(id: NetId, force = false) {
  if (pending.has(id)) return; const tok = ++tokSeq; pending.set(id, tok); const mine = () => pending.get(id) === tok; const done = () => { if (mine()) pending.delete(id); };
  later(() => { if (!mine()) return; let P: Prep | null = null; try { P = prepRound(id, { force }); } catch (e) { console.warn('learning round failed', id, e); }
    if (!P) { done(); return; } const prep = P;
    const rows = [...shipped(id).rows, ...NN[id].check]; const sp = SPECS[id]; let i = 0;
    const slice = () => { if (!mine()) { NN[id].train.unshift(...prep.rows); return; } const t0 = Date.now(); // flushed meanwhile: its examples wait for the next round
      try { while (i < rows.length && Date.now() - t0 < 20) { const x: any = rows[i++].x; if (!prep.mn.has(x)) prep.mn.set(x, prep.cand.predict(x, sp.strict)); if (!prep.mc.has(x)) prep.mc.set(x, prep.cur.predict(x, sp.strict)); } }
      catch (e) { console.warn('learning round failed', id, e); done(); return; }
      if (i < rows.length) { setTimeout(slice, 0); return; }
      done(); try { finishRound(id, prep); } catch (e) { console.warn('learning round failed', id, e); } };
    slice(); });
}
/** run every round that is waiting now (tests, and the end of a run) */
export function flushLearning(force = true) { for (const id of NET_IDS) { pending.delete(id); if (NN[id].train.length) learnRound(id, { force }); } }
/** true while a learning round waits or runs (tests) */
export const learningBusy = () => pending.size > 0;
/** back to the shipped weights; forgets what it learned (its own confirmed check rows stay) */
export function resetToShipped(id: NetId) { const m = netFor(id); m?.resetShipped(); dropMemo(id); const st = NN[id]; st.train = []; st.learnedFrom = 0; st.adopted = 0; st.rejected = 0; st.rejectedExamples = 0; st.lastAt = 0; st.log = []; st.ver++; if (id === 'specs') confirmed.length = 0; save(); tick(); }
/** for the live map: what each network decided most recently (only kept while the map is open) */
export const recent: Record<NetId, { at: number; what: string; verdict: string; p?: number }[]> = { flowdir: [], smooth: [], specs: [], pdfparts: [] };
export function decided(id: NetId, what: string, verdict: string, p?: number) { if (!LIVE.watch) return; const a = recent[id]; const i = a.findIndex(x => x.what === what); if (i >= 0) a.splice(i, 1); a.unshift({ at: Date.now(), what, verdict, p }); if (a.length > 8) a.pop(); }

// --------------------------------------------------------------------------- lines: learning from the run ----
type LHist = { t: number[]; r: number[]; last: number; qmax: number; pend: { t: number; ff: Float32Array; sf: Float32Array; s: number; raw: number; sm: number; phys: number; askF: boolean; askS: boolean }[] };
/** watches the lines of one run; 0.1 s after a sample the solver's flow says what was right */
export class LineLearn {
  H = new Map<string, LHist>(); k = 0;
  constructor(readonly flow: boolean, readonly smooth: boolean) {}
  /** called for every line every display frame by applyLineNets (after the networks; changes nothing on screen) */
  see(key: string, t: number, raw: number, hyd: boolean, ff: Float64Array, sf: Float64Array, s: number, sm: number, phys: number, askF: boolean, askS: boolean, use = true) {
    if (!learningOn()) { this.H.clear(); return; } // learning switched off during the run: nothing is collected
    let h = this.H.get(key); if (!h) { h = { t: [], r: [], last: -1, qmax: deadOf(hyd) * 10, pend: [] }; this.H.set(key, h); }
    if (h.t.length && t < h.t[h.t.length - 1]) { h.t.length = 0; h.r.length = 0; h.pend.length = 0; h.last = -1; } // a reset
    h.t.push(t); h.r.push(raw); h.qmax = Math.max(h.qmax, Math.abs(raw));
    while (h.t.length > 2 && h.t[0] < t - 0.3) { h.t.shift(); h.r.shift(); }
    if (use && phys !== 0 && t - h.last >= 0.02 && h.pend.length < 30) { h.last = t; h.pend.push({ t, ff: Float32Array.from(ff), sf: Float32Array.from(sf), s, raw, sm, phys: phys > 0 ? 1 : 2, askF, askS }); }
    const dd = deadOf(hyd);
    while (h.pend.length && h.pend[0].t <= t - 0.1 - 1e-9) { const q = h.pend.shift()!; this.answer(h, q, dd); }
  }
  private answer(h: LHist, q: LHist['pend'][0], dd: number) {
    const k = this.k++; const held = k % 4 === 3;
    if (this.flow) { const fut: number[] = []; for (let i = 0; i < h.t.length; i++) if (h.t[i] > q.t + 1e-12 && h.t[i] <= q.t + 0.1 + 1e-9) fut.push(h.r[i]);
      if (fut.length >= 2) { const m = fut.reduce((a, b) => a + b, 0) / fut.length; let y = 0; if (Math.abs(m) >= dd) { const same = fut.filter(v => Math.sign(v) === Math.sign(m)).length; y = same / fut.length >= 5 / 6 - 1e-9 ? (m > 0 ? 1 : 2) : 0; }
        const st = NN.flowdir; const net = flowdirNet();
        if (held) { if (q.askF) addCheck('flowdir', { x: q.ff, y, a: [q.phys] }); if (q.askF) st.counts.nA++; else { st.counts.nN++; if (q.phys === y) st.counts.cN++; } st.ver++; }
        else if (net && net.familiar(q.ff) && (q.askF || k % 10 === 0)) { addTrain('flowdir', { x: q.ff, y, a: [q.phys], w: q.askF ? 1 : 0.3 }); if (NN.flowdir.train.length >= SPECS.flowdir.minBatch) scheduleRound('flowdir'); } } }
    if (this.smooth && q.askS) { let sw = 0, sx = 0; const lo = q.t - 0.075, hi = q.t + 0.075; if (h.t[0] <= lo + 0.02) {
        for (let i = 0; i < h.t.length; i++) if (h.t[i] >= lo && h.t[i] <= hi) { const w = Math.exp(-0.5 * ((h.t[i] - q.t) / 0.025) ** 2); sw += w; sx += w * h.r[i]; }
        if (sw > 0) { const r: Row = { x: q.sf, y: sx / sw, a: [q.raw, q.sm, q.s, h.qmax] };
          if (held) addCheck('smooth', r); else { const net = smoothNet_(); if (net && net.familiar(q.sf)) { addTrain('smooth', r); if (NN.smooth.train.length >= SPECS.smooth.minBatch) scheduleRound('smooth'); } } } } }
  }
}
export function lineLearnFor(flowOn: boolean, smoothOn: boolean): LineLearn | null {
  // the per-network "Learn while I work" decides whether a run watches its lines; the one learning switch is read every
  // frame (LineLearn.see), so switching it on or off takes effect in the running simulation
  const per = (id: NetId) => { const nn: any = (S.settings.value.solver as any)?.nn || {}; return nn[PLAIN[id].set] !== false && nn.learn?.[PLAIN[id].set] !== false; };
  const f = flowOn && per('flowdir'), s = smoothOn && per('smooth'); return f || s ? new LineLearn(f, s) : null;
}
/** the end of a run: what was collected is learned now */
export function runEnded() { for (const id of ['flowdir', 'smooth'] as NetId[]) if (NN[id].train.length >= 16) scheduleRound(id, true); }

// ------------------------------------------------------------------------------- value check: your answers ----
/** values you said are right: no note is shown for them again (even when the network did not change) */
export const confirmed: { cls: string; qty: string; def: number; v: number }[] = [];
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1e-30);
export function isConfirmed(r: SpecField, v: number) { return confirmed.some(c => c.cls === r.cls && c.qty === r.qty && near(c.def, r.def) && near(c.v, v)); }
/** "Correct value" (right = true) or "Was a slip" (right = false) under a value check note. The note goes at once; the
 *  learning step runs just after (it checks the whole value check set, about a second) */
export function specFeedback(r: SpecField, v: number, right: boolean): void {
  const x = Float32Array.from(specFeatures(r, v)); const row: Row = { x, y: right ? 1 : 0 };
  if (right && !isConfirmed(r, v)) { confirmed.push({ cls: r.cls, qty: r.qty, def: r.def, v }); if (confirmed.length > 200) confirmed.shift(); }
  save(); tick(); if (!learnOn('specs')) return;
  addCheck('specs', row); addTrain('specs', row); scheduleRound('specs');
}
/** values kept: a value that differs from the part's default and is still there at the next run start is taken as
 *  right (weakly); a slip you left in is caught by the gate (it makes the shipped check worse, so it is dropped) */
const keptSeen = new Map<string, number>();
export function specsKept(sheet: any) {
  if (!sheet?.components || !learnOn('specs')) return 0; let n = 0;
  for (const c of sheet.components) { let g: any; try { g = geomOf(c.ref); } catch { continue; } if (!g) continue;
    for (const f of fieldsFor(g)) { const v = c.values?.[f.key]; if (typeof v !== 'number' || typeof f.def !== 'number' || !(f.def > 0) || near(v, f.def)) continue;
      const r: SpecField = { qty: String(f.qty), cls: g.cls || '', domain: domainOf(c.ref, g), def: f.def, min: (f as any).min ?? null, max: (f as any).max ?? null };
      if (specScore(r, v) == null) continue; const k = (sheet.id || '') + '|' + c.id + '|' + f.key; const prev = keptSeen.get(k);
      if (prev !== undefined && near(prev, v)) { addTrain('specs', { x: Float32Array.from(specFeatures(r, v)), y: 1, w: 0.5 }); n++; keptSeen.delete(k); } else keptSeen.set(k, v);
      if (keptSeen.size > 500) keptSeen.delete(keptSeen.keys().next().value as string); } }
  if (NN.specs.train.length >= 8) scheduleRound('specs');
  return n;
}

// ------------------------------------------------------------------------- PDF part finder: corrections ----
type ImpItem = { id: string; ref: string; x: number; y: number; rot: number; mirror: boolean; fx: string };
type ImpRec = { sheet: string; at: number; items: ImpItem[]; dropped: { ref: string; x: number; y: number; fx: string }[] };
export const imports: ImpRec[] = [];
const fxRow = (fx: ArrayLike<number> | undefined, y: number): Row | null => fx && fx.length === 40 ? { x: Float32Array.from(fx), y, w: 1 } : null;
const pdfLearnRow = (r: Row | null) => { if (!r) return; addTrain('pdfparts', r); addCheck('pdfparts', r); };
/** the import review's answers, when you press Place: a skipped part was not a part; another part picked from the list
 *  means the first guess was wrong and the picked one right. Parts placed as found are confirmed later, on the sheet:
 *  delete one (not a part), turn or flip it (wrong pose) or keep it (a real part); a part you add where the finder had
 *  left out a matching shape teaches it that the shape was a part. */
export function pdfReview(an: any, choices: any[], out: { sheet: any; shift: number[] }, sheetId: string, apply: (m: number[], x: number, y: number) => number[]) {
  if (!an?.mo?.found) return; const on = learnOn('pdfparts'); const s = an.mo.s || 1; const comps = out.sheet.components || []; let ci = 0; const items: ImpItem[] = [];
  an.mo.found.forEach((f: any, i: number) => { const c = choices[i] || {};
    if (c.skip) { if (on) pdfLearnRow(fxRow(f.fx, 0)); return; }
    const comp = comps[ci++]; if (!comp) return;
    if (c.ref) { if (on) pdfLearnRow(fxRow(f.fx, 0)); return; }
    if (c.pick >= 0 && f.alts?.[c.pick]) { if (on) { pdfLearnRow(fxRow(f.fx, 0)); pdfLearnRow(fxRow(f.alts[c.pick].fx, 1)); } return; }
    if (f.fx) items.push({ id: comp.id, ref: comp.ref, x: comp.x, y: comp.y, rot: comp.rot || 0, mirror: !!comp.mirror, fx: b64.enc(Float32Array.from(f.fx)) }); });
  const dropped = (an.mo.nnDrop || []).filter((c: any) => c.fx).slice(0, 120).map((c: any) => { const o = apply(c.m, 0, 0); return { ref: c.t.ref, x: o[0] / s + (out.shift?.[0] || 0), y: o[1] / s + (out.shift?.[1] || 0), fx: b64.enc(Float32Array.from(c.fx)) }; });
  if (on) { imports.push({ sheet: sheetId, at: Date.now(), items, dropped }); if (imports.length > 5) imports.shift(); }
  save(); if (on && NN.pdfparts.train.length) learnRound('pdfparts');
}
/** compares imported sheets with what you have done to them since (called at a run start, the next import and when the
 *  live map opens); each import is looked at once */
export function pdfCheckSheets(p: any) {
  if (!p?.circuits || !imports.length || !learnOn('pdfparts')) return 0; let n = 0;
  for (let k = imports.length - 1; k >= 0; k--) { const rec = imports[k]; const sh = p.circuits[rec.sheet]; if (!sh) continue; imports.splice(k, 1);
    const byId = new Map<string, any>(sh.components.map((c: any) => [c.id, c])); const known = new Set(rec.items.map(i => i.id));
    for (const it of rec.items) { const c = byId.get(it.id); const fx = b64.dec(it.fx);
      const y = !c || c.ref !== it.ref || (c.rot || 0) !== it.rot || !!c.mirror !== it.mirror ? 0 : 1; pdfLearnRow({ x: fx, y, w: 1 }); n++; }
    const used = new Set<number>();
    for (const c of sh.components) { if (known.has(c.id)) continue; let bi = -1, bd = 8;
      rec.dropped.forEach((d, i) => { if (used.has(i) || d.ref !== c.ref) return; const dd = Math.hypot(d.x - c.x, d.y - c.y); if (dd < bd) { bd = dd; bi = i; } });
      if (bi >= 0) { used.add(bi); pdfLearnRow({ x: b64.dec(rec.dropped[bi].fx), y: 1, w: 1 }); n++; } } }
  if (n && learnOn('pdfparts')) learnRound('pdfparts'); else save(); return n;
}

// ------------------------------------------------------------------------------------------- persistence ----
const KEY = 'hydra.nnLearned.v1';
const sig = (m: Mlp) => m.name + ':' + m.sizes().join('-') + ':' + m.shippedWeightsOf(0).slice(0, 4).join(',');
const packRows = (rows: Row[]) => { if (!rows.length) return null; const nx = rows[0].x.length, na = Math.max(0, ...rows.map(r => r.a?.length || 0)); const cols = nx + 2 + na; const A = new Float32Array(rows.length * cols);
  rows.forEach((r, i) => { A.set(r.x, i * cols); A[i * cols + nx] = r.y; A[i * cols + nx + 1] = r.w ?? 1; (r.a || []).forEach((v, j) => { A[i * cols + nx + 2 + j] = v; }); }); return { f: b64.enc(A), nx, cols, na }; };
const unpackRows = (d: any): Row[] => { if (!d) return []; const A = b64.dec(d.f); const out: Row[] = []; for (let i = 0; i + d.cols <= A.length; i += d.cols) { const r: Row = { x: A.slice(i, i + d.nx), y: A[i + d.nx], w: A[i + d.nx + 1] }; if (d.na) r.a = Array.from(A.subarray(i + d.nx + 2, i + d.cols)); out.push(r); } return out; };
let saveT: any = null;
export function save() { if (saveT) return; saveT = setTimeout(() => { saveT = null; void saveNow(); }, 300); }
export async function saveNow() {
  if (saveT) { clearTimeout(saveT); saveT = null; } if (loading) await loading; const nets: any = {};
  for (const id of NET_IDS) { const m = netFor(id); const st = NN[id]; if (!m) continue;
    nets[id] = { sig: sig(m), learned: m.learned, W: m.learned ? m.sizes().slice(1).map((_, l) => b64.enc(Float32Array.from(m.weightsOf(l)))) : null, B: m.learned ? m.sizes().slice(1).map((_, l) => b64.enc(Float32Array.from(m.biasOf(l)))) : null,
      learnedFrom: st.learnedFrom, adopted: st.adopted, rejected: st.rejected, rejectedExamples: st.rejectedExamples, lastAt: st.lastAt, log: st.log.slice(-10), counts: st.counts, check: packRows(st.check) }; }
  await kvSet(KEY, { v: 1, nets, confirmed: confirmed.slice(-200), imports: imports.map(r => ({ ...r, items: r.items.slice(0, 80) })) });
}
let loading: Promise<void> | null = null;
/** reads what was learned (once at start; tests call it again to act as a restart) */
export function loadLearned(again = false): Promise<void> {
  if (loading && !again) return loading;
  return loading = (async () => {
    const d: any = await kvGet(KEY, null); for (const id of NET_IDS) { NN[id] = fresh(); netFor(id)?.resetShipped(); dropMemo(id); } confirmed.length = 0; imports.length = 0;
    if (!d || d.v !== 1) { tick(); return; }
    for (const id of NET_IDS) { const e = d.nets?.[id]; const m = netFor(id); if (!e || !m || e.sig !== sig(m)) continue; const st = NN[id];
      try { if (e.learned && e.W && e.B) m.setWeights(e.W.map((s: string) => b64.dec(s)), e.B.map((s: string) => b64.dec(s))); } catch { m.resetShipped(); continue; }
      Object.assign(st, { learnedFrom: e.learnedFrom | 0, adopted: e.adopted | 0, rejected: e.rejected | 0, rejectedExamples: e.rejectedExamples | 0, lastAt: +e.lastAt || 0, log: e.log || [], counts: e.counts || st.counts, check: unpackRows(e.check) }); st.ver++; }
    (d.confirmed || []).forEach((c: any) => confirmed.push(c)); (d.imports || []).forEach((r: any) => imports.push(r)); tick();
  })();
}
/** loads what was learned the first time a network is used (a run start, the live map, a value note, an import), when
 *  the app's store is open */
export function ensureLearned() { if (!loading) void loadLearned(); return loading!; }
