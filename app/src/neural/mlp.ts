// HYDRA 0.8 neural networks: inference for the small dense networks trained offline (tools/neural).
// Weights ship as int8 with one scale per row; hidden layers are tanh. Inputs outside the range seen in
// training (by more than 25 % of that range) make a network answer null, so callers fall back to the plain rules.
export type NetDoc = { name: string; version: string; out: 'softmax' | 'sigmoid' | 'linear'; mean: number[]; std: number[]; lo: number[]; hi: number[];
  layers: { rows: number; cols: number; q: string; scale: number[]; b: number[] }[]; nodes: number; weights: number; meta?: any };

function b64i8(s: string): Int8Array {
  const g: any = globalThis as any;
  if (typeof g.atob === 'function') { const bin = g.atob(s); const a = new Int8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = (bin.charCodeAt(i) << 24) >> 24; return a; }
  const B = g.Buffer; const u = B.from(s, 'base64'); return new Int8Array(u.buffer, u.byteOffset, u.length).slice();
}

/** the live neural-network view (neural/View.tsx) switches this on while it is open: every run then keeps its normalized
 *  inputs and each layer's outputs, by network and by what it was run for (a line, a part field …). Display only. */
export const LIVE = { watch: false, last: new Map<string, { net: string; tag: string; x: Float32Array; acts: Float32Array[]; t: number; n: number }>(), runs: 0 };
export class Mlp {
  /** what the next run is for (set by the caller, e.g. the line key); shown by the live view */
  tag = '';
  readonly name: string; readonly nIn: number; readonly nOut: number; readonly nodes: number; readonly weights: number; readonly out: NetDoc['out'];
  private W: Float32Array[] = []; private B: Float32Array[] = []; private R: number[] = []; private C: number[] = [];
  private mean: Float64Array; private istd: Float64Array; private lo: Float64Array; private hi: Float64Array; private buf: Float32Array[] = []; private xin: Float32Array | null = null;
  /** answers given and answers refused because an input was outside the training range */
  calls = 0; refused = 0;
  /** Dec 28: true while the network runs weights it learned in use (neural/learning.ts); the shipped ones are kept */
  learned = false; private W0: Float32Array[] = []; private B0: Float32Array[] = [];
  constructor(d: NetDoc) {
    this.name = d.name; this.out = d.out; this.nodes = d.nodes; this.weights = d.weights;
    this.mean = Float64Array.from(d.mean); this.istd = Float64Array.from(d.std, s => 1 / (s || 1)); this.lo = Float64Array.from(d.lo); this.hi = Float64Array.from(d.hi);
    for (const L of d.layers) { const q = b64i8(L.q); const w = new Float32Array(L.rows * L.cols); for (let r = 0; r < L.rows; r++) { const s = L.scale[r]; for (let c = 0; c < L.cols; c++) w[r * L.cols + c] = q[r * L.cols + c] * s; }
      this.W.push(w); this.B.push(Float32Array.from(L.b)); this.R.push(L.rows); this.C.push(L.cols); this.buf.push(new Float32Array(L.rows)); }
    this.nIn = this.C[0]; this.nOut = this.R[this.R.length - 1];
    this.W0 = this.W.map(w => Float32Array.from(w)); this.B0 = this.B.map(b => Float32Array.from(b));
  }
  /** use learned weights (same layer sizes); only neural/learning.ts calls this, after its check set accepted them */
  setWeights(W: ArrayLike<number>[], B: ArrayLike<number>[]) {
    if (W.length !== this.W.length || W.some((w, l) => w.length !== this.W[l].length) || B.some((b, l) => b.length !== this.B[l].length)) throw new Error('weights do not fit ' + this.name);
    W.forEach((w, l) => this.W[l].set(w)); B.forEach((b, l) => this.B[l].set(b)); this.learned = true;
  }
  /** back to the weights this build shipped with */
  resetShipped() { this.W0.forEach((w, l) => this.W[l].set(w)); this.B0.forEach((b, l) => this.B[l].set(b)); this.learned = false; }
  shippedWeightsOf(l: number): Float32Array { return this.W0[l]; }
  shippedBiasOf(l: number): Float32Array { return this.B0[l]; }
  /** layer sizes, inputs first: [nIn, hidden …, nOut] */
  sizes(): number[] { return [this.nIn, ...this.R]; }
  /** weights of layer l (rows = its neurons, cols = the layer before), row-major; and its biases */
  weightsOf(l: number): Float32Array { return this.W[l]; }
  biasOf(l: number): Float32Array { return this.B[l]; }
  /** inputs normalised the way the network sees them */
  norm(x: ArrayLike<number>): Float32Array { return Float32Array.from({ length: this.nIn }, (_, i) => (x[i] - this.mean[i]) * this.istd[i]); }
  /** true when every input lies inside the training range (with a 25 % margin) */
  familiar(x: ArrayLike<number>): boolean {
    for (let i = 0; i < this.nIn; i++) { const v = x[i]; const span = Math.max(1e-9, this.hi[i] - this.lo[i]); if (!(v >= this.lo[i] - 0.25 * span && v <= this.hi[i] + 0.25 * span)) return false; }
    return true;
  }
  /** network output (probabilities for softmax / sigmoid); null for an unfamiliar input when `strict` */
  run(x: ArrayLike<number>, strict = true): Float32Array | null {
    this.calls++;
    if (strict && !this.familiar(x)) { this.refused++; return null; }
    // 0.8 speed: the normalised inputs go into a buffer kept with the network (same float32 values as before, no allocation)
    const xin = this.xin || (this.xin = new Float32Array(this.nIn)); for (let i = 0; i < this.nIn; i++) xin[i] = (x[i] - this.mean[i]) * this.istd[i];
    let h: ArrayLike<number> = xin;
    const nL = this.W.length;
    for (let l = 0; l < nL; l++) { const W = this.W[l], B = this.B[l], R = this.R[l], C = this.C[l], o = this.buf[l];
      for (let r = 0; r < R; r++) { let s = B[r]; const off = r * C; for (let c = 0; c < C; c++) s += W[off + c] * (h as any)[c]; o[r] = l < nL - 1 ? Math.tanh(s) : s; }
      h = o; }
    const y = Float32Array.from(h as Float32Array);
    const keep = LIVE.watch ? [Float32Array.from(xin), ...this.buf.map(b => Float32Array.from(b))] : null;
    if (this.out === 'softmax') { let m = -Infinity; for (const v of y) m = Math.max(m, v); let z = 0; for (let i = 0; i < y.length; i++) { y[i] = Math.exp(y[i] - m); z += y[i]; } for (let i = 0; i < y.length; i++) y[i] /= z; }
    else if (this.out === 'sigmoid') for (let i = 0; i < y.length; i++) y[i] = 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, y[i]))));
    if (keep) { keep[keep.length - 1] = Float32Array.from(y); LIVE.runs++; const k = this.name + '|' + this.tag; const o = LIVE.last.get(k);
      LIVE.last.set(k, { net: this.name, tag: this.tag, x: keep[0], acts: keep.slice(1), t: Date.now(), n: (o?.n || 0) + 1 });
      if (LIVE.last.size > 600) LIVE.last.delete(LIVE.last.keys().next().value as string); }
    return y;
  }
}
