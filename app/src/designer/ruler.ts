// Grid ruler (drawing zones) and reference lines.
// The ruler runs along the edges of the canvas: column zones 1, 2, 3 … along the top and bottom, row zones A, B, C …
// along the left and right (ISO 5457 / EPLAN drawing zones). A pin dropped on the ruler makes a reference line across
// the sheet: vertical from the top / bottom ruler, horizontal from the left / right ruler. Lines belong to the machine
// (the project's machine node), so every sheet of that machine shows the same set and they are saved with it; another
// machine (project) keeps its own set. A sheet that belongs to no machine keeps its own set on the sheet.
// Every change is one Undo step.
import * as S from '../store';
import { uid } from '../util';
import { ZONES, drawArea, isInfinite, worldOf, r2, type Sheet } from './model';

export type LineStyle = 'solid' | 'dashed' | 'dotted' | 'dashdot';
export type RefLine = { id: string; dir: 'h' | 'v'; pos: number; tag: string; opacity: number; style: LineStyle; color: string; weight: number; on: boolean };
// cols / rows: zone counts on paper (unset = ISO 5457 for the paper size); zone: zone size on an infinite canvas (mm)
export type RulerSet = { lines: RefLine[]; cols?: number; rows?: number; zone?: number };

export const STYLES: [LineStyle, string][] = [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['dashdot', 'Dash-dot']];
// line colours from the app's own palette (accent, ink, warning, ok)
export const COLORS: [string, string][] = [['#0A64C2', 'Accent'], ['#1B2633', 'Ink'], ['#B45309', 'Amber'], ['#15803D', 'Green'], ['#B42318', 'Red'], ['#5B6878', 'Grey']];
export const DEF_LINE = { opacity: 0.6, style: 'dashed' as LineStyle, color: '#0A64C2', weight: 0.35 };
export const dashOf = (st: LineStyle, w = 0.35) => { const k = Math.max(0.6, w / 0.35); return st === 'dashed' ? `${r2(4 * k)} ${r2(2 * k)}` : st === 'dotted' ? `${r2(0.5 * k)} ${r2(1.5 * k)}` : st === 'dashdot' ? `${r2(6 * k)} ${r2(1.5 * k)} ${r2(1 * k)} ${r2(1.5 * k)}` : ''; };

// ---------- preferences (Preferences › Designer) ----------
export function dprefs(p = S.prefs.value) {
  const d = p.designer || {};
  return { autoConnect: d.autoConnect !== false, ruler: d.ruler !== false, refLines: d.refLines !== false, hideSim: !!d.refHideSim, hidePrint: !!d.refHidePrint, xrefText: d.xrefText !== false };
}
export function setDPref(k: keyof NonNullable<S.Prefs['designer']>, v: boolean) { const p = S.prefs.value; S.savePrefs({ ...p, designer: { ...(p.designer || {}), [k]: v } }); }

