// Test helper: adds the things a real circuit drawing carries besides the circuit, so the importer can be measured on
// pages where it must skip them: a border with zone marks, a title block, a revision table, a parts list, notes,
// dimension lines, item balloons with leaders, a hatched machine sketch, a scale bar, a company stamp and logo.
// Everything is added outside the parts (balloons sit beside them), so the circuit's own parts stay the ground truth.
import type { Vec, Path, Txt } from '@app/pdfimport/vec';

export type Rnd = () => number;
export function rng(seed: number): Rnd { let s = seed >>> 0 || 1; return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; }; }

const line = (a: number[], b: number[], w = 0.25, dash = false): Path => ({ pts: [a, b], closed: false, curved: false, stroke: true, fill: false, w, dash });
const poly = (pts: number[][], closed: boolean, w = 0.25, fill = false): Path => ({ pts, closed, curved: false, stroke: !fill, fill, w, dash: false });
const rect = (x: number, y: number, w: number, h: number, lw = 0.25): Path => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true, lw);
const circle = (cx: number, cy: number, r: number, lw = 0.25): Path => ({ pts: Array.from({ length: 48 }, (_, i) => [cx + r * Math.cos(i / 48 * 2 * Math.PI), cy + r * Math.sin(i / 48 * 2 * Math.PI)]), closed: true, curved: true, stroke: true, fill: false, w: lw, dash: false });
const text = (s: string, x: number, y: number, h = 2.5): Txt => ({ s, x, y, h, ang: 0, w: s.length * h * 0.55 });
const WORDS = ['PUMP UNIT', 'MATERIAL', 'DRAWN', 'CHECKED', 'APPROVED', 'SCALE 1:1', 'SHEET 1 OF 2', 'DWG NO', 'TITLE', 'DATE', 'REV', 'DESCRIPTION', 'QTY', 'ITEM', 'PART NO', 'HYDRAULIC SCHEMATIC', 'PROJECTION', 'WEIGHT', 'FINISH', 'TOLERANCE ISO 2768-m', 'CUSTOMER', 'ORDER NO'];
const NOTES = ['NOTES:', '1. ALL PRESSURES IN BAR UNLESS OTHERWISE STATED.', '2. FLUID: HLP 46, CLEANLINESS 18/16/13.', '3. TEST PRESSURE 1.5 x WORKING PRESSURE.', '4. PIPE SIZES PER TABLE 3.', '5. FLUSH SYSTEM BEFORE START-UP.'];

