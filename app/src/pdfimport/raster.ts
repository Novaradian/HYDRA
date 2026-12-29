// Screenshot / picture import: turns a picture of a circuit (a screenshot pasted from the clipboard, a PNG or JPG) into
// the same line form a PDF page is read into (vec.ts), so the same matcher, part network and line tracer build the
// circuit. Everything runs on this PC.
//   1. ink: pixels that differ clearly from the background colour (light or dark theme, coloured lines)
//   2. specks (grid dots, noise) are dropped; small blobs lined up in rows are words: kept as word boxes, not lines
//   3. thick parts of the ink (arrow heads, junction dots) become filled shapes
//   4. the rest is thinned to one pixel and traced into chains between ends and crossings
//   5. chains become straight pieces (corners kept), circles and arcs; near-level lines are levelled, and short pieces
//      in a row become dashed lines
// A picture has no text the program can read, so tags and part names are not taken over (the words still tell the
// matcher where tables and title blocks are).
import type { Vec, Path, Txt } from './vec';
import { bbOf } from './vec';

export type Img = { width: number; height: number; data: Uint8ClampedArray | Uint8Array };
export type RasterOpts = { mmPerPx?: number; maxSide?: number };
export type RasterInfo = { w: number; h: number; scale: number; bgDark: boolean; strokePx: number; thr: number; words: number; chains: number; filled: number; ms: number };

