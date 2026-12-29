// SVG (HYDRA part symbols, and HYDRA's own sheet drawings in tests) → the common vector form.
import { type Vec, type Path, type M, I6, mul, ap, mscale, cubic, quad, arc, bbOf, bbUnion } from './vec';

const num = (s: string | null, d = 0) => { const v = parseFloat(s ?? ''); return isFinite(v) ? v : d; };
export const isDark = (c: string | null | undefined) => {
  if (!c) return false; c = c.trim().toLowerCase(); if (c === 'none' || c === 'transparent' || c.startsWith('url(')) return false;
  if (c === 'white' || c === '#fff' || c === '#ffffff') return false;
  let r = 0, g = 0, b = 0; const h = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/); const m = c.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/);
  if (h) { const x = h[1].length === 3 ? h[1].split('').map(q => q + q).join('') : h[1]; r = parseInt(x.slice(0, 2), 16); g = parseInt(x.slice(2, 4), 16); b = parseInt(x.slice(4, 6), 16); }
  else if (m) { r = +m[1]; g = +m[2]; b = +m[3]; } else return true; // named colours other than white: treat as ink
  return (0.299 * r + 0.587 * g + 0.114 * b) < 200;
};
export function parseTransform(s: string | null): M {
  let m = I6; if (!s) return m; const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g; let r: RegExpExecArray | null;
  while ((r = re.exec(s))) { const a = r[2].split(/[\s,]+/).filter(Boolean).map(Number); let n: M = I6;
    if (r[1] === 'matrix') n = a.slice(0, 6); else if (r[1] === 'translate') n = [1, 0, 0, 1, a[0] || 0, a[1] || 0];
    else if (r[1] === 'scale') n = [a[0], 0, 0, a[1] ?? a[0], 0, 0];
    else if (r[1] === 'rotate') { const t = (a[0] || 0) * Math.PI / 180, c = Math.cos(t), si = Math.sin(t); n = [c, si, -si, c, 0, 0]; if (a.length >= 3) n = mul(mul([1, 0, 0, 1, a[1], a[2]], n), [1, 0, 0, 1, -a[1], -a[2]]); }
    else if (r[1] === 'skewX') n = [1, 0, Math.tan(a[0] * Math.PI / 180), 1, 0, 0]; else if (r[1] === 'skewY') n = [1, Math.tan(a[0] * Math.PI / 180), 0, 1, 0, 0];
    m = mul(m, n); }
  return m;
}
// SVG path data → sub-paths in local coordinates
export function pathData(d: string): { pts: number[][]; closed: boolean; curved: boolean }[] {
  const toks = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || []; let i = 0; const out: { pts: number[][]; closed: boolean; curved: boolean }[] = [];
  let cur: { pts: number[][]; closed: boolean; curved: boolean } | null = null; let x = 0, y = 0, sx = 0, sy = 0, cmd = '', lc: number[] | null = null, lq: number[] | null = null;
  const n = () => +toks[i++]; const isNum = () => i < toks.length && !/[a-zA-Z]/.test(toks[i]);
  const start = (px: number, py: number) => { cur = { pts: [[px, py]], closed: false, curved: false }; out.push(cur); sx = px; sy = py; };
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++]; else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
    if (C === 'Z') { if (cur) { (cur as any).closed = true; x = sx; y = sy; } cur = null; lc = lq = null; continue; }
    if (!isNum()) continue;
    do {
      if (C === 'M') { const px = n() + (rel ? x : 0), py = n() + (rel ? y : 0); x = px; y = py; start(x, y); cmd = rel ? 'l' : 'L'; lc = lq = null; break; }
      if (!cur) start(x, y);
      const P = (cur as any).pts as number[][];
      if (C === 'L') { x = n() + (rel ? x : 0); y = n() + (rel ? y : 0); P.push([x, y]); lc = lq = null; }
      else if (C === 'H') { x = n() + (rel ? x : 0); P.push([x, y]); lc = lq = null; }
      else if (C === 'V') { y = n() + (rel ? y : 0); P.push([x, y]); lc = lq = null; }
      else if (C === 'C' || C === 'S') { let c1: number[]; if (C === 'C') { c1 = [n() + (rel ? x : 0), n() + (rel ? y : 0)]; } else c1 = lc ? [2 * x - lc[0], 2 * y - lc[1]] : [x, y];
        const c2 = [n() + (rel ? x : 0), n() + (rel ? y : 0)], e = [n() + (rel ? x : 0), n() + (rel ? y : 0)]; cubic(P, [x, y], c1, c2, e); x = e[0]; y = e[1]; lc = c2; lq = null; (cur as any).curved = true; }
      else if (C === 'Q' || C === 'T') { let c1: number[]; if (C === 'Q') c1 = [n() + (rel ? x : 0), n() + (rel ? y : 0)]; else c1 = lq ? [2 * x - lq[0], 2 * y - lq[1]] : [x, y];
        const e = [n() + (rel ? x : 0), n() + (rel ? y : 0)]; quad(P, [x, y], c1, e); x = e[0]; y = e[1]; lq = c1; lc = null; (cur as any).curved = true; }
      else if (C === 'A') { const rx = n(), ry = n(), ph = n(), la = n(), sw = n(); const e = [n() + (rel ? x : 0), n() + (rel ? y : 0)]; arc(P, [x, y], rx, ry, ph, !!la, !!sw, e); x = e[0]; y = e[1]; lc = lq = null; (cur as any).curved = true; }
      else { i++; }
    } while (isNum());
  }
  return out;
}
const ellipse = (cx: number, cy: number, rx: number, ry: number) => { const pts: number[][] = []; const n = 48; for (let k = 0; k < n; k++) { const t = k / n * 2 * Math.PI; pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]); } return pts; };

