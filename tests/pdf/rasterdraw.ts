// Test helper: draws a drawing (vec form, mm, y down) as a picture, the way a screenshot of a CAD screen looks: light or
// dark background, coloured lines, a faint grid, words as little glyph strokes (not real letters), noise and softening.
import type { Vec } from '@app/pdfimport/vec';
import type { Img } from '@app/pdfimport/raster';
import { rng } from './clutter';

export type Look = { ppm: number; dark?: boolean; grid?: boolean; noise?: number; blur?: boolean; lw?: number; seed?: number };

export function drawVec(v: Vec, L: Look): Img {
  const ppm = L.ppm, r = rng(L.seed ?? 5); const W = Math.ceil((v.bb[2] + 10) * ppm), H = Math.ceil((v.bb[3] + 10) * ppm);
  const bg = L.dark ? [22, 27, 34] : [255, 255, 255];
  const R = new Float32Array(W * H).fill(bg[0]), G = new Float32Array(W * H).fill(bg[1]), B = new Float32Array(W * H).fill(bg[2]);
  const put = (x: number, y: number, a: number, c: number[]) => { if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return; const i = y * W + x; a = Math.min(1, a); R[i] += (c[0] - R[i]) * a; G[i] += (c[1] - G[i]) * a; B[i] += (c[2] - B[i]) * a; };
  const seg = (a: number[], b: number[], w: number, c: number[]) => { const ax = a[0] * ppm, ay = a[1] * ppm, bx = b[0] * ppm, by = b[1] * ppm; const hw = Math.max(0.5, w / 2);
    const x0 = Math.floor(Math.min(ax, bx) - hw - 1), x1 = Math.ceil(Math.max(ax, bx) + hw + 1), y0 = Math.floor(Math.min(ay, by) - hw - 1), y1 = Math.ceil(Math.max(ay, by) + hw + 1);
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const px = x + 0.5, py = y + 0.5; let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy); put(x, y, hw + 0.5 - d, c); } };
  const fillPoly = (pts: number[][], c: number[]) => { const P = pts.map(p => [p[0] * ppm, p[1] * ppm]); const xs = P.map(p => p[0]), ys = P.map(p => p[1]);
    for (let y = Math.floor(Math.min(...ys)); y <= Math.ceil(Math.max(...ys)); y++) for (let x = Math.floor(Math.min(...xs)); x <= Math.ceil(Math.max(...xs)); x++) { let inside = false; const px = x + 0.5, py = y + 0.5;
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > py) !== (b[1] > py) && px < (b[0] - a[0]) * (py - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside; } if (inside) put(x, y, 1, c); } };
  if (L.grid) { const gc = L.dark ? [40, 46, 54] : [232, 234, 238]; for (let gx = 0; gx < W / ppm; gx += 5) seg([gx, 0], [gx, H / ppm], 1, gc); for (let gy = 0; gy < H / ppm; gy += 5) seg([0, gy], [W / ppm, gy], 1, gc); }
  const PAL = L.dark ? [[235, 90, 90], [95, 165, 255], [235, 238, 242], [120, 220, 150], [250, 200, 90]] : [[20, 20, 24], [20, 20, 24], [30, 60, 160], [170, 30, 30]];
  for (const p of v.paths) { const c = PAL[Math.floor(r() * PAL.length)]; const w = Math.max(1, p.w * ppm * (L.lw ?? 1));
    if (p.fill && !p.stroke) { fillPoly(p.pts, c); continue; }
    const pts = p.closed ? [...p.pts, p.pts[0]] : p.pts;
    for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i];
      if (p.dash) { const Ls = Math.hypot(b[0] - a[0], b[1] - a[1]); for (let t = 0; t < Ls; t += 3.6) { const t2 = Math.min(Ls, t + 2.4); seg([a[0] + (b[0] - a[0]) * t / Ls, a[1] + (b[1] - a[1]) * t / Ls], [a[0] + (b[0] - a[0]) * t2 / Ls, a[1] + (b[1] - a[1]) * t2 / Ls], w, c); } }
      else seg(a, b, w, c); }
    if (p.fill && p.stroke) fillPoly(p.pts, c); }
  // words: each letter three little strokes in its cell (enough to look like text to a reader of pixels)
  const tc = L.dark ? [185, 195, 205] : [40, 40, 40];
  for (const t of v.texts) { const h = t.h, cw = h * 0.55; let x = t.x;
    for (const ch of t.s) { if (ch !== ' ') { const k = ch.charCodeAt(0); const y0 = t.y - h, y1 = t.y;
        seg([x + cw * 0.15, y0 + h * 0.1], [x + cw * 0.15, y1], Math.max(1, h * ppm * 0.1), tc);
        seg([x + cw * 0.15, y0 + h * ((k % 3) * 0.3 + 0.1)], [x + cw * 0.7, y0 + h * ((k % 3) * 0.3 + 0.1)], Math.max(1, h * ppm * 0.1), tc);
        if (k % 2) seg([x + cw * 0.7, y0 + h * 0.1], [x + cw * 0.7, y1], Math.max(1, h * ppm * 0.1), tc); }
      x += cw * 1.05; } }
  const d = new Uint8ClampedArray(W * H * 4); const nz = L.noise ?? 0;
  for (let i = 0; i < W * H; i++) { const n = nz ? (r() + r() - 1) * nz : 0; d[i * 4] = R[i] + n; d[i * 4 + 1] = G[i] + n; d[i * 4 + 2] = B[i] + n; d[i * 4 + 3] = 255; }
  if (L.blur) { const s = d.slice(); for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) for (let c = 0; c < 3; c++) { let a = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) a += s[((y + dy) * W + x + dx) * 4 + c] * (dx || dy ? 1 : 4); d[(y * W + x) * 4 + c] = a / 12; } }
  return { width: W, height: H, data: d };
}