/** level 1: tables, notes, border; level 2 adds dimension lines, balloons, a sketch, stamp and logo */
export function addClutter(v0: Vec, rnd: Rnd, level = 2): Vec {
  const paths = v0.paths.slice(), texts = v0.texts.slice();
  const [x0, y0, x1, y1] = v0.bb; const W = x1 - x0, H = y1 - y0;
  const R = x1 + 25, B = y1 + 25;                               // tables to the right, notes and parts list below
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  // title block: 6 x 4 cells, most with words, some empty
  const tbW = 170, tbH = 48, tx = R, ty = B; const cw = tbW / 6, ch = tbH / 4;
  paths.push(rect(tx, ty, tbW, tbH, 0.5));
  for (let i = 1; i < 6; i++) paths.push(line([tx + i * cw, ty], [tx + i * cw, ty + tbH]));
  for (let j = 1; j < 4; j++) paths.push(line([tx, ty + j * ch], [tx + tbW, ty + j * ch]));
  for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) if (rnd() < 0.7) texts.push(text(pick(WORDS), tx + i * cw + 1.5, ty + j * ch + ch * 0.65, 2.2));
  // logo inside the title block: a circle with a triangle in it (looks like a pump) and a company name
  if (level >= 2) { const lx = tx - 22, ly = ty + 14; paths.push(circle(lx, ly, 9, 0.5)); paths.push(poly([[lx, ly - 8.5], [lx + 7.4, ly + 4.3], [lx - 7.4, ly + 4.3]], true, 0.5, true)); texts.push(text('HYDRO-TEC', lx - 12, ly + 15, 3)); }
  // revision table above the title block
  const rvY = ty - 40; paths.push(rect(tx, rvY, tbW, 30, 0.35));
  for (let j = 1; j < 4; j++) paths.push(line([tx, rvY + j * 7.5], [tx + tbW, rvY + j * 7.5]));
  [20, 60, 140].forEach(c => paths.push(line([tx + c, rvY], [tx + c, rvY + 30])));
  ['REV', 'DESCRIPTION', 'DATE', 'BY'].forEach((s, i) => texts.push(text(s, tx + [2, 22, 62, 142][i], rvY + 5.5, 2.2)));
  for (let j = 1; j < 4; j++) if (rnd() < 0.6) { texts.push(text(String.fromCharCode(64 + j), tx + 3, rvY + j * 7.5 + 5.5, 2.2)); texts.push(text(pick(WORDS), tx + 22, rvY + j * 7.5 + 5.5, 2.2)); }
  // parts list under the circuit: 8 rows x 4 columns, item numbers, names, quantities
  const plX = x0, plY = B, plW = Math.min(150, W), rowH = 6; paths.push(rect(plX, plY, plW, rowH * 9, 0.35));
  for (let j = 1; j < 9; j++) paths.push(line([plX, plY + j * rowH], [plX + plW, plY + j * rowH]));
  [0.1, 0.55, 0.8].forEach(f => paths.push(line([plX + f * plW, plY], [plX + f * plW, plY + rowH * 9])));
  ['ITEM', 'DESCRIPTION', 'PART NO', 'QTY'].forEach((s, i) => texts.push(text(s, plX + [0.01, 0.12, 0.57, 0.82][i] * plW, plY + 4.5, 2.2)));
  for (let j = 1; j < 9; j++) { texts.push(text(String(j), plX + 0.03 * plW, plY + j * rowH + 4.5, 2.2)); if (rnd() < 0.8) texts.push(text(pick(WORDS), plX + 0.12 * plW, plY + j * rowH + 4.5, 2.2)); if (rnd() < 0.7) texts.push(text('HX-' + Math.floor(rnd() * 9000 + 1000), plX + 0.57 * plW, plY + j * rowH + 4.5, 2.2)); texts.push(text(String(1 + Math.floor(rnd() * 4)), plX + 0.85 * plW, plY + j * rowH + 4.5, 2.2)); }
  // notes beside the parts list
  NOTES.forEach((s, i) => texts.push(text(s, plX + plW + 12, plY + 6 + i * 5, 2.5)));
  let pr = R + tbW + 15, pb = B + Math.max(tbH, rowH * 9) + 15;
  if (level >= 2) {
    // dimension lines along the bottom and the right of the circuit: line, two filled arrow heads, extension lines, a number
    const dim = (a: number[], b: number[], off: number[], val: string) => { const A = [a[0] + off[0], a[1] + off[1]], Bp = [b[0] + off[0], b[1] + off[1]];
      paths.push(line(a, [A[0] + off[0] * 0.15, A[1] + off[1] * 0.15], 0.18), line(b, [Bp[0] + off[0] * 0.15, Bp[1] + off[1] * 0.15], 0.18), line(A, Bp, 0.18));
      const L = Math.hypot(Bp[0] - A[0], Bp[1] - A[1]) || 1, ux = (Bp[0] - A[0]) / L, uy = (Bp[1] - A[1]) / L, nx = -uy, ny = ux, s = 2.5, wd = 0.8;
      paths.push(poly([A, [A[0] + ux * s + nx * wd, A[1] + uy * s + ny * wd], [A[0] + ux * s - nx * wd, A[1] + uy * s - ny * wd]], true, 0.1, true));
      paths.push(poly([Bp, [Bp[0] - ux * s + nx * wd, Bp[1] - uy * s + ny * wd], [Bp[0] - ux * s - nx * wd, Bp[1] - uy * s - ny * wd]], true, 0.1, true));
      texts.push(text(val, (A[0] + Bp[0]) / 2 - 3, (A[1] + Bp[1]) / 2 - 1, 2.5)); };
    dim([x0, y1 + 2], [x0 + W * 0.45, y1 + 2], [0, 12], String(Math.round(W * 0.45 * 10)));
    dim([x0 + W * 0.5, y1 + 2], [x1, y1 + 2], [0, 12], String(Math.round(W * 0.5 * 10)));
    dim([x1 + 2, y0], [x1 + 2, y1], [12, 0], String(Math.round(H * 10)));
    // item balloons: circles with a number, a leader line and a dot, beside the circuit's edge
    for (let i = 0; i < 6; i++) { const side = i % 2, f = (i + 0.5) / 6; const cx = side ? x1 + 8 : x0 - 8, cy = y0 + f * H, r = 3.5;
      paths.push(circle(cx, cy, r, 0.25)); texts.push(text(String(i + 1), cx - 1, cy + 1.1, 2.5));
      const ex = side ? x1 - 3 : x0 + 3; paths.push(line([side ? cx - r : cx + r, cy], [ex, cy + 4], 0.18)); paths.push({ ...circle(ex, cy + 4, 0.5, 0.1), fill: true, stroke: false }); }
    // a hatched machine sketch with a dash-dot centre line, right of the tables
    const sx = pr, sy = y0, sw = 70, sh = 45; paths.push(rect(sx, sy, sw, sh, 0.5));
    for (let k = -sh; k < sw; k += 4) { const a = [sx + Math.max(0, k), sy + Math.max(0, -k)], b = [sx + Math.min(sw, k + sh), sy + Math.min(sh, sh - (k + sh - Math.min(sw, k + sh)))]; if (b[0] > a[0]) paths.push(line(a, b, 0.13)); }
    paths.push(line([sx - 5, sy + sh / 2], [sx + sw + 5, sy + sh / 2], 0.13, true)); texts.push(text('SECTION A-A', sx, sy + sh + 6, 3));
    // scale bar and a round stamp
    for (let k = 0; k < 5; k++) paths.push(k % 2 ? rect(sx + k * 10, sy + sh + 12, 10, 2.5, 0.2) : { ...rect(sx + k * 10, sy + sh + 12, 10, 2.5, 0.2), fill: true, stroke: false });
    ['0', '50', '100'].forEach((s, k) => texts.push(text(s, sx + k * 25, sy + sh + 19, 2.2)));
    const scx = sx + 35, scy = sy + sh + 45; paths.push(circle(scx, scy, 14, 0.4), circle(scx, scy, 11, 0.25)); texts.push(text('APPROVED', scx - 7, scy + 1, 2.5), text('QA 2026', scx - 5.5, scy + 5, 2));
    pr = Math.max(pr, sx + sw + 15); pb = Math.max(pb, scy + 20);
  }
  // border with zone marks
  const fx0 = x0 - 20, fy0 = y0 - 20, fx1 = pr, fy1 = pb; paths.push(rect(fx0, fy0, fx1 - fx0, fy1 - fy0, 0.7), rect(fx0 - 5, fy0 - 5, fx1 - fx0 + 10, fy1 - fy0 + 10, 0.35));
  const nz = 8; for (let i = 1; i < nz; i++) { const x = fx0 + i * (fx1 - fx0) / nz, y = fy0 + i * (fy1 - fy0) / nz;
    paths.push(line([x, fy0 - 5], [x, fy0], 0.25), line([x, fy1], [x, fy1 + 5], 0.25), line([fx0 - 5, y], [fx0, y], 0.25), line([fx1, y], [fx1 + 5, y], 0.25)); }
  for (let i = 0; i < nz; i++) { texts.push(text(String(i + 1), fx0 + (i + 0.5) * (fx1 - fx0) / nz, fy0 - 1.2, 2.5)); texts.push(text(String.fromCharCode(65 + i), fx0 - 4, fy0 + (i + 0.5) * (fy1 - fy0) / nz, 2.5)); }
  const bb = [fx0 - 6, fy0 - 6, fx1 + 6, fy1 + 6];
  return { paths, texts, bb, images: v0.images, imageArea: v0.imageArea, page: [Math.max(v0.page[0], bb[2] + 10), Math.max(v0.page[1], bb[3] + 10)] };
}