type Style = { fill: string; stroke: string; sw: number; dash: boolean };
export function svgToVec(svg: string, opts: { texts?: boolean } = {}): Vec {
  const doc = new DOMParser().parseFromString(svg.trim().startsWith('<svg') ? svg : `<svg xmlns="http://www.w3.org/2000/svg">${svg}</svg>`, 'image/svg+xml');
  const v: Vec = { paths: [], texts: [], bb: [0, 0, 0, 0], images: 0, imageArea: 0, page: [0, 0] };
  const walk = (el: Element, m: M, st: Style) => {
    const tag = el.tagName.replace(/^.*:/, '').toLowerCase();
    if (el.getAttribute('display') === 'none' || el.getAttribute('visibility') === 'hidden') return;
    if (['defs', 'title', 'style', 'clippath', 'mask', 'metadata', 'desc', 'marker', 'pattern', 'symbol'].includes(tag)) return;
    const s2: Style = { fill: el.getAttribute('fill') ?? st.fill, stroke: el.getAttribute('stroke') ?? st.stroke, sw: el.hasAttribute('stroke-width') ? num(el.getAttribute('stroke-width'), st.sw) : st.sw,
      dash: el.hasAttribute('stroke-dasharray') ? !/^\s*(none|0)?\s*$/.test(el.getAttribute('stroke-dasharray') || '') : st.dash };
    const sty = el.getAttribute('style'); if (sty) sty.split(';').forEach(kv => { const [k, val] = kv.split(':').map(q => q && q.trim()); if (!k || val == null) return;
      if (k === 'fill') s2.fill = val; else if (k === 'stroke') s2.stroke = val; else if (k === 'stroke-width') s2.sw = num(val, s2.sw); else if (k === 'stroke-dasharray') s2.dash = !/^(none|0)?$/.test(val); else if (k === 'display' && val === 'none') s2.fill = s2.stroke = 'none'; });
    let mm = mul(m, parseTransform(el.getAttribute('transform')));
    if (tag === 'svg' && el.parentElement && el.hasAttribute('viewBox')) { // nested svg: x/y/width/height + viewBox
      const vb = (el.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number); const W = num(el.getAttribute('width'), vb[2]), H = num(el.getAttribute('height'), vb[3]);
      if (vb.length === 4 && vb[2] && vb[3]) mm = mul(mm, [W / vb[2], 0, 0, H / vb[3], num(el.getAttribute('x')) - vb[0] * W / vb[2], num(el.getAttribute('y')) - vb[1] * H / vb[3]]); }
    const add = (subs: { pts: number[][]; closed: boolean; curved: boolean }[], forceClosed = false) => {
      const fill = isDark(s2.fill), stroke = isDark(s2.stroke) && s2.sw > 0; if (!fill && !stroke) return;
      for (const sp of subs) { if (sp.pts.length < 2) continue; v.paths.push({ pts: sp.pts.map(p => ap(mm, p[0], p[1])), closed: sp.closed || forceClosed, curved: sp.curved, stroke, fill: fill && (sp.closed || forceClosed || sp.pts.length > 2), w: s2.sw * mscale(mm), dash: s2.dash }); }
    };
    switch (tag) {
      case 'path': add(pathData(el.getAttribute('d') || '')); break;
      case 'rect': { const x = num(el.getAttribute('x')), y = num(el.getAttribute('y')), w = num(el.getAttribute('width')), h = num(el.getAttribute('height')); if (w > 0 && h > 0) add([{ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true, curved: false }]); break; }
      case 'line': add([{ pts: [[num(el.getAttribute('x1')), num(el.getAttribute('y1'))], [num(el.getAttribute('x2')), num(el.getAttribute('y2'))]], closed: false, curved: false }]); break;
      case 'polyline': case 'polygon': { const a = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number); const pts: number[][] = []; for (let k = 0; k + 1 < a.length; k += 2) pts.push([a[k], a[k + 1]]); add([{ pts, closed: tag === 'polygon', curved: false }]); break; }
      case 'circle': { const r = num(el.getAttribute('r')); if (r > 0) add([{ pts: ellipse(num(el.getAttribute('cx')), num(el.getAttribute('cy')), r, r), closed: true, curved: true }]); break; }
      case 'ellipse': { const rx = num(el.getAttribute('rx')), ry = num(el.getAttribute('ry')); if (rx > 0 && ry > 0) add([{ pts: ellipse(num(el.getAttribute('cx')), num(el.getAttribute('cy')), rx, ry), closed: true, curved: true }]); break; }
      case 'text': { if (opts.texts) { const s = (el.textContent || '').trim(); if (s) { const fs = num(el.getAttribute('font-size'), 3); const p = ap(mm, num(el.getAttribute('x')), num(el.getAttribute('y'))); const h = fs * mscale(mm);
        const anc = el.getAttribute('text-anchor'); const w = s.length * h * 0.55; v.texts.push({ s, x: p[0] - (anc === 'middle' ? w / 2 : anc === 'end' ? w : 0), y: p[1], h, ang: 0, w }); } } return; }
    }
    for (const c of Array.from(el.children)) walk(c, mm, s2);
  };
  walk(doc.documentElement, I6, { fill: '#000', stroke: 'none', sw: 1, dash: false });
  let b: number[] | null = null; for (const p of v.paths) { const q = bbOf(p.pts); b = b ? bbUnion(b, q) : q; } v.bb = b || [0, 0, 0, 0];
  return v;
}