export function rasterToVec(img0: Img, o: RasterOpts = {}): { v: Vec; info: RasterInfo } {
  const T0 = Date.now();
  // very large pictures are halved first (a 4K screenshot gains nothing over 2K here)
  let img = img0; let down = 1; const maxSide = o.maxSide ?? 2400;
  while (Math.max(img.width, img.height) > maxSide) { img = half(img); down *= 2; }
  const W = img.width, H = img.height, N = W * H, d = img.data;
  // ---- 1. background colour and ink ----
  const hist = new Map<number, number>();
  for (let i = 0; i < N; i += 7) { const k = ((d[i * 4] >> 4) << 8) | ((d[i * 4 + 1] >> 4) << 4) | (d[i * 4 + 2] >> 4); hist.set(k, (hist.get(k) || 0) + 1); }
  let bk = 0, bn = -1; hist.forEach((n, k) => { if (n > bn) { bn = n; bk = k; } });
  const bg = [((bk >> 8) & 15) * 16 + 8, ((bk >> 4) & 15) * 16 + 8, (bk & 15) * 16 + 8];
  const bgDark = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2] < 128;
  const dist = new Float32Array(N); const dh = new Uint32Array(256);
  for (let i = 0; i < N; i++) { const a = d[i * 4 + 3] ?? 255; const r = d[i * 4] * a / 255 + (bgDark ? 0 : 255) * (1 - a / 255), g = d[i * 4 + 1] * a / 255 + (bgDark ? 0 : 255) * (1 - a / 255), b = d[i * 4 + 2] * a / 255 + (bgDark ? 0 : 255) * (1 - a / 255);
    const x = Math.sqrt(((r - bg[0]) ** 2 + (g - bg[1]) ** 2 + (b - bg[2]) ** 2) / 3); dist[i] = x; dh[Math.min(255, x | 0)]++; }
  // threshold: Otsu between background and ink, never below 40 (faint grids and anti-aliasing stay out)
  // thin anti-aliased lines put half their colour on each of two pixels, so the cut sits at half the typical ink
  // strength when that is lower than Otsu's split
  let inkN = 0; for (let i = 64; i < 256; i++) inkN += dh[i];
  let acc = 0, p90 = 255; for (let i = 255; i >= 64; i--) { acc += dh[i]; if (acc >= inkN * 0.5) { p90 = i; break; } }
  const ot = otsu(dh, 8); const thr = Math.max(40, Math.min(ot, p90 * 0.45));
  let ink = new Uint8Array(N); for (let i = 0; i < N; i++) ink[i] = dist[i] >= thr ? 1 : 0;
  // ---- 2. connected pieces: specks out, words aside ----
  const { lab, comps } = components(ink, W, H);
  const sw0 = strokeWidth(ink, W, H);
  const speck = Math.max(4, Math.round(sw0 * sw0 * 1.5));
  const small = comps.filter(c => c.n >= speck && c.h <= Math.max(6, H * 0.03) && c.w <= Math.max(6, H * 0.04) && c.w * c.h < 900 * (1 + sw0));
  const words = wordsOf(small, sw0);
  const isWord = new Uint8Array(comps.length + 1); words.forEach(w => w.ids.forEach(id => isWord[id] = 1));
  // a lone letter (a port letter next to a valve): small, standing free, and not a thin dash
  const glyphMax = 8 / ((o.mmPerPx ?? 0.25) * down), glyphMin = Math.max(3, 2 * sw0 + 1);
  for (const c of small) if (!isWord[c.id] && Math.max(c.w, c.h) <= glyphMax && Math.min(c.w, c.h) >= glyphMin && c.h >= 0.8 * c.w && c.n < 0.72 * c.w * c.h) { isWord[c.id] = 1; words.push({ ids: [c.id], x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, lone: true }); }
  for (let i = 0; i < N; i++) { const l = lab[i]; if (!l) continue; const c = comps[l - 1]; if (c.n < speck || isWord[l]) ink[i] = 0; }
  // ---- 3. thick parts → filled shapes ----
  const dt = distT(ink, W, H); const sw = Math.max(1, strokeWidth(ink, W, H));
  const thick = new Uint8Array(N); const lim = sw * 0.5 + 1.6;
  for (let i = 0; i < N; i++) if (dt[i] > lim) thick[i] = 1;
  const grown = dilate(thick, W, H, Math.ceil(lim)); for (let i = 0; i < N; i++) grown[i] &= ink[i];
  const fc = components(grown, W, H); const filled: number[][][] = [];
  for (const c of fc.comps) { if (c.n < Math.max(14, sw * sw * 6)) continue;
    // a long low blob is a line of text run together by softening (a blurred screenshot), not an arrow head or a dot
    // and a solid blob standing free (its ink touches no line) is a letter or a word, too: arrow heads and dots sit on lines
    let par: any = null; for (let y = c.y0; y <= c.y1 && !par; y++) for (let x = c.x0; x <= c.x1; x++) if (fc.lab[y * W + x] === c.id) { par = comps[lab[y * W + x] - 1]; break; }
    const free = par && par.w <= c.w + 2 * sw + 2 && par.h <= c.h + 2 * sw + 2 && Math.max(c.w, c.h) <= glyphMax * 2.5;
    if (free || Math.min(c.w, c.h) <= glyphMax * 0.6 && Math.max(c.w, c.h) > 2.6 * Math.min(c.w, c.h)) { words.push({ ids: Array(Math.max(2, Math.round(c.w / Math.max(3, c.h * 0.6)))).fill(-1), x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 });
      for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (fc.lab[y * W + x] === c.id) ink[y * W + x] = 0; continue; } let core = 0; for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (fc.lab[y * W + x] === c.id && thick[y * W + x]) core++; if (core < 4) continue; const pts: number[][] = []; for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (fc.lab[y * W + x] === c.id) pts.push([x + 0.5, y + 0.5]);
    filled.push(hull(pts)); for (const [x, y] of pts) ink[(y - 0.5) * W + (x - 0.5)] = 0; }
  // ---- 4. level and upright lines straight from the pixel runs (exact ends, no thinning wobble at corners) ----
  const hvL = hvLines(ink, W, H, sw);
  // ---- 5. thin and trace what is left (sloping lines, curves, springs) ----
  ink = thin(ink, W, H);
  const chains = trace(ink, W, H, sw).filter(ch => len(ch) >= Math.max(3, 2 * sw));
  // ---- 6. chains → paths ----
  const k = o.mmPerPx ?? 0.25; const K = k * down;
  const paths: Path[] = [];
  const mm = (p: number[]) => [p[0] * K, p[1] * K];
  const pieces: { a: number[]; b: number[] }[] = [];
  const arcs: Arc[] = [];
  for (const ch of chains) {
    const c = circleFit(ch, sw);
    if (c) { const n = 48; paths.push({ pts: Array.from({ length: n }, (_, i) => mm([c.cx + c.r * Math.cos(2 * Math.PI * i / n), c.cy + c.r * Math.sin(2 * Math.PI * i / n)])), closed: true, curved: true, stroke: true, fill: false, w: sw * K, dash: false }); continue; }
    const arc = arcFit(ch, sw);
    if (arc) { arcs.push(arc); continue; }
    const s = dp(ch, Math.max(0.9, sw * 0.45)); for (let i = 1; i < s.length; i++) pieces.push({ a: s[i - 1], b: s[i] });
  }
  // arcs of one circle (a circle cut by the lines that meet it, a gauge needle, a pump shaft) become the whole circle
  const circle = (cx: number, cy: number, r: number): Path => { const n = 48; return { pts: Array.from({ length: n }, (_, i) => mm([cx + r * Math.cos(2 * Math.PI * i / n), cy + r * Math.sin(2 * Math.PI * i / n)])), closed: true, curved: true, stroke: true, fill: false, w: sw * K, dash: false }; };
  const usedArc = new Set<Arc>(); const dropped = new Set<any>();
  for (const a of arcs) { if (usedArc.has(a)) continue;
    let grp = arcs.filter(b => !usedArc.has(b) && Math.hypot(b.cx - a.cx, b.cy - a.cy) <= Math.max(3, 0.25 * a.r) && Math.abs(b.r - a.r) <= Math.max(2.5, 0.2 * a.r));
    // one circle through all their points, then keep the arcs that lie on it
    let fit = kasa(grp.flatMap(g => g.ch)); if (!fit) continue;
    grp = grp.filter(g => g.ch.every(p => Math.abs(Math.hypot(p[0] - fit!.cx, p[1] - fit!.cy) - fit!.r) <= Math.max(2, 0.1 * fit!.r))); if (!grp.length) continue;
    fit = kasa(grp.flatMap(g => g.ch)) || fit;
    const bins = new Uint8Array(36); const cx = fit.cx, cy = fit.cy, r = fit.r, n = 1;
    for (const g of grp) for (const p of g.ch) bins[Math.floor(((Math.atan2(p[1] - cy, p[0] - cx) + Math.PI) / (2 * Math.PI)) * 36) % 36] = 1;
    // the flat top, bottom and sides of a circle were read as short level or upright lines: count them in
    const C = [cx / n, cy / n], R = r / n, tolR = Math.max(2, 0.12 * R); const flats: { a: number[]; b: number[] }[] = [];
    if (grp.length) for (const l of hvL) { if (dropped.has(l)) continue; const La = Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]); if (La > 0.9 * R) continue;
      const ra = Math.hypot(l.a[0] - C[0], l.a[1] - C[1]), rb = Math.hypot(l.b[0] - C[0], l.b[1] - C[1]); if (Math.abs(ra - R) > tolR || Math.abs(rb - R) > tolR) continue;
      flats.push(l); for (let t = 0; t <= 1.0001; t += 0.25) { const x = l.a[0] + t * (l.b[0] - l.a[0]), y = l.a[1] + t * (l.b[1] - l.a[1]); bins[Math.floor(((Math.atan2(y - C[1], x - C[0]) + Math.PI) / (2 * Math.PI)) * 36) % 36] = 1; } }
    if (grp.length >= 2 && bins.reduce((x, y) => x + y, 0) >= 27 || bins.reduce((x, y) => x + y, 0) >= 32) { grp.forEach(g => usedArc.add(g)); flats.forEach(f => dropped.add(f)); paths.push(circle(C[0], C[1], R)); } }
  for (const l of hvL) if (!dropped.has(l)) pieces.push(l);
  for (const a of arcs) if (!usedArc.has(a)) paths.push({ pts: a.pts.map(mm), closed: false, curved: true, stroke: true, fill: false, w: sw * K, dash: false });
  // level near-level pieces, then join ends that meet
  for (const p of pieces) { const dx = p.b[0] - p.a[0], dy = p.b[1] - p.a[1];
    if (Math.abs(dy) <= Math.max(1.2, 0.06 * Math.abs(dx))) { const y = (p.a[1] + p.b[1]) / 2; p.a = [p.a[0], y]; p.b = [p.b[0], y]; }
    else if (Math.abs(dx) <= Math.max(1.2, 0.06 * Math.abs(dy))) { const x = (p.a[0] + p.b[0]) / 2; p.a = [x, p.a[1]]; p.b = [x, p.b[1]]; } }
  // a traced end that stops just short of a level or upright line (its pixels were taken with that line) is put on it
  { const hvSet = new Set(hvL.filter(l => !dropped.has(l))); const tol = Math.max(3, sw * 2 + 1);
    for (const p of pieces) { if (hvSet.has(p as any)) continue; for (const e of [p.a, p.b]) { let best: number[] | null = null, bd = tol;
      for (const l of hvSet) { const horiz = l.a[1] === l.b[1]; const lo = horiz ? Math.min(l.a[0], l.b[0]) : Math.min(l.a[1], l.b[1]), hi = horiz ? Math.max(l.a[0], l.b[0]) : Math.max(l.a[1], l.b[1]);
        const along = horiz ? e[0] : e[1], across = horiz ? Math.abs(e[1] - l.a[1]) : Math.abs(e[0] - l.a[0]); if (along < lo - tol || along > hi + tol) continue;
        const c = Math.min(hi, Math.max(lo, along)); const q = horiz ? [c, l.a[1]] : [l.a[0], c]; const end = [l.a, l.b].find(z => Math.hypot(z[0] - q[0], z[1] - q[1]) <= tol) || q; const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
        if (d < bd) { bd = d; best = end; } }
      if (best) { e[0] = best[0]; e[1] = best[1]; } } } }
  snapEnds(pieces, Math.max(3, sw * 2 + 1), Math.max(14, 12 * sw));
  cornerJoin(pieces, Math.max(3, sw * 2 + 1), Math.max(8, 5 * sw + 3));
  bridgeGaps(pieces, Math.max(3, sw * 2 + 1), Math.max(10, 6 * sw + 4), Math.max(14, 12 * sw));
  for (let i = pieces.length - 1; i >= 0; i--) if (Math.hypot(pieces[i].b[0] - pieces[i].a[0], pieces[i].b[1] - pieces[i].a[1]) < 0.75) pieces.splice(i, 1);
  const dashed = dashes(pieces, sw);
  for (const p of pieces) if (!dashed.used.has(p)) paths.push({ pts: [mm(p.a), mm(p.b)], closed: false, curved: false, stroke: true, fill: false, w: sw * K, dash: false });
  for (const run of dashed.runs) paths.push({ pts: [mm(run[0]), mm(run[1])], closed: false, curved: false, stroke: true, fill: false, w: sw * K, dash: true });
  for (const f of filled) if (f.length >= 3) paths.push({ pts: f.map(mm), closed: true, curved: false, stroke: false, fill: true, w: sw * K, dash: false });
  const texts: Txt[] = words.map(w => ({ s: w.lone ? '?' : 'x'.repeat(Math.max(2, w.ids.length)), x: w.x0 * K, y: w.y1 * K, h: (w.y1 - w.y0) * K, ang: 0, w: (w.x1 - w.x0) * K }));
  const all = paths.flatMap(p => p.pts); const bb = all.length ? bbOf(all) : [0, 0, W * K, H * K];
  return { v: { paths, texts, bb, images: 0, imageArea: 0, page: [W * K, H * K], raster: true },
    info: { w: img0.width, h: img0.height, scale: K, bgDark, strokePx: sw * down, thr: Math.round(thr), words: words.length, chains: chains.length, filled: filled.length, ms: Date.now() - T0 } };
}