// ---------- owner: the machine that holds the sheet ----------
export function ownerOf(p: any, sheetId: string): { kind: 'node' | 'sheet'; id: string } {
  let n = p?.nodes?.[sheetId]; const seen = new Set<string>();
  while (n && !seen.has(n.id)) { seen.add(n.id); if (n.type === 'machine') return { kind: 'node', id: n.id }; n = n.parent ? p.nodes[n.parent] : null; }
  return { kind: 'sheet', id: sheetId };
}
const EMPTY: RulerSet = { lines: [] };
export function rulerOf(p: any, sheetId: string): RulerSet {
  const o = ownerOf(p, sheetId); const r = o.kind === 'node' ? p?.nodes?.[o.id]?.ruler : p?.circuits?.[sheetId]?.ruler;
  return r && Array.isArray(r.lines) ? r : EMPTY;
}
/** sheets that share this sheet's reference lines */
export function sheetsSharing(p: any, sheetId: string): string[] {
  const o = ownerOf(p, sheetId); if (o.kind === 'sheet') return [sheetId];
  return Object.values(p?.nodes || {}).filter((n: any) => n.type === 'sheet' && ownerOf(p, n.id).id === o.id).map((n: any) => n.id);
}
function edit(sheetId: string, label: string, fn: (r: RulerSet) => void) {
  S.mutate(label, d => { const o = ownerOf(d, sheetId); const host: any = o.kind === 'node' ? d.nodes[o.id] : d.circuits[sheetId]; if (!host) return;
    if (!host.ruler || !Array.isArray(host.ruler.lines)) host.ruler = { lines: [] }; fn(host.ruler); });
}
export function addLine(sheetId: string, dir: 'h' | 'v', pos: number, tag = '') {
  const id = uid('rl'); edit(sheetId, dir === 'v' ? 'Add vertical reference line' : 'Add horizontal reference line', r => { r.lines.push({ id, dir, pos: r2(pos), tag, on: true, ...DEF_LINE }); }); return id;
}
export const moveLine = (sheetId: string, id: string, pos: number) => edit(sheetId, 'Move reference line', r => { const l = r.lines.find(x => x.id === id); if (l) l.pos = r2(pos); });
export const setLine = (sheetId: string, id: string, patch: Partial<RefLine>, label = 'Edit reference line') => edit(sheetId, label, r => { const l = r.lines.find(x => x.id === id); if (l) Object.assign(l, patch); });
export const deleteLine = (sheetId: string, id: string) => edit(sheetId, 'Delete reference line', r => { r.lines = r.lines.filter(x => x.id !== id); });
export const setAll = (sheetId: string, on: boolean) => edit(sheetId, on ? 'Show all reference lines' : 'Hide all reference lines', r => { r.lines.forEach(l => { l.on = on; }); });
export const setZones = (sheetId: string, z: { cols?: number; rows?: number; zone?: number }) => edit(sheetId, 'Ruler zones', r => {
  (['cols', 'rows', 'zone'] as const).forEach(k => { if (!(k in z)) return; const v = z[k]; if (v == null || !(v > 0)) delete r[k]; else r[k] = Math.round(v * 100) / 100; }); });

// ---------- zones ----------
export const rowLetter = (i: number) => i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(65 + Math.floor(i / 26) - 1) + String.fromCharCode(65 + i % 26);
export type Zones = { paper: boolean; x0: number; y0: number; x1: number; y1: number; cols: number; rows: number; cw: number; rh: number };
/** zone layout of a sheet: paper → the drawing area split into columns × rows; infinite → square zones of `zone` mm from the origin */
export function zonesOf(p: any, sh: Sheet): Zones {
  const r = rulerOf(p, sh.id);
  if (isInfinite(sh)) { const z = r.zone && r.zone > 0 ? r.zone : 50; return { paper: false, x0: 0, y0: 0, x1: 0, y1: 0, cols: 0, rows: 0, cw: z, rh: z }; }
  const [x0, y0, x1, y1] = drawArea(sh); const z = ZONES[sh.size] || ZONES.A3; const [zc, zr] = sh.orient === 'portrait' ? [z[1], z[0]] : z;
  const cols = Math.max(1, Math.round(r.cols || zc)), rows = Math.max(1, Math.round(r.rows || zr));
  return { paper: true, x0, y0, x1, y1, cols, rows, cw: (x1 - x0) / cols, rh: (y1 - y0) / rows };
}
/** zone counts for the sheet frame (only when the machine overrides ISO 5457) */
export function frameZones(p: any, sh: Sheet): [number, number] | undefined { const r = rulerOf(p, sh.id); if (isInfinite(sh) || (!r.cols && !r.rows)) return undefined; const z = zonesOf(p, sh); return [z.cols, z.rows]; }
export function colAt(z: Zones, x: number) { if (!z.paper) return Math.floor(x / z.cw) + 1; return Math.max(1, Math.min(z.cols, Math.floor((x - z.x0) / z.cw) + 1)); }
export function rowAt(z: Zones, y: number) { if (!z.paper) { const i = Math.floor(y / z.rh); return i >= 0 ? rowLetter(i) : '-' + rowLetter(-i - 1); } return rowLetter(Math.max(0, Math.min(z.rows - 1, Math.floor((y - z.y0) / z.rh)))); }
export function zoneAt(p: any, sh: Sheet, x: number, y: number) { const z = zonesOf(p, sh); return `${colAt(z, x)}${rowAt(z, y)}`; }
/** column (or row) zone segments that overlap [a, b]: [start, end, label] in world mm */
export function segments(z: Zones, axis: 'x' | 'y', a: number, b: number): [number, number, string][] {
  const out: [number, number, string][] = [];
  if (z.paper) { const n = axis === 'x' ? z.cols : z.rows, s = axis === 'x' ? z.x0 : z.y0, w = axis === 'x' ? z.cw : z.rh;
    for (let i = 0; i < n; i++) { const u = s + i * w, v = u + w; if (v >= a && u <= b) out.push([u, v, axis === 'x' ? String(i + 1) : rowLetter(i)]); } return out; }
  const w = axis === 'x' ? z.cw : z.rh; const i0 = Math.floor(a / w), i1 = Math.ceil(b / w); if (i1 - i0 > 400) return out;
  for (let i = i0; i < i1; i++) out.push([i * w, (i + 1) * w, axis === 'x' ? String(i + 1) : (i >= 0 ? rowLetter(i) : '-' + rowLetter(-i - 1))]);
  return out;
}

