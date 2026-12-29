// Valve operators drawn as HYDRA symbol entities (mm, y-up) on the left / right face of a library valve body.
// The standard kinds are the Valve Creator's own operator chain (same proportions as HYDRA's stock valves);
// the 65 symbol-zip operators are the Valve Creator v2 glyphs (local u outward from the box face, v down from the lane centre).
import GLYPHS from './glyphs.json';
import type { Ent, Port } from '../symbols';

export type Glyph = { src: string; type: string; label: string; cat: string; g: any[]; len: number; vmin: number; vmax: number; cps?: number[][] };
export type Op = { type: string; kind?: string; stage?: string; override?: string; glyph?: string };
const M = 5, AH = .58, AW = .2;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
// glyphs added by imported libraries (operators.json of a library zip) join the built-in set
export const glyphs: Record<string, Glyph> = { ...(GLYPHS as any) };
export const addGlyphs = (g: Record<string, Glyph>) => { Object.entries(g || {}).forEach(([k, v]) => { if (!glyphs[k]) glyphs[k] = v; }); };

let n = 0;
const base = (o: any): Ent => ({ id: 'op' + (n++), layer: 'L0', group: null, stroke: null, line_type: null, color: null, hidden: false, locked: false, ...o });

// ---------- the operator choices offered on a placed library valve ----------
export const STD_OPS: { code: string; label: string; cat: string; op: Op }[] = [
  { code: 'spring', label: 'Spring', cat: 'Spring & detent', op: { type: 'spring' } },
  { code: 'detent', label: 'Detent', cat: 'Spring & detent', op: { type: 'detent' } },
  { code: 'solenoid', label: 'Solenoid', cat: 'Electrical', op: { type: 'solenoid', stage: 'direct', override: 'none' } },
  { code: 'solenoid.o', label: 'Solenoid with manual override', cat: 'Electrical', op: { type: 'solenoid', stage: 'direct', override: 'push' } },
  { code: 'solenoid.p', label: 'Solenoid, pilot operated', cat: 'Electrical', op: { type: 'solenoid', stage: 'pilot', override: 'none' } },
  { code: 'proportional', label: 'Proportional solenoid', cat: 'Electrical', op: { type: 'proportional', stage: 'direct', override: 'none' } },
  { code: 'servo', label: 'Servo (torque motor)', cat: 'Electrical', op: { type: 'servo' } },
  { code: 'pilot', label: 'Hydraulic pilot', cat: 'Pilot', op: { type: 'pilot' } },
  ...(['general', 'pushbutton', 'lever', 'pedal', 'plunger', 'roller'] as const).map(k => ({ code: 'manual:' + k, label: ({ general: 'Manual, general', pushbutton: 'Push button', lever: 'Lever', pedal: 'Pedal', plunger: 'Plunger', roller: 'Roller' } as any)[k], cat: k === 'plunger' || k === 'roller' ? 'Mechanical' : 'Manual', op: { type: 'manual', kind: k } }))
];
export function opOfCode(code: string): Op | null {
  const s = STD_OPS.find(x => x.code === code); if (s) return { ...s.op };
  if (code.startsWith('g:')) { const k = code.slice(2), G = glyphs[k]; if (!G) return null; return { type: G.type, glyph: k, ...(G.type === 'manual' ? { kind: 'general' } : {}), ...(G.type === 'solenoid' || G.type === 'proportional' ? { stage: 'direct', override: 'none' } : {}) }; }
  return null;
}
export function codeOfOp(o: Op): string {
  if (o.glyph) return 'g:' + o.glyph;
  if (o.type === 'manual') return 'manual:' + (o.kind || 'general');
  if (o.type === 'solenoid') return o.stage === 'pilot' ? 'solenoid.p' : o.override === 'push' ? 'solenoid.o' : 'solenoid';
  return o.type;
}
export const opLabel = (code: string) => STD_OPS.find(x => x.code === code)?.label || (code.startsWith('g:') ? glyphs[code.slice(2)]?.label || code : code);
export const opCat = (code: string) => STD_OPS.find(x => x.code === code)?.cat || (code.startsWith('g:') ? glyphs[code.slice(2)]?.cat || 'Other' : 'Other');
// every choice: standard kinds first, then the zip glyphs
export const allOpCodes = () => [...STD_OPS.map(x => x.code), ...Object.keys(glyphs).map(k => 'g:' + k)];
// variant id: <item id>~<left codes joined by +>|<right codes joined by +>   (ids never contain ~)
export const opsKey = (left: Op[], right: Op[]) => left.map(codeOfOp).join('+') + '|' + right.map(codeOfOp).join('+');
export function parseOpsKey(k: string): { left: Op[]; right: Op[] } | null {
  const [a, b] = k.split('|'); if (b == null) return null;
  const side = (s: string) => s ? s.split('+').map(opOfCode) : [];
  const left = side(a), right = side(b); if (left.some(x => !x) || right.some(x => !x)) return null;
  return { left: left as Op[], right: right as Op[] };
}