// ---------------------------------------------------------------- helpers
function half(img: Img): Img { const W = img.width >> 1, H = img.height >> 1, d = new Uint8ClampedArray(W * H * 4), s = img.data, w0 = img.width;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 4; c++) { const i = ((2 * y) * w0 + 2 * x) * 4 + c; d[(y * W + x) * 4 + c] = (s[i] + s[i + 4] + s[i + w0 * 4] + s[i + w0 * 4 + 4]) >> 2; }
  return { width: W, height: H, data: d }; }

function otsu(h: Uint32Array, from: number) { let tot = 0, sum = 0; for (let i = from; i < 256; i++) { tot += h[i]; sum += i * h[i]; }
  let wB = 0, sB = 0, best = 0, thr = 60; for (let t = from; t < 256; t++) { wB += h[t]; if (!wB) continue; const wF = tot - wB; if (!wF) break; sB += t * h[t]; const mB = sB / wB, mF = (sum - sB) / wF; const v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; thr = t; } }
  return thr; }

type Comp = { id: number; n: number; x0: number; y0: number; x1: number; y1: number; w: number; h: number };
function components(m: Uint8Array, W: number, H: number) {
  const lab = new Int32Array(W * H); const comps: Comp[] = []; const st: number[] = [];
  for (let i = 0; i < W * H; i++) { if (!m[i] || lab[i]) continue; const id = comps.length + 1; const c: Comp = { id, n: 0, x0: W, y0: H, x1: 0, y1: 0, w: 0, h: 0 }; lab[i] = id; st.push(i);
    while (st.length) { const j = st.pop()!; const x = j % W, y = (j - x) / W; c.n++; if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; const q = Y * W + X; if (m[q] && !lab[q]) { lab[q] = id; st.push(q); } } }
    c.w = c.x1 - c.x0 + 1; c.h = c.y1 - c.y0 + 1; comps.push(c); }
  return { lab, comps };
}

