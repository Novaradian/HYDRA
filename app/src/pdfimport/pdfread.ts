// Reads the drawn content of a PDF page with pdf.js (lib/hydra-pdf.js, loaded only when a PDF is imported, works from
// file:// and in HYDRA.exe; the PDF never leaves the PC). Output: the common vector form in mm, y down.
import { type Vec, type Path, type M, I6, mul, ap, mscale, cubic, quad, bbOf, bbUnion, dist } from './vec';

export async function pdfjs(): Promise<any> {
  const g: any = globalThis; if (g.HYDRA_PDFJS) return g.HYDRA_PDFJS;
  await new Promise<void>((res, rej) => { const s = document.createElement('script'); s.src = 'lib/hydra-pdf.js'; s.onload = () => res(); s.onerror = () => rej(new Error('The PDF reader (lib/hydra-pdf.js) is missing from this HYDRA folder')); document.head.appendChild(s); });
  if (!g.HYDRA_PDFJS) throw new Error('The PDF reader did not start'); return g.HYDRA_PDFJS;
}
export async function openPdf(data: Uint8Array) {
  const lib = await pdfjs();
  const task = lib.getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
  try { return await task.promise; } catch (e: any) { if (/password/i.test(String(e?.name) + String(e?.message))) throw new Error('This PDF is protected with a password. Open it in a PDF viewer, save a copy without the password, and import that.'); throw new Error('This file could not be read as a PDF (' + (e?.message || e) + ')'); }
}
const MM = 25.4 / 72;
const colorDark = (c: any): boolean => {
  if (c == null) return true;
  if (typeof c === 'string') { const h = c.match(/^#([0-9a-f]{6})/i); if (!h) return true; const r = parseInt(h[1].slice(0, 2), 16), g = parseInt(h[1].slice(2, 4), 16), b = parseInt(h[1].slice(4, 6), 16); return 0.299 * r + 0.587 * g + 0.114 * b < 200; }
  if (c.length >= 3) return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] < 200; return true;
};

export async function pageVec(doc: any, pageNo: number): Promise<Vec> {
  const lib = await pdfjs(); const OPS = lib.OPS; const page = await doc.getPage(pageNo);
  const vp = page.getViewport({ scale: MM }); const VT: M = Array.from(vp.transform) as M;
  const ol = await page.getOperatorList();
  type St = { ctm: M; lw: number; dash: boolean; sc: boolean; fc: boolean };
  let st: St = { ctm: I6, lw: 1, dash: false, sc: true, fc: true }; const stack: St[] = [];
  const v: Vec = { paths: [], texts: [], bb: [0, 0, vp.width, vp.height], images: 0, imageArea: 0, page: [vp.width, vp.height] };
  const paint = (op: number, data: any) => {
    const strokeOps = [OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke];
    const fillOps = [OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke];
    const stroke = strokeOps.includes(op) && st.sc, fill = fillOps.includes(op) && st.fc; if (!stroke && !fill) return;
    const closeAll = [OPS.closeStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(op);
    const m = mul(VT, st.ctm); const w = Math.max(st.lw * mscale(m), 0.08);
    const d: ArrayLike<number> = data; let i = 0; const first = v.paths.length; let cur: Path | null = null; let x = 0, y = 0, sx = 0, sy = 0;
    const P = (px: number, py: number) => ap(m, px, py);
    const begin = () => { cur = { pts: [P(x, y)], closed: false, curved: false, stroke, fill, w, dash: st.dash }; v.paths.push(cur); };
    while (i < d.length) { const o = d[i++];
      if (o === 0) { x = d[i++]; y = d[i++]; sx = x; sy = y; cur = null; begin(); }
      else if (o === 1) { if (!cur) begin(); x = d[i++]; y = d[i++]; (cur as any).pts.push(P(x, y)); }
      else if (o === 2) { if (!cur) begin(); const c1 = P(d[i++], d[i++]), c2 = P(d[i++], d[i++]); const p0 = P(x, y); x = d[i++]; y = d[i++]; cubic((cur as any).pts, p0, c1, c2, P(x, y)); (cur as any).curved = true; }
      else if (o === 3) { if (!cur) begin(); const c1 = P(d[i++], d[i++]); const p0 = P(x, y); x = d[i++]; y = d[i++]; quad((cur as any).pts, p0, c1, P(x, y)); (cur as any).curved = true; }
      else if (o === 4) { if (cur) (cur as any).closed = true; x = sx; y = sy; cur = null; }
      else break; }
    if (closeAll || fill) for (let k = first; k < v.paths.length; k++) v.paths[k].closed = true; // a fill closes its sub-paths
  };
  const A = ol.argsArray, F = ol.fnArray;
  for (let k = 0; k < F.length; k++) { const f = F[k], a = A[k];
    switch (f) {
      case OPS.save: stack.push({ ...st }); break;
      case OPS.restore: st = stack.pop() || st; break;
      case OPS.transform: st.ctm = mul(st.ctm, a as M); break;
      case OPS.paintFormXObjectBegin: stack.push({ ...st }); if (a && a[0]) st.ctm = mul(st.ctm, Array.from(a[0]) as M); break;
      case OPS.paintFormXObjectEnd: st = stack.pop() || st; break;
      case OPS.setLineWidth: st.lw = a[0]; break;
      case OPS.setDash: st.dash = !!(a[0] && a[0].length && Array.from(a[0] as number[]).some((q: number) => q > 0)); break;
      case OPS.setGState: for (const [key, val] of a[0] || []) { if (key === 'LW') st.lw = val; else if (key === 'D') st.dash = !!(val && val[0] && val[0].length); } break;
      case OPS.setStrokeRGBColor: st.sc = colorDark(a[0]); break;
      case OPS.setFillRGBColor: st.fc = colorDark(a[0]); break;
      case OPS.setStrokeGray: st.sc = (a[0] ?? 0) < 0.78; break;
      case OPS.setFillGray: st.fc = (a[0] ?? 0) < 0.78; break;
      case OPS.setStrokeCMYKColor: st.sc = (a[3] ?? 0) > 0.2 || (a[0] + a[1] + a[2]) > 0.6; break;
      case OPS.setFillCMYKColor: st.fc = (a[3] ?? 0) > 0.2 || (a[0] + a[1] + a[2]) > 0.6; break;
      case OPS.constructPath: { const op = a[0], data = a[1] && a[1][0]; if (data && op !== OPS.endPath) paint(op, data); break; }
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject: case OPS.paintImageXObjectRepeat: {
        const m = mul(VT, st.ctm); const c = [ap(m, 0, 0), ap(m, 1, 0), ap(m, 1, 1), ap(m, 0, 1)]; const b = bbOf(c); v.images++; v.imageArea += (b[2] - b[0]) * (b[3] - b[1]); break; }
    } }
  // text (real text only; text drawn as outlines stays as shapes)
  const tc = await page.getTextContent();
  for (const it of tc.items as any[]) { const s = String(it.str || '').trim(); if (!s) continue; const t = it.transform as number[];
    const m = mul(VT, t as M); const p = ap(m, 0, 0); const h = Math.hypot(m[2], m[3]); const ang = Math.round(Math.atan2(m[1], m[0]) * 180 / Math.PI);
    v.texts.push({ s, x: p[0], y: p[1], h, ang, w: (it.width || s.length * 0.55 * Math.hypot(t[2], t[3])) * MM }); }
  return tidy(v);
}

// filled thin bars (some CAD programs draw thick lines this way) become lines; empty pieces go
export function tidy(v: Vec): Vec {
  const out: Path[] = [];
  for (const p of v.paths) {
    let pts = p.pts.filter((q, i) => !i || dist(q, p.pts[i - 1]) > 1e-4); if (p.closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-4) pts = pts.slice(0, -1);
    if (pts.length < 2) continue;
    if (p.fill && !p.stroke && !p.curved && pts.length === 4) {
      const e = [dist(pts[0], pts[1]), dist(pts[1], pts[2]), dist(pts[2], pts[3]), dist(pts[3], pts[0])]; const sh = Math.min(e[0], e[1]), lo = Math.max(e[0], e[1]);
      if (sh < 1.2 && lo > 4 * sh && Math.abs(e[0] - e[2]) < 0.05 * lo + 0.02 && Math.abs(e[1] - e[3]) < 0.05 * lo + 0.02) {
        const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const c = e[0] < e[1] ? [mid(pts[0], pts[1]), mid(pts[2], pts[3])] : [mid(pts[1], pts[2]), mid(pts[3], pts[0])];
        out.push({ pts: c, closed: false, curved: false, stroke: true, fill: false, w: sh, dash: false }); continue; } }
    // a circle or arc written as many short straight pieces counts as a curve
    let curved = p.curved; if (!curved && pts.length >= 8) { const b = bbOf(pts); const D = Math.max(b[2] - b[0], b[3] - b[1]); let mx = 0; for (let i = 1; i < pts.length; i++) mx = Math.max(mx, dist(pts[i], pts[i - 1])); curved = mx < 0.3 * D; }
    out.push({ ...p, pts, curved });
  }
  v.paths = out; let b: number[] | null = null; for (const p of out) { const q = bbOf(p.pts); b = b ? bbUnion(b, q) : q; } if (b) v.bb = b; return v;
}