// ---------- drawing (port of the Valve Creator's opChain / drawChain, in M units, y down) ----------
type El = { k: string; u0: number; u1: number;[x: string]: any };
function chain(op: Op, h: number): { els: El[]; len: number } {
  const els: El[] = []; let u = 0;
  if (op.glyph && glyphs[op.glyph]) { const G = glyphs[op.glyph]; const s = Math.min(1, (h * .94) / Math.max(.01, G.vmax - G.vmin)); els.push({ k: 'glyph', u0: 0, u1: G.len * s, G, s }); return { els, len: G.len * s }; }
  const tri = () => { const t = Math.min(.45, .36 * h); els.push({ k: 'tri', u0: u, u1: u + .9, t }); u += .9; };
  const sol = (prop: boolean) => { const s = Math.min(1.9, .82 * h); els.push({ k: prop ? 'prop' : 'sol', u0: u, u1: u + 1.3, s }); u += 1.3; };
  switch (op.type) {
    case 'spring': els.push({ k: 'spring', u0: 0, u1: 2, a: Math.min(.5, .34 * h) }); u = 2; break;
    case 'detent': els.push({ k: 'detent', u0: 0, u1: 1.8, hh: Math.min(.7, .42 * h) }); u = 1.8; break;
    case 'pilot': tri(); break;
    case 'solenoid': case 'proportional':
      if (op.stage === 'pilot') tri();
      sol(op.type === 'proportional');
      if (op.override === 'push') { els.push({ k: 'ovr', u0: u, u1: u + .55, b: Math.min(.42, .3 * h) }); u += .55; }
      break;
    case 'servo': tri(); sol(true); els.push({ k: 'tm', u0: u, u1: u + .9, s: Math.min(1.2, .6 * h) }); u += .9; break;
    case 'manual': { const k = op.kind || 'general'; const R = ({ general: 1.3, pushbutton: 1.15, lever: 1.1, pedal: 1.0, plunger: 1.2, roller: .95 } as any)[k] ?? 1.3;
      els.push({ k: 'man', kind: k, u0: 0, u1: R, h }); u = R + (({ general: 0, pushbutton: .45, lever: .6, pedal: .6, plunger: .25, roller: .8 } as any)[k] ?? 0); break; }
  }
  return { els, len: u };
}
class Pen {
  e: Ent[] = []; constructor(public ox: number, public oy: number) { }
  P(x: number, y: number): [number, number] { return [r3(this.ox + x * M), r3(this.oy - y * M)]; }
  line(x1: number, y1: number, x2: number, y2: number, dashed = false) { const a = this.P(x1, y1), b = this.P(x2, y2); this.e.push(base({ type: 'line', x1: a[0], y1: a[1], x2: b[0], y2: b[1], ...(dashed ? { line_type: 'dashed' } : {}) })); }
  poly(pts: number[][], closed = false, fill = false) { this.e.push(base({ type: 'poly', pts: pts.map(p => this.P(p[0], p[1])), closed, ...(fill ? { fill: true } : {}) })); }
  rect(x: number, y: number, w: number, h: number) { const a = this.P(x, y + h); this.e.push(base({ type: 'rect', x: a[0], y: a[1], w: r3(w * M), h: r3(h * M) })); }
  circ(cx: number, cy: number, r: number, fill = false) { const c = this.P(cx, cy); this.e.push(base({ type: 'circle', cx: c[0], cy: c[1], r: r3(r * M), ...(fill ? { fill: true } : {}) })); }
  arc(cx: number, cy: number, r: number, a0: number, a1: number) { const c = this.P(cx, cy); this.e.push(base({ type: 'arc', cx: c[0], cy: c[1], r: r3(r * M), a0, a1 })); }
  arrow(x1: number, y1: number, x2: number, y2: number) {
    const dx = x2 - x1, dy = y2 - y1, l = Math.hypot(dx, dy), ux = dx / l, uy = dy / l, bx = x2 - ux * AH, by = y2 - uy * AH;
    this.poly([[x2, y2], [bx - uy * AW, by + ux * AW], [bx + uy * AW, by - ux * AW]], true, true); this.line(x1, y1, x2 - ux * AH * .9, y2 - uy * AH * .9);
  }
}
function draw(pen: Pen, op: Op, els: El[], face: number, d: number, yc: number, npos: number, hyd: boolean) {
  const X = (u: number) => face + d * u; const res: any = {};
  for (const e of els) {
    switch (e.k) {
      case 'glyph': { const G: Glyph = e.G, k = e.s, Y = (v: number) => yc + v * k;
        G.g.forEach((p: any) => { if (p[0] === 'L') pen.line(X(p[1][0][0] * k), Y(p[1][0][1]), X(p[1][1][0] * k), Y(p[1][1][1]));
          else if (p[0] === 'P') pen.poly(p[1].map((q: number[]) => [X(q[0] * k), Y(q[1])]), !!p[2], !!p[3] && hyd);
          else if (p[0] === 'C') pen.circ(X(p[1][0] * k), Y(p[1][1]), p[2] * k, !!p[3]); });
        if (op.type === 'pilot') { const c = (G.cps || []).slice().sort((a, b) => b[0] - a[0])[0]; res.tri = { base: X(c ? c[0] * k : e.u1), yc: yc + (c ? c[1] * k : 0) }; }
        break; }
      case 'spring': { const a = e.a, us = [0, .25, .75, 1.25, 1.75, 2], vs = [0, -a, a, -a, a, 0]; pen.poly(us.map((u, i) => [X(u), yc + vs[i]])); break; }
      case 'detent': { pen.line(X(0), yc, X(e.u1), yc); const hh = e.hh, ub = 1.15, s = Math.min(.17, hh / npos * .8); const pts = [[X(ub), yc - hh]];
        for (let i = 0; i < npos; i++) { const yk = yc - hh + (i + .5) * (2 * hh / npos); pts.push([X(ub), yk - s], [X(ub + .3), yk], [X(ub), yk + s]); }
        pts.push([X(ub), yc + hh]); pen.poly(pts); break; }
      case 'tri': { const t = e.t; pen.poly([[X(e.u0), yc], [X(e.u1), yc - t], [X(e.u1), yc + t]], true, hyd); res.tri = { base: X(e.u1), yc }; break; }
      case 'sol': case 'prop': { const s = e.s, xa = Math.min(X(e.u0), X(e.u1)), xb = Math.max(X(e.u0), X(e.u1)); pen.rect(xa, yc - s / 2, xb - xa, s);
        if (e.k === 'sol') pen.line(X(e.u0), yc + s / 2, X(e.u1), yc - s / 2); else pen.arrow(X(e.u0 - .05), yc + s / 2 + .3, X(e.u1 + .05), yc - s / 2 - .3); break; }
      case 'tm': { const s = e.s, xa = Math.min(X(e.u0), X(e.u1)), xb = Math.max(X(e.u0), X(e.u1)); pen.rect(xa, yc - s / 2, xb - xa, s); pen.line(xa, yc, xb, yc); break; }
      case 'ovr': pen.line(X(e.u0), yc, X(e.u1), yc); pen.line(X(e.u1), yc - e.b, X(e.u1), yc + e.b); break;
      case 'man': { const R = e.u1, hh = e.h; pen.line(X(0), yc, X(R), yc);
        switch (e.kind) {
          case 'general': { const b = Math.min(.5, .38 * hh); pen.line(X(R), yc - b, X(R), yc + b); break; }
          case 'pushbutton': { const r = Math.min(.42, .34 * hh); pen.line(X(R), yc - r, X(R), yc + r); pen.arc(X(R), yc, r, d > 0 ? -90 : 90, d > 0 ? 90 : 270); break; }
          case 'lever': { const v = Math.min(.95, .45 * hh); pen.line(X(R), yc, X(R + .55), yc - v); pen.circ(X(R), yc, .13); break; }
          case 'pedal': { const v = Math.min(.6, .36 * hh); pen.line(X(R - .05), yc + v * .55, X(R + .6), yc - v); pen.line(X(R + .6), yc - v, X(R + .6), yc - v + .25); break; }
          case 'plunger': { const b = Math.min(.24, .2 * hh); const xa = Math.min(X(R), X(R + .25)); pen.rect(xa, yc - b, .25, 2 * b); break; }
          case 'roller': { const r = Math.min(.4, .3 * hh); pen.circ(X(R + r), yc, r); break; }
        } break; }
    }
  }
  return res;
}
// operators on the outer box faces of a valve body; returns the operator entities and any pilot ports they add (X left, Y right)
export function mountOps(bodyEnts: Ent[], left: Op[], right: Op[], npos: number, domain: string): { ents: Ent[]; ports: Port[] } {
  const R = bodyEnts.filter(e => e.type === 'rect'); if (!R.length) return { ents: [], ports: [] };
  const x0 = Math.min(...R.map(e => Math.min(e.x, e.x + e.w))), x1 = Math.max(...R.map(e => Math.max(e.x, e.x + e.w)));
  const yt = Math.max(...R.map(e => Math.max(e.y, e.y + e.h))), yb = Math.min(...R.map(e => Math.min(e.y, e.y + e.h)));
  const Hb = (yt - yb) / M, hyd = domain === 'hydraulic'; const out: Ent[] = [], ports: Port[] = [];
  ([['left', left, x0, -1], ['right', right, x1, 1]] as const).forEach(([side, ops, face, d]) => {
    if (!ops.length) return; const h = Hb / ops.length; const pen = new Pen(face, yt);
    ops.forEach((op, k) => {
      const yc = (k + .5) * h; const { els } = chain(op, h); const res = draw(pen, op, els, 0, d, yc, npos, hyd);
      if (op.type === 'pilot' && res.tri) { const xo = res.tri.base + d * .45, ybot = Hb + 1.9;
        pen.line(res.tri.base, res.tri.yc, xo, res.tri.yc, true); pen.line(xo, res.tri.yc, xo, ybot, true);
        const [px, py] = pen.P(xo, ybot); ports.push({ name: side === 'left' ? 'X' : 'Y', x: px, y: py, or: 270, role: 'pilot', domain, dir: 'in' }); }
    });
    out.push(...pen.e);
  });
  return { ents: out, ports };
}