// chamfer distance to the nearest background pixel (3-4 weights, /3)
function distT(m: Uint8Array, W: number, H: number) { const D = new Float32Array(W * H); const INF = 1e9;
  for (let i = 0; i < W * H; i++) D[i] = m[i] ? INF : 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (!D[i]) continue; let v = D[i];
    if (x > 0) v = Math.min(v, D[i - 1] + 3); else v = Math.min(v, 3); if (y > 0) { v = Math.min(v, D[i - W] + 3); if (x > 0) v = Math.min(v, D[i - W - 1] + 4); if (x < W - 1) v = Math.min(v, D[i - W + 1] + 4); } else v = Math.min(v, 3); D[i] = v; }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) { const i = y * W + x; if (!D[i]) continue; let v = D[i];
    if (x < W - 1) v = Math.min(v, D[i + 1] + 3); if (y < H - 1) { v = Math.min(v, D[i + W] + 3); if (x < W - 1) v = Math.min(v, D[i + W + 1] + 4); if (x > 0) v = Math.min(v, D[i + W - 1] + 4); } D[i] = v; }
  for (let i = 0; i < W * H; i++) D[i] /= 3; return D; }

// typical line width: twice the median of the distance map along the ridges of the ink
function strokeWidth(m: Uint8Array, W: number, H: number) { const D = distT(m, W, H); const r: number[] = [];
  for (let y = 1; y < H - 1; y += 1) for (let x = 1; x < W - 1; x++) { const i = y * W + x; const v = D[i]; if (!v) continue;
    if (v >= D[i - 1] && v >= D[i + 1] && v >= D[i - W] && v >= D[i + W] && (v > D[i - 1] || v > D[i + 1] || v > D[i - W] || v > D[i + W] || v <= 1)) r.push(v); if (r.length > 200000) break; }
  if (!r.length) return 1; r.sort((a, b) => a - b); return Math.max(1, 2 * r[r.length >> 1] - 1); }

function dilate(m: Uint8Array, W: number, H: number, r: number) { const o = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (!m[y * W + x]) continue; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H && dx * dx + dy * dy <= r * r) o[Y * W + X] = 1; } }
  return o; }

function hull(p: number[][]) { const pts = p.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]); if (pts.length < 3) return pts;
  const cr = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); const lo: number[][] = [], up: number[][] = [];
  for (const q of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = pts.length - 1; i >= 0; i--) { const q = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1)); }

// small pieces of similar height standing in a row, close together: words
function wordsOf(small: Comp[], sw: number) { const out: { ids: number[]; x0: number; y0: number; x1: number; y1: number; lone?: boolean }[] = [];
  const s = small.slice().sort((a, b) => a.x0 - b.x0); const used = new Set<number>();
  for (const c of s) { if (used.has(c.id)) continue; const grp = [c]; let last = c;
    for (const q of s) { if (used.has(q.id) || q === c || q.x0 < last.x0) continue; const hh = Math.max(last.h, q.h);
      if (q.x0 - last.x1 > 0.9 * hh + sw) continue; if (Math.abs((q.y0 + q.y1) - (last.y0 + last.y1)) / 2 > 0.45 * hh) continue; if (q.h > 2.2 * last.h || last.h > 2.2 * q.h) continue; grp.push(q); last = q; }
    if (grp.length < 2) continue; grp.forEach(g => used.add(g.id));
    out.push({ ids: grp.map(g => g.id), x0: Math.min(...grp.map(g => g.x0)), y0: Math.min(...grp.map(g => g.y0)), x1: Math.max(...grp.map(g => g.x1)), y1: Math.max(...grp.map(g => g.y1)) }); }
  return out; }

