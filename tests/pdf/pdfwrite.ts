// Test helper: writes a drawing (paths in mm, y down) as a real vector PDF, in several styles CAD programs use,
// so the importer can be tried on PDFs that were not made by HYDRA's own export.
import type { Vec } from '@app/pdfimport/vec';

export type Style = { k?: number; ox?: number; oy?: number; lw?: number; flipCm?: boolean; rectOp?: boolean; bezier?: boolean; manualDash?: boolean; bars?: boolean; texts?: boolean; page?: [number, number]; gray?: boolean };
const PT = 72 / 25.4;
const f = (n: number) => (Math.round(n * 1000) / 1000).toString();

export function writePdf(v: Vec, st: Style = {}): Uint8Array {
  const k = st.k ?? 1, ox = st.ox ?? 0, oy = st.oy ?? 0, lwk = st.lw ?? 1;
  const W = st.page ? st.page[0] : (v.bb[2] + 20) * k + ox, H = st.page ? st.page[1] : (v.bb[3] + 20) * k + oy;
  const Wp = W * PT, Hp = H * PT;
  // page point from drawing mm; with flipCm the content is drawn in a y-down system set up by one cm at the start
  const X = (x: number) => (x * k + ox) * PT, Y = (y: number) => st.flipCm ? (y * k + oy) * PT : Hp - (y * k + oy) * PT;
  let c = st.flipCm ? `1 0 0 -1 0 ${f(Hp)} cm\n` : '';
  c += st.gray ? '0.2 G 0.2 g\n' : '0 G 0 g\n';
  c += '1 J 1 j\n';
  for (const p of v.paths) {
    const lw = Math.max(0.1, p.w) * k * lwk * PT; const pts = p.pts; const n = pts.length;
    if (st.manualDash && p.dash && p.stroke && !p.fill) { // each dash a separate little line
      c += `${f(lw)} w [] 0 d\n`; const D = 2.4 * k, G = 1.2 * k;
      for (let i = 1; i < n; i++) { const a = pts[i - 1], b = pts[i]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]) * k; let t = 0;
        while (t < L) { const t2 = Math.min(L, t + D); const pa = [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L], pb = [a[0] + (b[0] - a[0]) * t2 / L, a[1] + (b[1] - a[1]) * t2 / L];
          c += `${f(X(pa[0]))} ${f(Y(pa[1]))} m ${f(X(pb[0]))} ${f(Y(pb[1]))} l S\n`; t = t2 + G; } }
      continue; }
    if (st.bars && p.stroke && !p.fill && !p.dash && !p.curved && n === 2) { // a line drawn as a thin filled box
      const a = pts[0], b = pts[1]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; const nx = -(b[1] - a[1]) / L * p.w / 2, ny = (b[0] - a[0]) / L * p.w / 2;
      const q = [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
      c += `${q.map((r, i) => `${f(X(r[0]))} ${f(Y(r[1]))} ${i ? 'l' : 'm'}`).join(' ')} h f\n`; continue; }
    const rgb = (p as any).rgb; if (rgb) c += `${rgb.join(' ')} RG ${rgb.join(' ')} rg\n`;
    c += `${f(lw)} w ${p.dash ? `[${f(2.4 * k * PT)} ${f(1.2 * k * PT)}] 0 d` : '[] 0 d'}\n`;
    const op = p.fill && p.stroke ? 'B' : p.fill ? 'f' : p.closed ? 's' : 'S';
    if (st.rectOp && p.closed && n === 4 && !p.curved && isAxisRect(pts)) { const xs = pts.map(q => X(q[0])), ys = pts.map(q => Y(q[1]));
      const x0 = Math.min(...xs), y0 = Math.min(...ys); c += `${f(x0)} ${f(y0)} ${f(Math.max(...xs) - x0)} ${f(Math.max(...ys) - y0)} re ${op === 's' ? 'S' : op}\n`; continue; }
    if (st.bezier && p.curved && p.closed && n >= 24) { const bb = [Math.min(...pts.map(q => q[0])), Math.min(...pts.map(q => q[1])), Math.max(...pts.map(q => q[0])), Math.max(...pts.map(q => q[1]))];
      const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2, rx = (bb[2] - bb[0]) / 2, ry = (bb[3] - bb[1]) / 2, K = 0.5523;
      const P = (x: number, y: number) => `${f(X(x))} ${f(Y(y))}`;
      c += `${P(cx + rx, cy)} m ${P(cx + rx, cy + K * ry)} ${P(cx + K * rx, cy + ry)} ${P(cx, cy + ry)} c ${P(cx - K * rx, cy + ry)} ${P(cx - rx, cy + K * ry)} ${P(cx - rx, cy)} c ${P(cx - rx, cy - K * ry)} ${P(cx - K * rx, cy - ry)} ${P(cx, cy - ry)} c ${P(cx + K * rx, cy - ry)} ${P(cx + rx, cy - K * ry)} ${P(cx + rx, cy)} c h ${op === 's' ? 'S' : op}\n`; continue; }
    c += pts.map((q, i) => `${f(X(q[0]))} ${f(Y(q[1]))} ${i ? 'l' : 'm'}`).join(' ') + (p.closed ? ' h' : '') + ` ${op === 's' ? 'S' : op}\n`;
    if (rgb) c += st.gray ? '0.2 G 0.2 g\n' : '0 G 0 g\n';
  }
  if (st.texts !== false) for (const t of v.texts) { const h = t.h * k * PT; const s = t.s.replace(/[\\()]/g, m => '\\' + m).replace(/[^\x20-\x7e]/g, '?');
    const x = (t.x * k + ox) * PT, y = Hp - (t.y * k + oy) * PT;
    c += st.flipCm ? `BT /F1 ${f(h)} Tf 1 0 0 -1 ${f(x)} ${f((t.y * k + oy) * PT)} Tm (${s}) Tj ET\n` : `BT /F1 ${f(h)} Tf 1 0 0 1 ${f(x)} ${f(y)} Tm (${s}) Tj ET\n`; }
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(Wp)} ${f(Hp)}] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${c.length} >>\nstream\n${c}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  let out = '%PDF-1.4\n'; const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const u = new Uint8Array(out.length); for (let i = 0; i < out.length; i++) u[i] = out.charCodeAt(i) & 255; return u;
}
function isAxisRect(p: number[][]) { for (let i = 0; i < 4; i++) { const a = p[i], b = p[(i + 1) % 4]; if (Math.abs(a[0] - b[0]) > 1e-6 && Math.abs(a[1] - b[1]) > 1e-6) return false; } return true; }