// ---------- drawing ----------
const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** should reference lines show? where: 'canvas' (sim: simulation running on it) or 'print' (every export and print) */
export function linesShown(where: 'canvas' | 'print', simOn = false) { const d = dprefs(); if (!d.refLines) return false; if (where === 'print') return !d.hidePrint; return !(simOn && d.hideSim); }
/** SVG of the reference lines across the rectangle [x0, y0, x1, y1]; their tags sit at the top / left end */
export function linesSvg(lines: RefLine[], box: number[], font = 'IBM Plex Sans, Arial, sans-serif', k = 1) {
  const [x0, y0, x1, y1] = box; let o = '';
  lines.filter(l => l.on).forEach(l => {
    const w = r2((l.weight || 0.35) * k); const da = dashOf(l.style, (l.weight || 0.35) * k); const op = Math.max(0.05, Math.min(1, l.opacity ?? 0.6));
    const at = `stroke="${esc(l.color || DEF_LINE.color)}" stroke-width="${w}"${da ? ` stroke-dasharray="${da}"` : ''}${l.style === 'dotted' ? ' stroke-linecap="round"' : ''}`;
    if (l.dir === 'v') { if (l.pos < x0 || l.pos > x1) return; o += `<g data-refline="${esc(l.id)}" opacity="${op}"><line x1="${r2(l.pos)}" y1="${r2(y0)}" x2="${r2(l.pos)}" y2="${r2(y1)}" ${at}/>` + (l.tag ? `<text x="${r2(l.pos + 1.2 * k)}" y="${r2(y0 + 4 * k)}" font-size="${r2(2.6 * k)}" fill="${esc(l.color || DEF_LINE.color)}" font-family="${font}">${esc(l.tag)}</text>` : '') + '</g>'; }
    else { if (l.pos < y0 || l.pos > y1) return; o += `<g data-refline="${esc(l.id)}" opacity="${op}"><line x1="${r2(x0)}" y1="${r2(l.pos)}" x2="${r2(x1)}" y2="${r2(l.pos)}" ${at}/>` + (l.tag ? `<text x="${r2(x0 + 1.5 * k)}" y="${r2(l.pos - 1 * k)}" font-size="${r2(2.6 * k)}" fill="${esc(l.color || DEF_LINE.color)}" font-family="${font}">${esc(l.tag)}</text>` : '') + '</g>'; }
  });
  return o;
}
/** reference lines for an export of this sheet (paper: across the paper; infinite: across the exported view) */
export function exportLinesSvg(p: any, sh: Sheet, view: number[], font?: string) {
  if (!linesShown('print')) return ''; const r = rulerOf(p, sh.id); if (!r.lines.length) return '';
  const box = isInfinite(sh) ? [view[0], view[1], view[0] + view[2], view[1] + view[3]] : [0, 0, ...worldOf(sh)];
  return `<g data-layer="REFLINES">${linesSvg(r.lines, box, font, sh.scale || 1)}</g>`;
}

// the reference line picked on the ruler (highlighted on the canvas and in the Reference lines list)
import { signal } from '@preact/signals';
export const refSel = signal<string | null>(null);