// level and upright lines: runs of ink along rows (and columns) at least a few pixels long, stacked over one to a few
// neighbouring rows, become one line at their middle. Their pixels (and a pixel either side) are then taken off the
// ink, so only sloping lines, curves and small marks are left to thin and trace.
function hvLines(ink: Uint8Array, W: number, H: number, sw: number) {
  const Lmin = Math.max(5, 3 * sw + 2), maxRows = Math.max(3, 2 * sw + 2);
  const out: { a: number[]; b: number[] }[] = []; const clear: number[][] = [];
  for (const horiz of [true, false]) {
    const A = horiz ? H : W, B = horiz ? W : H; const at = (u: number, t: number) => horiz ? ink[u * W + t] : ink[t * W + u];
    let open: { u0: number; u1: number; t0: number; t1: number; su: number; n: number; lastT0: number; lastT1: number }[] = [];
    const done: typeof open = [];
    for (let u = 0; u <= A; u++) {
      const runs: number[][] = []; if (u < A) { let t = 0; while (t < B) { if (!at(u, t)) { t++; continue; } const t0 = t; while (t < B && at(u, t)) t++; if (t - t0 >= Lmin) runs.push([t0, t]); } }
      const next: typeof open = []; const taken = new Set<number>();
      for (const g of open) { const ri = runs.findIndex((r, i) => !taken.has(i) && Math.min(r[1], g.lastT1) - Math.max(r[0], g.lastT0) >= 0.5 * Math.min(r[1] - r[0], g.lastT1 - g.lastT0));
        if (ri >= 0) { const r = runs[ri]; taken.add(ri); g.u1 = u; g.t0 = Math.min(g.t0, r[0]); g.t1 = Math.max(g.t1, r[1]); g.su += u * (r[1] - r[0]); g.n += r[1] - r[0]; g.lastT0 = r[0]; g.lastT1 = r[1]; next.push(g); } else done.push(g); }
      runs.forEach((r, i) => { if (!taken.has(i)) next.push({ u0: u, u1: u, t0: r[0], t1: r[1], su: u * (r[1] - r[0]), n: r[1] - r[0], lastT0: r[0], lastT1: r[1] }); });
      open = next; }
    // a short run whose both ends carry on sideways-diagonally is the flat top of a curve, not a line
    const diag = (g: typeof open[0], t: number) => { for (const uu of [g.u0 - 1, g.u1 + 1]) for (const tt of [t - 1, t - 2]) if (uu >= 0 && uu < A && tt >= 0 && tt < B && at(uu, tt)) return true; return false; };
    const diagR = (g: typeof open[0], t: number) => { for (const uu of [g.u0 - 1, g.u1 + 1]) for (const tt of [t, t + 1]) if (uu >= 0 && uu < A && tt >= 0 && tt < B && at(uu, tt)) return true; return false; };
    for (const g of done) { if (g.u1 - g.u0 + 1 > maxRows) continue; if (g.t1 - g.t0 < Math.max(4 * Lmin, 24) && diag(g, g.t0) && diagR(g, g.t1)) continue; const u = g.su / g.n + 0.5;
      out.push(horiz ? { a: [g.t0, u], b: [g.t1, u] } : { a: [u, g.t0], b: [u, g.t1] }); clear.push([horiz ? 1 : 0, g.u0, g.u1, g.t0, g.t1]); } }
  for (const [h, u0, u1, t0, t1] of clear) for (let u = u0 - 1; u <= u1 + 1; u++) for (let t = t0; t < t1; t++) { const i = h ? u * W + t : t * W + u; if (u >= 0 && (h ? u < H : u < W)) ink[i] = 0; }
  // the line ends are the pixel edges; pull them to the middle of the end pixel so corners meet
  for (const l of out) { const horiz = l.a[1] === l.b[1]; if (horiz) { l.a[0] += 0.5; l.b[0] -= 0.5; } else { l.a[1] += 0.5; l.b[1] -= 0.5; } }
  return out;
}

// Zhang–Suen thinning
function thin(m0: Uint8Array, W: number, H: number) { const m = m0.slice(); let changed = true; const del: number[] = [];
  const P = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H) ? 0 : m[y * W + x];
  while (changed) { changed = false;
    for (let pass = 0; pass < 2; pass++) { del.length = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (!m[y * W + x]) continue;
        const p2 = P(x, y - 1), p3 = P(x + 1, y - 1), p4 = P(x + 1, y), p5 = P(x + 1, y + 1), p6 = P(x, y + 1), p7 = P(x - 1, y + 1), p8 = P(x - 1, y), p9 = P(x - 1, y - 1);
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9; if (B < 2 || B > 6) continue;
        const A = (+(!p2 && p3)) + (+(!p3 && p4)) + (+(!p4 && p5)) + (+(!p5 && p6)) + (+(!p6 && p7)) + (+(!p7 && p8)) + (+(!p8 && p9)) + (+(!p9 && p2)); if (A !== 1) continue;
        if (pass === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue; del.push(y * W + x); }
      if (del.length) { changed = true; for (const i of del) m[i] = 0; } } }
  return m; }

// skeleton → chains of pixel centres between ends and crossings; short spurs at corners are dropped.
// A pixel is a crossing or an end by its crossing number (0→1 changes around it), so the stair steps thinning leaves are no crossings.
function trace(m: Uint8Array, W: number, H: number, sw: number): number[][][] {
  const OFF = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H ? m[y * W + x] : 0;
  const cn = new Uint8Array(W * H); const nn = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (!m[y * W + x]) continue; let c = 0, n = 0;
    for (let k = 0; k < 8; k++) { const a = at(x + OFF[k][0], y + OFF[k][1]), b = at(x + OFF[(k + 1) % 8][0], y + OFF[(k + 1) % 8][1]); if (!a && b) c++; if (a) n++; } cn[y * W + x] = c; nn[y * W + x] = n; }
  const isNode = (i: number) => cn[i] !== 2 || nn[i] > 4;
  const nb = (i: number) => { const x = i % W, y = (i - x) / W; const o: number[] = []; for (const [dx, dy] of OFF) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H && m[Y * W + X]) o.push(Y * W + X); } return o; };
  // touching crossing pixels form one crossing, at their middle
  const nodeId = new Int32Array(W * H).fill(-1); const nodePt: number[][] = [];
  for (let i = 0; i < W * H; i++) { if (!m[i] || !isNode(i) || nodeId[i] >= 0) continue; const id = nodePt.length; nodeId[i] = id; const st = [i]; let sx = 0, sy = 0, n = 0;
    while (st.length) { const j = st.pop()!; sx += j % W; sy += (j - (j % W)) / W; n++; if (cn[j] === 1 && nn[j] <= 1) continue; for (const q of nb(j)) if (isNode(q) && nodeId[q] < 0 && !(cn[q] === 1 && nn[q] <= 1)) { nodeId[q] = id; st.push(q); } }
    nodePt.push([sx / n + 0.5, sy / n + 0.5]); }
  const pt = (i: number) => nodeId[i] >= 0 ? nodePt[nodeId[i]] : [i % W + 0.5, (i - (i % W)) / W + 0.5];
  const seen = new Uint8Array(W * H); const out: number[][][] = []; const pairs = new Set<string>();
  for (let s = 0; s < W * H; s++) { if (!m[s] || nodeId[s] < 0) continue;
    for (const q0 of nb(s)) { if (nodeId[q0] === nodeId[s]) continue;
      if (nodeId[q0] >= 0) { const key = Math.min(nodeId[s], nodeId[q0]) + ':' + Math.max(nodeId[s], nodeId[q0]); if (!pairs.has(key)) { pairs.add(key); out.push([pt(s), pt(q0)]); } continue; }
      if (seen[q0]) continue;
      const ch = [pt(s)]; let prev = s, cur = q0;
      for (;;) { if (nodeId[cur] >= 0) { ch.push(pt(cur)); break; } seen[cur] = 1; ch.push(pt(cur));
        const cand = nb(cur).filter(q => q !== prev && (!seen[q] || nodeId[q] >= 0) && nodeId[q] !== nodeId[s] || (nodeId[q] >= 0 && nodeId[q] === nodeId[s] && ch.length > 3 && q !== prev));
        if (!cand.length) break;
        // a crossing next to us ends the chain; else go straight on (4-neighbours first)
        const nx = cand.find(q => nodeId[q] >= 0) ?? cand.find(q => Math.abs(q - cur) === 1 || Math.abs(q - cur) === W) ?? cand[0];
        prev = cur; cur = nx; }
      out.push(ch); } }
  // loops with no crossing (a circle on its own)
  for (let i = 0; i < W * H; i++) { if (!m[i] || seen[i] || nodeId[i] >= 0) continue; const ch = [pt(i)]; seen[i] = 1; let prev = i, cur = nb(i).find(q => !seen[q]);
    while (cur !== undefined) { seen[cur] = 1; ch.push(pt(cur)); const nxt = nb(cur).filter(q => q !== prev && !seen[q]); prev = cur; cur = nxt.find(q => Math.abs(q - prev) === 1 || Math.abs(q - prev) === W) ?? nxt[0]; }
    ch.push(ch[0]); out.push(ch); }
  // spurs: a short chain from a crossing to a free end
  const free = (p: number[]) => { const i = Math.floor(p[1]) * W + Math.floor(p[0]); return m[i] && cn[i] === 1 && nn[i] <= 2; };
  return out.filter(ch => { if (ch.length < 2) return false; if (len(ch) > sw * 1.8 + 1.5) return true; return !(free(ch[0]) !== free(ch[ch.length - 1])); });
}
const len = (ch: number[][]) => { let L = 0; for (let i = 1; i < ch.length; i++) L += Math.hypot(ch[i][0] - ch[i - 1][0], ch[i][1] - ch[i - 1][1]); return L; };

// Douglas–Peucker
function dp(pts: number[][], tol: number): number[][] { if (pts.length < 3) return pts.slice();
  const a = pts[0], b = pts[pts.length - 1]; let bi = -1, bd = -1; const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  for (let i = 1; i < pts.length - 1; i++) { const p = pts[i]; const d = L < 1e-9 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs(dy * (p[0] - a[0]) - dx * (p[1] - a[1])) / L; if (d > bd) { bd = d; bi = i; } }
  if (bd <= tol) return [a, b]; return dp(pts.slice(0, bi + 1), tol).slice(0, -1).concat(dp(pts.slice(bi), tol)); }

// a closed chain that keeps the same distance from its middle: a circle
function circleFit(ch: number[][], sw: number) { if (ch.length < 16) return null; const a = ch[0], b = ch[ch.length - 1]; if (Math.hypot(a[0] - b[0], a[1] - b[1]) > sw + 2) return null;
  let cx = 0, cy = 0; for (const p of ch) { cx += p[0]; cy += p[1]; } cx /= ch.length; cy /= ch.length; const rs = ch.map(p => Math.hypot(p[0] - cx, p[1] - cy)); const r = rs.reduce((x, y) => x + y, 0) / rs.length;
  if (r < 3) return null; const dev = Math.max(...rs.map(x => Math.abs(x - r))); return dev <= Math.max(1.3, 0.08 * r) ? { cx, cy, r } : null; }

// an open chain that bends steadily the same way and fits a circle: an arc (kept as a curve of short pieces)
function arcFit(ch: number[][], sw: number) { if (ch.length < 8) return null; const L = len(ch); if (L < 6 * Math.max(1, sw)) return null;
  const a = ch[0], m = ch[ch.length >> 1], b = ch[ch.length - 1];
  const ax = m[0] - a[0], ay = m[1] - a[1], bx = b[0] - a[0], by = b[1] - a[1]; const D = 2 * (ax * by - ay * bx); if (Math.abs(D) < 1e-6) return null;
  const ux0 = (by * (ax * ax + ay * ay) - ay * (bx * bx + by * by)) / D, uy0 = (ax * (bx * bx + by * by) - bx * (ax * ax + ay * ay)) / D;
  // least-squares circle through all the points (steadier than three points on a short arc)
  const kf = kasa(ch); const cx = kf ? kf.cx : a[0] + ux0, cy = kf ? kf.cy : a[1] + uy0, r = kf ? kf.r : Math.hypot(ux0, uy0); const ux = cx - a[0], uy = cy - a[1]; void ux; void uy;
  if (r < 3 || r > 4 * L) return null; const dev = Math.max(...ch.map(p => Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - r))); if (dev > Math.max(1.5, 0.08 * r)) return null;
  // must really bend: the chord is clearly shorter than the arc
  if (Math.hypot(bx, by) > 0.97 * L) return null;
  return { pts: dp(ch, 0.5), ch, cx, cy, r }; }
function kasa(p: number[][]) { const n = p.length; let mx = 0, my = 0; for (const q of p) { mx += q[0]; my += q[1]; } mx /= n; my /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const q of p) { const u = q[0] - mx, v = q[1] - my; suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u; }
  const det = suu * svv - suv * suv; if (Math.abs(det) < 1e-9) return null; const b1 = (suuu + suvv) / 2, b2 = (svvv + svuu) / 2;
  const uc = (b1 * svv - b2 * suv) / det, vc = (suu * b2 - suv * b1) / det; return { cx: uc + mx, cy: vc + my, r: Math.sqrt(uc * uc + vc * vc + (suu + svv) / n) }; }
type Arc = { pts: number[][]; ch: number[][]; cx: number; cy: number; r: number };

// line ends that nearly meet are joined at one point (box corners, tees)
function snapEnds(ps: { a: number[]; b: number[] }[], tol: number, dashMax = Infinity) { const len = (p: { a: number[]; b: number[] }) => Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]); const ends: number[][] = []; ps.forEach(p => { ends.push(p.a, p.b); });
  const used = new Set<number[]>();
  const owner = new Map<number[], { a: number[]; b: number[] }>(); ps.forEach(p => { owner.set(p.a, p); owner.set(p.b, p); });
  const dir = (p: { a: number[]; b: number[] }) => p.a[1] === p.b[1] ? 'h' : p.a[0] === p.b[0] ? 'v' : 's';
  for (const e of ends) { if (used.has(e)) continue; const pe = owner.get(e)!;
    // two ends of pieces running the same way along one line are a gap (a dash), never joined
    // (unless one of them is long: a box side broken where a spring or a line meets it is one side again)
    const grp = ends.filter(q => !used.has(q) && Math.abs(q[0] - e[0]) <= tol && Math.abs(q[1] - e[1]) <= tol && (q === e || dir(owner.get(q)!) === 's' || dir(owner.get(q)!) !== dir(pe) || dir(pe) === 's' || Math.max(len(pe), len(owner.get(q)!)) > dashMax));
    if (grp.length < 2) { used.add(e); continue; }
    // keep levelled coordinates: take x from vertical pieces' ends and y from horizontal ones where there are any
    const x = grp.reduce((s, q) => s + q[0], 0) / grp.length, y = grp.reduce((s, q) => s + q[1], 0) / grp.length; for (const q of grp) { q[0] = x; q[1] = y; used.add(q); } }
  // re-level after joining
  for (const p of ps) { if (Math.abs(p.a[1] - p.b[1]) < 1.2 && Math.abs(p.a[0] - p.b[0]) > 3) { const y = (p.a[1] + p.b[1]) / 2; p.a[1] = y; p.b[1] = y; } else if (Math.abs(p.a[0] - p.b[0]) < 1.2 && Math.abs(p.a[1] - p.b[1]) > 3) { const x = (p.a[0] + p.b[0]) / 2; p.a[0] = x; p.b[0] = x; } }
}

// two free line ends that stop short of the corner they make (a diamond's tip under an arrow head, a box corner with a
// line joining it) are run on to that corner. Free: no other end and no other line within tol.
function cornerJoin(ps: { a: number[]; b: number[] }[], tol: number, ext: number) {
  const len = (p: { a: number[]; b: number[] }) => Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]);
  const segD = (e: number[], p: { a: number[]; b: number[] }) => { const dx = p.b[0] - p.a[0], dy = p.b[1] - p.a[1], L2 = dx * dx + dy * dy || 1e-9; const t = Math.max(0, Math.min(1, ((e[0] - p.a[0]) * dx + (e[1] - p.a[1]) * dy) / L2)); return Math.hypot(p.a[0] + t * dx - e[0], p.a[1] + t * dy - e[1]); };
  const long = ps.filter(p => len(p) >= ext);
  const free: { e: number[]; o: number[]; p: { a: number[]; b: number[] } }[] = [];
  for (const p of long) for (const [e, o] of [[p.a, p.b], [p.b, p.a]]) { if (ps.some(q => q !== p && segD(e, q) <= tol)) continue; free.push({ e, o, p }); }
  const done = new Set<number[]>();
  for (let i = 0; i < free.length; i++) { const A = free[i]; if (done.has(A.e)) continue; let best: { j: number; X: number[]; d: number } | null = null;
    for (let j = i + 1; j < free.length; j++) { const B = free[j]; if (B.p === A.p || done.has(B.e)) continue; if (Math.hypot(A.e[0] - B.e[0], A.e[1] - B.e[1]) > 2 * ext) continue;
      const u = [A.e[0] - A.o[0], A.e[1] - A.o[1]], v = [B.e[0] - B.o[0], B.e[1] - B.o[1]]; const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
      const cr = (u[0] * v[1] - u[1] * v[0]) / (lu * lv); if (Math.abs(cr) < 0.34) continue;   // nearly parallel: not a corner
      const t = ((B.e[0] - A.e[0]) * v[1] - (B.e[1] - A.e[1]) * v[0]) / (u[0] * v[1] - u[1] * v[0]); const X = [A.e[0] + t * u[0], A.e[1] + t * u[1]];
      const dA = Math.hypot(X[0] - A.e[0], X[1] - A.e[1]), dB = Math.hypot(X[0] - B.e[0], X[1] - B.e[1]);
      const aheadA = (X[0] - A.e[0]) * u[0] + (X[1] - A.e[1]) * u[1] >= -tol * lu, aheadB = (X[0] - B.e[0]) * v[0] + (X[1] - B.e[1]) * v[1] >= -tol * lv;
      if (dA > ext || dB > ext || !aheadA || !aheadB) continue; const d = dA + dB; if (!best || d < best.d) best = { j, X, d }; }
    if (best) { const B = free[best.j]; A.e[0] = B.e[0] = best.X[0]; A.e[1] = B.e[1] = best.X[1]; done.add(A.e); done.add(B.e); } } }

// a level or upright line broken where another line meets it (a spring on a box side): the two parts are joined again
// when one of them is long (not a dash) and the other line's end sits in the gap
function bridgeGaps(ps: { a: number[]; b: number[] }[], tol: number, gapMax: number, dashMax: number) {
  const len = (p: { a: number[]; b: number[] }) => Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]);
  for (const horiz of [true, false]) { const ls = ps.filter(p => horiz ? p.a[1] === p.b[1] && p.a[0] !== p.b[0] : p.a[0] === p.b[0] && p.a[1] !== p.b[1]);
    const ax = horiz ? 0 : 1, cx = horiz ? 1 : 0;
    for (const p of ls) for (const q of ls) { if (p === q || Math.abs(p.a[cx] - q.a[cx]) > 1.2 || Math.max(len(p), len(q)) <= dashMax) continue;
      const pe = p.a[ax] > p.b[ax] ? p.a : p.b, qs = q.a[ax] < q.b[ax] ? q.a : q.b; const gap = qs[ax] - pe[ax]; if (gap <= 0.5 || gap > gapMax) continue;
      const mid = (pe[ax] + qs[ax]) / 2, c = (p.a[cx] + q.a[cx]) / 2;
      const meet = ps.some(r => r !== p && r !== q && [r.a, r.b].some(e => Math.abs(e[cx] - c) <= tol + 1 && e[ax] > pe[ax] - tol && e[ax] < qs[ax] + tol));
      if (!meet) continue; void mid; pe[ax] = qs[ax]; pe[cx] = qs[cx] = c; } } }

// short level pieces in a row with gaps: one dashed line
function dashes(ps: { a: number[]; b: number[] }[], sw: number) { const used = new Set<any>(); const runs: number[][][] = []; const maxD = Math.max(10, 9 * sw), gap = Math.max(6, 5 * sw);
  const short = ps.filter(p => { const L = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]); return L >= 1.5 && L <= maxD && (p.a[0] === p.b[0] || p.a[1] === p.b[1]); });
  for (const horiz of [true, false]) { const ls = short.filter(p => horiz ? p.a[1] === p.b[1] : p.a[0] === p.b[0]).map(p => ({ p, c: horiz ? p.a[1] : p.a[0], s: Math.min(horiz ? p.a[0] : p.a[1], horiz ? p.b[0] : p.b[1]), e: Math.max(horiz ? p.a[0] : p.a[1], horiz ? p.b[0] : p.b[1]) }))
      .sort((x, y) => x.c - y.c || x.s - y.s);
    for (let i = 0; i < ls.length; i++) { if (used.has(ls[i].p)) continue; const run = [ls[i]];
      for (let j = i + 1; j < ls.length; j++) { const q = ls[j], last = run[run.length - 1]; if (used.has(q.p)) continue; if (Math.abs(q.c - last.c) > 1.2) continue; if (q.s - last.e > gap || q.s < last.e - 0.5) continue; run.push(q); }
      if (run.length < 3) continue; run.forEach(r => used.add(r.p)); const c = run.reduce((s, r) => s + r.c, 0) / run.length, s0 = run[0].s, e0 = run[run.length - 1].e;
      runs.push(horiz ? [[s0, c], [e0, c]] : [[c, s0], [c, e0]]); } }
  return { used, runs }; }
