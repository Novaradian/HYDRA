// Drawing canvas: sheet frame, grid, zoom / pan, snapping, placing, moving, orthogonal piping, selection.
import { h, Fragment } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import * as S from '../store';
import { t } from '../i18n';
import { geomOf, xfAttr, xfBB, INK, isConn, isAsm, invXfAttr, VU, type Geom } from './geom';
import { worldOf, drawArea, frameSvg, livePts, ptsD, LINE, ENCL_DASH, ENCL_MIN, simplify, segDist, compPorts, keyValues, contentBB, isInfinite, r2, type Sheet, type Comp, type Junc } from './model';
import { labelPos, junctionDegree, sheetBody } from './render';
import { AiGhost } from '../ai/ghost';
import * as E from './elec';
import { simView, simFrame, simSlow, simSheet, SIM, simClickValve, simToggle, pColor, BAR_, animT, probeFields, addTrace, setLive, stopHooks, runPathOf } from './sim';
import { partOfKey } from './scope';
import { ELEC } from '../elec/esim';
import { isElecComp, isWireKind, lineDomain } from './mixed';
import * as MS from './motorstart';
import { signal } from '@preact/signals';
// simulation overlays shared by every canvas: the line under the pointer and the part whose live slider is open
export const simHover = signal<{ key: string; x: number; y: number } | null>(null);
export const liveOpen = signal<{ key: string; x: number; y: number } | null>(null);
stopHooks.push(() => { simHover.value = null; liveOpen.value = null; });
import * as TP from './templates';
import * as st from './state';
import * as IL from './inline';
import * as LT from './linetypes';
import { openContextMenu, Icon, type MenuItem } from '../ui/common';
import { runCmd } from '../commands';
import * as RL from './ruler';
import * as LR from './linkref';
import { RulerBar } from './RulerBar';

const SELC = '#0A64C2', HOV = '#86B7EE', PORTC = '#D9480F', PXMM = 96 / 25.4, BLKC = '#B45309';
export type Ctx = { sheetNo: number; sheets: number; project?: string; units?: string };
// enclosure resize handles: edges (n e s w) and corners, at fractions of the frame; the dragged edges follow the pointer
const ENCL_HANDLES: [string, number, number][] = [['nw', 0, 0], ['n', .5, 0], ['ne', 1, 0], ['e', 1, .5], ['se', 1, 1], ['s', .5, 1], ['sw', 0, 1], ['w', 0, .5]];
const HCUR: Record<string, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };
/** the frame [x, y, w, h] when handle dir of the frame base [x0, y0, x1, y1] is at q; never smaller than ENCL_MIN */
export function enclRect(base: number[], dir: string, q: number[]): number[] {
  let [x0, y0, x1, y1] = base;
  if (dir.includes('w')) x0 = Math.min(q[0], x1 - ENCL_MIN); if (dir.includes('e')) x1 = Math.max(q[0], x0 + ENCL_MIN);
  if (dir.includes('n')) y0 = Math.min(q[1], y1 - ENCL_MIN); if (dir.includes('s')) y1 = Math.max(q[1], y0 + ENCL_MIN);
  return [r2(x0), r2(y0), r2(x1 - x0), r2(y1 - y0)];
}
type Target = { kind: 'port' | 'junc' | 'pipe'; x: number; y: number; end?: any; dir?: number; label: string; domain?: string; pipe?: string; role?: string };

export function Canvas({ sh, ctx, ghost }: { sh: Sheet; ctx: Ctx; ghost?: { host: Sheet; inst: Comp } | null }) {
  const wrap = useRef<HTMLDivElement>(null); const svgR = useRef<SVGSVGElement>(null);
  const [sz, setSz] = useState({ w: 0, h: 0 }); const [, force] = useState(0); const raf = useRef(0);
  const redraw = () => { if (raf.current) return; raf.current = requestAnimationFrame(() => { raf.current = 0; force(n => n + 1); }); };
  const I = useRef<any>({ drag: null, draw: null, space: false, ghost: null, hover: null, cur: null }).current;
  const G = st.GRID(sh); const o = st.opts.value; const tool = st.tool.value; const ids = st.selIds(sh.id); const selSet = new Set(ids);
  const inf = isInfinite(sh) || !!ghost || (st.phone.value && !st.phoneSheet.value); const [W, H] = worldOf(sh); const area = drawArea(sh); // phone: no frame / title block while working (export still has it)
  // 0.8 (Dec 28 evening): a sheet placed on the running machine sheet shows the machine's run too: its parts' keys there are
  // the instance path + their id (kp), so clicks, sliders and readouts reach the same parts as on the machine sheet
  const sv = simSheet.value; const kp = sv != null && SIM ? runPathOf(sh.id, ghost ? { host: ghost.host.id, inst: ghost.inst.id } : null) : null; const simOn = kp != null && !!SIM; simSlow.value; // subscribe to simulation frames (0.8 speed: the whole canvas every 3rd frame while a run plays; moving parts and flow arrows every frame)
  const iso = st.isolate.value?.sheet === sh.id ? new Set(st.isolate.value.ids) : null;
  const rlines = RL.rulerOf(S.project.value, sh.id).lines;

  // ----- view -----
  const view = () => st.views.get(sh.id) || { z: 2, px: 20, py: 20 };
  const setView = (v: { z: number; px: number; py: number }) => { st.views.set(sh.id, v); st.zoomPct.value = Math.round(v.z / PXMM * 100); redraw(); };
  const fitBox = (b: number[], pad = 26) => { const w = Math.max(20, b[2] - b[0]), hh = Math.max(20, b[3] - b[1]); const z = Math.max(0.25, Math.min(40, Math.min((sz.w - 2 * pad) / w, (sz.h - 2 * pad) / hh))); setView({ z, px: (sz.w - w * z) / 2 - b[0] * z, py: (sz.h - hh * z) / 2 - b[1] * z }); };
  // Sheet: the whole page · Infinite canvas: everything drawn (an empty canvas centres on the origin)
  const fit = () => { if (!sz.w) return; if (inf) { const b = contentBB(sh); if (b) fitBox([b[0] - 10, b[1] - 10, b[2] + 10, b[3] + 10], 30); else setView({ z: 3, px: sz.w / 2, py: sz.h / 2 }); return; } fitBox([0, 0, W, H]); };
  const zoomAt = (f: number, sx = sz.w / 2, sy = sz.h / 2) => { const v = view(); const z = Math.max(0.25, Math.min(60, v.z * f)); const k = z / v.z; setView({ z, px: sx - (sx - v.px) * k, py: sy - (sy - v.py) * k }); };
  useEffect(() => { const ro = new ResizeObserver(() => { const r = wrap.current!.getBoundingClientRect(); setSz({ w: r.width, h: r.height }); }); ro.observe(wrap.current!); return () => ro.disconnect(); }, []);
  useEffect(() => { if (sz.w && !st.views.has(sh.id)) fit(); else if (st.views.has(sh.id)) st.zoomPct.value = Math.round(view().z / PXMM * 100); }, [sz.w, sz.h, sh.id]);
  const pr = st.panReq.value; useEffect(() => { if (pr && pr.sheet === sh.id) setView({ ...view(), px: pr.px, py: pr.py }); }, [pr?.n]);
  const vr = st.viewReq.value;
  useEffect(() => {
    if (!vr.n || !sz.w) return;
    if (vr.kind === 'fit') fit(); else if (vr.kind === 'in') zoomAt(1.25); else if (vr.kind === 'out') zoomAt(0.8);
    else if (vr.kind === 'pct') { const v = view(); zoomAt((vr.pct! / 100 * PXMM) / v.z); }
    else if (vr.kind === 'items' && vr.ids?.length) {
      let b = [1e9, 1e9, -1e9, -1e9]; const add = (q: number[]) => { b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[2]), Math.max(b[3], q[3])]; };
      vr.ids.forEach(id => { const c = sh.components.find(x => x.id === id); if (c) add(xfBB(c, geomOf(c.ref).bb)); const p = sh.pipes.find(x => x.id === id); if (p) livePts(sh, p).forEach(q => add([q[0], q[1], q[0], q[1]])); const j = sh.junctions.find(x => x.id === id); if (j) add([j.x - 5, j.y - 5, j.x + 5, j.y + 5]); });
      if (b[0] < b[2] + 1) { const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2; const z = Math.min(view().z < 3 ? 3.5 : view().z, (sz.w - 80) / Math.max(40, b[2] - b[0]), (sz.h - 80) / Math.max(40, b[3] - b[1])); setView({ z, px: sz.w / 2 - cx * z, py: sz.h / 2 - cy * z }); }
    }
  }, [vr.n]);
  // Go to (link reference / cross-reference): select the part and centre it once this sheet's canvas has a size
  const fr = LR.focusReq.value;
  useEffect(() => { if (!fr || fr.sheet !== sh.id || !sz.w) return; st.setSel(sh.id, fr.ids); st.viewReq.value = { n: st.viewReq.value.n + 1, kind: 'items', ids: fr.ids }; LR.focusReq.value = null; }, [fr?.n, sz.w, sh.id]);
  useEffect(() => {
    const el = svgR.current!; const onWheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) zoomAt(Math.pow(1.0016, -e.deltaY * (e.deltaMode ? 30 : 1)), e.clientX - r.left, e.clientY - r.top); else { const v = view(); setView({ ...v, px: v.px - e.deltaX }); } };
    el.addEventListener('wheel', onWheel, { passive: false }); return () => el.removeEventListener('wheel', onWheel);
  }, [sz.w, sz.h, sh.id]);
  const v = view();
  const toW = (e: { clientX: number; clientY: number }) => { const r = svgR.current!.getBoundingClientRect(); return [(e.clientX - r.left - v.px) / v.z, (e.clientY - r.top - v.py) / v.z]; };
  const snap = (x: number) => o.snap ? Math.round(x / G) * G : Math.round(x * 2) / 2;

  // ----- targets for piping (ports > junctions > pipes) -----
  const elec = E.isElec(sh); // electric sheets wire electrical ports only
  // 0.8: a hydraulic / pneumatic sheet takes electric parts too (mixed sheet): fluid lines on fluid ports, wires on terminals
  const mixed = !elec && E.hasElecContent(sh);
  const elOn = (elec || mixed) && !!sv && !!ELEC?.active && (!ELEC.sheets || ELEC.sheets.has(sh.id)); // 0.8: only sheets in this electric run // electric simulation running: click devices, see live parts
  const ports = useMemo(() => sh.components.flatMap(c => compPorts(c, undefined, sh.type)).filter(p => !elec || p.domain === 'electrical'), [sh.components, sh.type, S.valveSvgs.value]);
  const eparts = useMemo(() => new Set(sh.components.filter(c => isElecComp(c)).map(c => c.id)), [sh.components]);
  const usedEnds = useMemo(() => { const m = new Map<string, number>(); sh.pipes.forEach(p => [p.a, p.b].forEach(e => { if (e && 'c' in e) { const k = e.c + ':' + e.p; m.set(k, (m.get(k) || 0) + 1); } })); return m; }, [sh.pipes]);
  function findTarget(w: number[], skipPipe?: string): Target | null {
    const tol = Math.max(1.2, 9 / v.z); let best: Target & { d: number } | null = null;
    const want = I.draw ? lineDomain(I.draw.kind) : null; // 0.8: while drawing, only ports a line of this kind can end on
    if (o.snap || true) ports.forEach(p => { if (want && (want === 'electrical') !== (p.domain === 'electrical')) return; const d = Math.hypot(p.wx - w[0], p.wy - w[1]); if (d < tol * 1.25 && (!best || d < best.d)) best = { kind: 'port', x: p.wx, y: p.wy, end: { c: p.c, p: p.key }, dir: p.wdir, label: `${p.tag}.${p.name}`, domain: p.domain, role: p.role, d }; });
    if (best) return best;
    sh.junctions.forEach((j, i) => { const d = Math.hypot(j.x - w[0], j.y - w[1]); if (d < tol && (!best || d < best.d)) best = { kind: 'junc', x: j.x, y: j.y, end: { j: j.id }, label: `J${i + 1}`, d }; });
    if (best) return best;
    sh.pipes.forEach(p => { if (p.id === skipPipe) return; const pts = livePts(sh, p); for (let i = 0; i < pts.length - 1; i++) { const s = segDist(w[0], w[1], pts[i], pts[i + 1]); if (s.d < tol * 0.8 && (!best || s.d < best.d)) { let x = s.x, y = s.y; const a = pts[i], b = pts[i + 1]; if (o.snap) { if (Math.abs(a[1] - b[1]) < 1e-6) x = Math.max(Math.min(a[0], b[0]), Math.min(Math.max(a[0], b[0]), snap(x))); else if (Math.abs(a[0] - b[0]) < 1e-6) y = Math.max(Math.min(a[1], b[1]), Math.min(Math.max(a[1], b[1]), snap(y))); } best = { kind: 'pipe', x, y, pipe: p.id, label: LINE[p.kind].label.toLowerCase(), d: s.d }; } } });
    return best;
  }
  // ----- dropping a part onto a line: rings where it fits, snap to the nearest -----
  function lineSlots(ref: string, skip?: string) { const k = ref + '|' + (skip || ''); if (I.slotKey !== k || I.slotSheet !== sh) { I.slotKey = k; I.slotSheet = sh; I.slots = elec ? [] : IL.slotsFor(sh, ref, G, skip); } return I.slots as IL.Slot[]; }
  function lineSnapAt(ref: string, w: number[], skip?: string): IL.Slot | null { if (elec || !IL.fitOf(ref, sh.type)) return null; return IL.snapFor(sh, ref, w, G, Math.max(5, 18 / v.z), Math.max(2.5, 10 / v.z), lineSlots(ref, skip), st.lineFlip.peek(), skip); }
  const setSnap = (s: IL.Slot | null) => { I.snap = s; if (st.lineSnap.peek() !== !!s) st.lineSnap.value = !!s; };
  // the part fits lines but there is no room on the one under the pointer: say so, so the drop doesn't just do nothing
  const noRoom = (ref: string | undefined, w: number[] | null, s: IL.Slot | null, skip?: string) => { I.noRoom = !s && ref && w && !elec ? IL.noRoomAt(sh, ref, w, Math.max(2.5, 10 / v.z), skip) : null; };
  const clearSnap = () => { setSnap(null); I.slots = null; I.slotKey = ''; I.noRoom = null; st.lineFlip.value = false; };
  const noRoomToast = (id: string) => { const c = S.project.value?.circuits[sh.id]?.components.find((q: any) => q.id === id); S.toast(`${c?.tag || ''} ${t('placed, but not joined: there is no room for it on that line. Make the line longer or move parts apart, then drag it onto the line.')}`, 'warn'); };
  // ----- orthogonal route from the last fixed point to the cursor -----
  const isV = (d?: number) => d === 90 || d === 270;
  function route(draw: any, cur: number[], tgt: Target | null): number[][] {
    let last = draw.pts[draw.pts.length - 1]; const pre: number[][] = [];
    if (!o.ortho) return [cur];
    let startV: boolean | null = null;
    if (draw.pts.length === 1 && draw.startDir != null) {
      const ux = Math.round(Math.cos(draw.startDir * Math.PI / 180)), uy = Math.round(Math.sin(draw.startDir * Math.PI / 180));
      if ((cur[0] - last[0]) * ux + (cur[1] - last[1]) * uy < -1e-6) { const stub = [last[0] + ux * 5, last[1] + uy * 5]; pre.push(stub); last = stub; startV = !isV(draw.startDir); } else startV = isV(draw.startDir);
    } else if (draw.pts.length > 1) { const p0 = draw.pts[draw.pts.length - 2]; startV = !(Math.abs(p0[0] - last[0]) < 1e-6); }
    const endV: boolean | null = tgt?.kind === 'port' ? isV(tgt.dir) : null;
    if (Math.abs(last[0] - cur[0]) < 1e-6 || Math.abs(last[1] - cur[1]) < 1e-6) return [...pre, cur];
    if (startV == null) startV = endV != null ? !endV : Math.abs(cur[1] - last[1]) > Math.abs(cur[0] - last[0]);
    if (endV != null && startV === endV) {
      if (startV) { const my = snap((last[1] + cur[1]) / 2); return [...pre, [last[0], my], [cur[0], my], cur]; }
      const mx = snap((last[0] + cur[0]) / 2); return [...pre, [mx, last[1]], [mx, cur[1]], cur];
    }
    return [...pre, startV ? [last[0], cur[1]] : [cur[0], last[1]], cur];
  }

  // ----- live geometry while dragging -----
  const dg = I.drag; const moving = dg?.mode === 'move' && dg.started ? { dx: dg.dx, dy: dg.dy, ids: new Set<string>(dg.ids) } : null;
  const pos = moving ? (id: string): Comp | Junc | undefined => { const c = sh.components.find(x => x.id === id); if (c) return moving.ids.has(id) ? { ...c, x: c.x + moving.dx, y: c.y + moving.dy } : c; const j = sh.junctions.find(x => x.id === id); if (j) return moving.ids.has(id) ? { ...j, x: j.x + moving.dx, y: j.y + moving.dy } : j; return undefined; } : undefined;
  const off = (id: string) => moving && moving.ids.has(id) ? [moving.dx, moving.dy] : [0, 0];
  const pipePts = (p: any) => dg?.mode === 'seg' && dg.pipe === p.id ? dg.cur : livePts(sh, p, pos, moving || undefined);

  // ----- pointer handling -----
  function hitOf(e: any): [string, string] | null { const el = (e.target as Element).closest?.('[data-hit]') as HTMLElement | null; if (!el) return null; const [k, id] = el.dataset.hit!.split(':'); return [k, id]; }
  const setCursor = (w: number[], snapKind: string) => { st.cursorInfo.value = { x: w[0], y: w[1], snap: snapKind }; };
  function onDown(e: PointerEvent) {
    if (S.modal.value) return; const w = toW(e); (e.currentTarget as Element).setPointerCapture?.(e.pointerId); wrap.current?.focus({ preventScroll: true });
    if (e.button === 1 || (e.button === 0 && I.space)) { I.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, v0: { ...v } }; return; }
    if (e.button !== 0) return;
    { // grid ruler: a pin moves its reference line; a click (or drag) on a strip drops a new one
      const rp = (e.target as Element).closest?.('[data-rpin]') as HTMLElement | null; const rs = (e.target as Element).closest?.('[data-ruler]') as HTMLElement | null;
      if (rp) { const l = rlines.find(x => x.id === rp.dataset.rpin); if (l) { RL.refSel.value = l.id; I.drag = { mode: 'rpin', id: l.id, dir: l.dir, pos0: l.pos, cur: l.pos, started: false, sx: e.clientX, sy: e.clientY }; } redraw(); return; }
      if (rs) { const sd = rs.dataset.ruler; const dir = sd === 'top' || sd === 'bottom' ? 'v' : 'h'; I.drag = { mode: 'rnew', dir, cur: snap(dir === 'v' ? w[0] : w[1]) }; redraw(); return; }
    }
    if (elOn) { // electric simulation: press a pushbutton (held while the mouse is down), switch a selector, E-stop or sensor, reset a tripped fuse / breaker / drive
      const hit = hitOf(e); const hc = hit && hit[0] === 'c' ? sh.components.find(x => x.id === hit[1]) : null;
      // 0.8: on a mixed sheet only its electric parts take these clicks; valves, pumps and motors work as in any fluid run
      if (hit && hit[0] === 'c' && (elec || eparts.has(hit[1]))) { st.setSel(sh.id, [hit[1]]); const o = ELEC!.b.ops.find(x => x.comp === hit[1]);
        if (o) { if (o.kind === 'momentary') { ELEC!.operate(hit[1], true); I.elecHeld = hit[1]; } else ELEC!.operate(hit[1]); simFrame.value++; return; }
        const ps: any = ELEC!.part(hit[1]); if (ps && (ps.trip || ps.fault)) { ELEC!.reset(hit[1]); simFrame.value++; return; }
        if (hc && MS.isElecMotor(hc)) { const msg = MS.motorSet(hc); if (msg) S.toast(msg, 'info'); } return; }
      if (elec || !simOn) { I.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, v0: { ...v } }; return; } }
    if (simOn) { // simulation: click a valve box to switch it there (it stays until clicked again); click a shut-off to toggle; drag pans
      const vEl = (e.target as Element).closest?.('[data-simv]') as SVGGElement | null;
      if (vEl) { const key = vEl.dataset.simv!; const se: any = SIM!.el(key); const m = vEl.getScreenCTM(); if (se && m) { const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()); const g = se.el.g as Geom; const vp = g.vparts!; const dx = (vp.rest - se.state.target) * 4 * VU; const u = (pt.x - dx) / VU + vp.cx; simClickValve(key, Math.max(0, Math.min(vp.boxes - 1, Math.floor(u / 4)))); } return; }
      const tEl = (e.target as Element).closest?.('[data-simt]') as HTMLElement | null; if (tEl) { simToggle(tEl.dataset.simt!); return; }
      const kEl = (e.target as Element).closest?.('[data-simk]') as HTMLElement | null; const hit = hitOf(e);
      // 0.8: click a motor (electric motor, servo motor, engine) to start or stop it, right here on this sheet
      { const mc = hit && hit[0] === 'c' ? sh.components.find(x => x.id === hit[1]) : null; if (mc && MS.isPrimeMover(mc) && MS.motorState(mc)) { st.setSel(sh.id, [mc.id]); const msg = MS.motorSet(mc); if (msg) S.toast(msg, 'info'); return; } }
      // 0.8: a motor inside an expanded assembly on the machine sheet
      { const mEl = (e.target as Element).closest?.('[data-simm]') as HTMLElement | null; const pk = mEl ? partOfKey(S.project.value, sv!, mEl.dataset.simm!) : null; if (pk?.comp && MS.motorState(pk.comp)) { const msg = MS.motorSet(pk.comp); if (msg) S.toast(msg, 'info'); return; } }
      const key = kEl?.dataset.simk || (hit && hit[0] === 'c' ? (kp || '') + hit[1] : null);
      if (hit) st.setSel(sh.id, [hit[1]]);
      if (key && SIM?.live.get(key)) { const r = (kEl || (e.target as Element).closest('[data-hit]') as Element).getBoundingClientRect(); const box = wrap.current!.getBoundingClientRect(); liveOpen.value = { key, x: r.right - box.left + 8, y: r.top - box.top }; return; }
      liveOpen.value = null; if (hit) return;
      I.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, v0: { ...v } }; return;
    }
    const tl = st.tool.value;
    if (tl === 'place' && st.placing.value) { const pl = st.placing.value; const nr = !e.altKey && !I.snap && I.noRoom; const nid = st.addPart(sh.id, pl.ref, snap(w[0]), snap(w[1]), pl.rot, pl.mirror, e.altKey ? null : I.snap); if (nr && nid) noRoomToast(nid); clearSnap(); if (!e.shiftKey) { st.placing.value = null; st.tool.value = 'select'; } I.ghost = null; redraw(); return; }
    if (st.LINE_TOOLS.has(tl)) { drawClick(w, tl, e); return; }
    if (tl === 'junction') { const tg = findTarget(w); if (tg?.kind === 'pipe') { const jid = st.addJunctionOnPipe(sh.id, tg.x, tg.y); const pk = sh.pipes.find(p => p.id === tg.pipe)?.kind || (elec ? 'wire' : 'work'); if (jid) { st.tool.value = pk as any; I.draw = { kind: pk, start: { j: jid }, pts: [[tg.x, tg.y]] }; } } else S.toast(t('Click on a line to add a junction'), 'info'); redraw(); return; }
    if (tl === 'text') { const x = snap(w[0]), y = snap(w[1]); S.promptDlg(t('Add text'), t('Text'), '').then(s => { if (s && s.trim()) { const id = 't_' + Date.now().toString(36); S.mutate('Add text', d => { (d.circuits[sh.id] as Sheet).texts.push({ id, x, y, s: s.trim(), h: 3.5 }); }); st.setSel(sh.id, [id]); } }); return; }
    if (tl === 'enclosure') { I.drag = { mode: 'encl', w0: [snap(w[0]), snap(w[1])], w1: [snap(w[0]), snap(w[1])] }; return; }
    if (tl === 'blocker') { const tg = findTarget(w); const q = tg?.kind === 'port' ? [tg.x, tg.y] : [snap(w[0]), snap(w[1])]; st.addBlocker(sh.id, q[0], q[1]); if (!e.shiftKey) st.tool.value = 'select'; redraw(); return; }
    // cross-reference text: go to the partner part
    const xg = (e.target as Element).closest?.('[data-xgo]') as HTMLElement | null; if (xg) { const [s2, c2] = xg.dataset.xgo!.split('|'); LR.goTo(s2, c2, st.setSel); return; }
    // a handle of the selected enclosure: drag it to resize the frame (edges and corners)
    const eh = (e.target as Element).closest?.('[data-ehandle]') as HTMLElement | null;
    if (eh) { const [eid, dir] = eh.dataset.ehandle!.split('|'); const en = sh.enclosures.find(x => x.id === eid); if (en) { I.drag = { mode: 'eresize', id: eid, dir, base: [en.x, en.y, en.x + en.w, en.y + en.h], rect: [en.x, en.y, en.w, en.h], started: false, sx: e.clientX, sy: e.clientY }; return; } }
    // select tool: a port starts a working line; an item selects / moves; empty space starts a window selection
    const hit = hitOf(e);
    const tg = findTarget(w); if (tg?.kind === 'port' && (!hit || hit[0] === 'c') && !(I.phoneTap && hit)) { const kd = elec || tg.domain === 'electrical' ? (st.LINE_TOOLS.has(tl) && isWireKind(tl) ? tl : 'wire') as any : tg.role === 'pilot' ? 'pilot' : tg.role === 'drain' ? 'drain' : 'work'; st.tool.value = kd; drawClick(w, kd, e); return; }
    if (hit) {
      const [k, id] = hit; let cur = st.selIds(sh.id);
      if (e.shiftKey || e.ctrlKey || e.metaKey) { cur = cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]; st.setSel(sh.id, cur); return; }
      if (!cur.includes(id)) { cur = [id]; st.setSel(sh.id, cur); }
      if (k === 'p' && cur.length === 1) { const p = sh.pipes.find(x => x.id === id)!; const pts = livePts(sh, p); let bi = -1, bd = 1e9; for (let i = 0; i < pts.length - 1; i++) { const s = segDist(w[0], w[1], pts[i], pts[i + 1]); if (s.d < bd) { bd = s.d; bi = i; } }
        const a = pts[bi], b = pts[bi + 1]; const vert = Math.abs(a[0] - b[0]) < 1e-6, hor = Math.abs(a[1] - b[1]) < 1e-6;
        if (vert || hor) { const arr = pts.map(q => q.slice()); let i = bi; if (i === 0 && p.a) { arr.unshift(arr[0].slice()); i++; } if (i === arr.length - 2 && p.b) arr.push(arr[arr.length - 1].slice()); I.drag = { mode: 'seg', pipe: id, i, vert, base: arr, cur: arr, w0: w, started: false, sx: e.clientX, sy: e.clientY }; return; } }
      const one = cur.length === 1 && k === 'c' ? sh.components.find(c => c.id === id) : null; const lineRef = one && !elec && IL.unconnected(sh, one.id) && IL.fitOf(one.ref, sh.type) ? one.ref : null;
      I.drag = { mode: 'move', w0: w, dx: 0, dy: 0, ids: cur.slice(), started: false, sx: e.clientX, sy: e.clientY, lineRef, org: one ? [one.x, one.y] : null }; return;
    }
    I.drag = { mode: 'band', w0: w, w1: w, add: e.shiftKey || e.ctrlKey, started: false, sx: e.clientX, sy: e.clientY };
  }
  function drawClick(w: number[], kind: string, e: any) {
    const tg = findTarget(w); const cur = tg ? [tg.x, tg.y] : [snap(w[0]), snap(w[1])];
    if (!I.draw) {
      const start = tg ? (tg.kind === 'pipe' ? { split: [tg.x, tg.y] } : tg.end) : null;
      // 0.8: the line kind follows the port it starts from: a wire from an electric terminal, a fluid line from a fluid port
      if (tg?.kind === 'port' && (tg.domain === 'electrical') !== isWireKind(kind)) { kind = tg.domain === 'electrical' ? 'wire' : tg.role === 'pilot' ? 'pilot' : tg.role === 'drain' ? 'drain' : 'work'; st.tool.value = kind as any; }
      if (tg?.kind === 'pipe') { const pk = sh.pipes.find(p => p.id === tg.pipe)?.kind; if (pk && isWireKind(pk) !== isWireKind(kind)) { kind = pk; st.tool.value = kind as any; } }
      I.draw = { kind, start, pts: [cur], startDir: tg?.dir, startDomain: tg?.domain }; redraw(); return;
    }
    const seg = route(I.draw, cur, tg);
    if (tg && !(tg.kind === 'port' && I.draw.start && 'c' in I.draw.start && I.draw.start.c === tg.end.c && I.draw.start.p === tg.end.p && I.draw.pts.length === 1)) {
      if (tg.kind === 'port' && (tg.domain === 'electrical') !== isWireKind(I.draw.kind)) { S.toast(isWireKind(I.draw.kind) ? t('A wire ends on an electric terminal — it cannot join a fluid port') : t('A fluid line cannot end on an electric terminal — draw a wire from the terminal'), 'warn'); return; }
      if (tg.kind === 'pipe') { const pk = sh.pipes.find(p => p.id === tg.pipe)?.kind; if (pk && isWireKind(pk) !== isWireKind(I.draw.kind)) { S.toast(isWireKind(I.draw.kind) ? t('A wire cannot join a fluid line') : t('A fluid line cannot join a wire'), 'warn'); return; } }
      if (tg.kind === 'port' && I.draw.startDomain && tg.domain && tg.domain !== I.draw.startDomain) { S.toast(t('Hydraulic and pneumatic ports cannot be joined'), 'warn'); return; }
      finish(tg.kind === 'pipe' ? { split: [tg.x, tg.y] } : tg.end, seg); return;
    }
    I.draw.pts.push(...seg); I.draw.pts = simplify(I.draw.pts); redraw();
  }
  function finish(end: any, seg: number[][]) {
    const d = I.draw; if (!d) return; const pts = simplify([...d.pts, ...seg]); I.draw = null;
    if (pts.length < 2) { redraw(); return; }
    const id = st.addPipe(sh.id, d.kind, d.start, end, pts); st.setSel(sh.id, id ? [id] : []); redraw();
  }
  function onMove(e: PointerEvent) {
    if (simOn && !I.drag) { const pe = (e.target as Element).closest?.('[data-simp],[data-hit^="p:"]') as HTMLElement | null; const box = wrap.current!.getBoundingClientRect();
      const key = pe ? pe.dataset.simp || (kp || '') + '|' + pe.dataset.hit!.slice(2) : null; const cur = simHover.peek();
      if (key) { if (!cur || cur.key !== key || Math.abs(cur.x - (e.clientX - box.left)) > 2 || Math.abs(cur.y - (e.clientY - box.top)) > 2) simHover.value = { key, x: e.clientX - box.left, y: e.clientY - box.top }; } else if (cur) simHover.value = null; }
    const w = toW(e); I.cur = w; const d = I.drag;
    if (d?.mode === 'pan') { setView({ ...d.v0, px: d.v0.px + e.clientX - d.sx, py: d.v0.py + e.clientY - d.sy }); return; }
    if (d && 'sx' in d && !d.started && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3) d.started = true;
    if (d?.mode === 'rpin' || d?.mode === 'rnew') { if (d.mode === 'rpin' && !d.started) return; const q = snap(d.dir === 'v' ? w[0] : w[1]); if (q !== d.cur) { d.cur = q; redraw(); } setCursor(w, o.snap ? 'grid' : 'off'); return; }
    if (d?.mode === 'move' && d.started) { const dx = o.snap ? Math.round((w[0] - d.w0[0]) / G) * G : w[0] - d.w0[0], dy = o.snap ? Math.round((w[1] - d.w0[1]) / G) * G : w[1] - d.w0[1];
      if (d.lineRef) { const pw = [d.org[0] + w[0] - d.w0[0], d.org[1] + w[1] - d.w0[1]]; const s = e.altKey ? null : lineSnapAt(d.lineRef, pw, d.ids[0]); const was = d.snap, wasNR = I.noRoom; d.snap = s; d.slots = I.slots; noRoom(e.altKey ? undefined : d.lineRef, pw, s, d.ids[0]); if (s !== was || I.noRoom !== wasNR) redraw(); }
      if (dx !== d.dx || dy !== d.dy) { d.dx = dx; d.dy = dy; redraw(); } setCursor(w, d.snap ? 'line' : 'grid'); return; }
    if (d?.mode === 'seg' && d.started) { const delta = d.vert ? w[0] - d.w0[0] : w[1] - d.w0[1]; const s = o.snap ? Math.round(delta / G) * G : delta; d.cur = d.base.map((q: number[], k: number) => k === d.i || k === d.i + 1 ? (d.vert ? [q[0] + s, q[1]] : [q[0], q[1] + s]) : q); redraw(); return; }
    if (d?.mode === 'eresize') { if (!d.started) return; const r = enclRect(d.base, d.dir, [snap(w[0]), snap(w[1])]); if (r.some((q, i) => q !== d.rect[i])) { d.rect = r; redraw(); } setCursor(w, o.snap ? 'grid' : 'off'); return; }
    if (d?.mode === 'band' || d?.mode === 'encl') { d.w1 = d.mode === 'encl' ? [snap(w[0]), snap(w[1])] : w; redraw(); return; }
    const tl = st.tool.value;
    if (tl === 'place') { const pl = st.placing.value; const s = pl && !e.altKey ? lineSnapAt(pl.ref, w) : null; setSnap(s); noRoom(e.altKey ? undefined : pl?.ref, w, s); I.ghost = s ? [s.x, s.y] : [snap(w[0]), snap(w[1])]; setCursor(s ? s.mark : I.ghost, s ? 'line' : o.snap ? 'grid' : 'off'); redraw(); return; }
    const drawing = st.LINE_TOOLS.has(tl) || tl === 'junction';
    const tg = (drawing || tl === 'select') ? findTarget(w) : null;
    const hk = tg ? tg.kind + tg.label : '';
    if (hk !== I.hoverKey || drawing) { I.hover = tg; I.hoverKey = hk; redraw(); }
    setCursor(tg ? [tg.x, tg.y] : [snap(w[0]), snap(w[1])], tg ? (tg.kind === 'junc' ? 'junction' : tg.kind) : o.snap ? 'grid' : 'off');
  }
  function onUp(e: PointerEvent) {
    if (I.elecHeld) { ELEC?.operate(I.elecHeld, false); I.elecHeld = null; simFrame.value++; }
    const d = I.drag; I.drag = null; if (!d) return;
    if (d.mode === 'rpin') { if (d.started && d.cur !== d.pos0) RL.moveLine(sh.id, d.id, d.cur); else { st.dock.value = { open: true, tab: 'ruler' }; st.saveDock(); } redraw(); return; }
    if (d.mode === 'rnew') { const id = RL.addLine(sh.id, d.dir, d.cur); if (S.project.value && RL.rulerOf(S.project.value, sh.id).lines.some(l => l.id === id)) { RL.refSel.value = id; S.toast(t(d.dir === 'v' ? 'Vertical reference line added — every sheet of this machine shows it. Name it in Reference lines.' : 'Horizontal reference line added — every sheet of this machine shows it. Name it in Reference lines.'), 'ok'); } redraw(); return; }
    if (d.mode === 'move' && d.started) { if (d.snap) st.moveOntoLine(sh.id, d.ids[0], d.snap); else st.moveIds(sh.id, d.ids, d.dx, d.dy); I.slots = null; I.slotKey = ''; st.lineFlip.value = false; }
    else if (d.mode === 'eresize') { if (d.started) st.resizeEnclosure(sh.id, d.id, { x: d.rect[0], y: d.rect[1], w: d.rect[2], h: d.rect[3] }); }
    else if (d.mode === 'seg' && d.started) S.mutate('Move line segment', dd => { const p = (dd.circuits[sh.id] as Sheet).pipes.find(x => x.id === d.pipe); if (p) p.pts = simplify(d.cur); });
    else if (d.mode === 'band') {
      if (!d.started) { if (!d.add) st.setSel(sh.id, []); redraw(); return; }
      const x0 = Math.min(d.w0[0], d.w1[0]), x1 = Math.max(d.w0[0], d.w1[0]), y0 = Math.min(d.w0[1], d.w1[1]), y1 = Math.max(d.w0[1], d.w1[1]); const crossing = d.w1[0] < d.w0[0];
      const inBox = (b: number[]) => crossing ? !(b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) : (b[0] >= x0 && b[2] <= x1 && b[1] >= y0 && b[3] <= y1);
      const got: string[] = [];
      sh.components.forEach(c => { if (inBox(xfBB(c, geomOf(c.ref).bb))) got.push(c.id); });
      sh.pipes.forEach(p => { const pts = livePts(sh, p); const b = [Math.min(...pts.map(q => q[0])), Math.min(...pts.map(q => q[1])), Math.max(...pts.map(q => q[0])), Math.max(...pts.map(q => q[1]))]; if (inBox(b)) got.push(p.id); });
      sh.junctions.forEach(j => { if (inBox([j.x, j.y, j.x, j.y])) got.push(j.id); }); sh.texts.forEach(tx => { if (inBox([tx.x, tx.y - tx.h, tx.x + tx.s.length * tx.h * .55, tx.y])) got.push(tx.id); }); sh.enclosures.forEach(en => { if (inBox([en.x, en.y, en.x + en.w, en.y + en.h])) got.push(en.id); });
      if (o.blockers) (sh.blockers || []).forEach(b => { if (inBox([b.x, b.y, b.x, b.y])) got.push(b.id); });
      st.setSel(sh.id, d.add ? [...st.selIds(sh.id), ...got] : got);
    } else if (d.mode === 'encl') { const x = Math.min(d.w0[0], d.w1[0]), y = Math.min(d.w0[1], d.w1[1]), w = Math.abs(d.w1[0] - d.w0[0]), hh = Math.abs(d.w1[1] - d.w0[1]); if (w >= 10 && hh >= 10) { const id = 'e_' + Date.now().toString(36); S.mutate('Add enclosure', dd => { (dd.circuits[sh.id] as Sheet).enclosures.push({ id, x, y, w, h: hh, label: '' }); }); st.setSel(sh.id, [id]); st.tool.value = 'select'; } }
    redraw();
  }
  function onDbl(e: MouseEvent) {
    if (I.draw) { finish(null, []); return; } const hit = hitOf(e);
    if (!hit) { if (st.tool.value === 'select' || simOn) fit(); return; } // double-click on empty space: fit the page / the drawing
    if (simOn) return; const [k, id] = hit;
    if (k === 't') { const tx = sh.texts.find(x => x.id === id); if (tx) S.promptDlg(t('Edit text'), t('Text'), tx.s).then(s => { if (s != null && s.trim()) S.mutate('Edit text', d => { const q = (d.circuits[sh.id] as Sheet).texts.find(x => x.id === id); if (q) q.s = s.trim(); }); }); }
    if (k === 'e') { const en = sh.enclosures.find(x => x.id === id); if (en) S.promptDlg(t('Enclosure label'), t('Label (e.g. assembly name or tag)'), en.label || '').then(s => { if (s != null) S.mutate('Label enclosure', d => { const q = (d.circuits[sh.id] as Sheet).enclosures.find(x => x.id === id); if (q) q.label = s.trim(); }); }); }
    if (k === 'c') { const c = sh.components.find(x => x.id === id); if (c && isAsm(c.ref)) { st.D.value?.editInPlace?.(id); return; } st.rightTab.value = 'props'; setTimeout(() => (document.querySelector('.dright input') as HTMLInputElement)?.focus(), 30); }
  }
  function onCtx(e: MouseEvent) {
    e.preventDefault(); if (I.draw) { finish(null, []); return; }
    if (simOn) { // plot anything: right-click a line or a part
      const pe = (e.target as Element).closest?.('[data-simp],[data-hit^="p:"]') as HTMLElement | null; const kEl = (e.target as Element).closest?.('[data-simk]') as HTMLElement | null; const hit = hitOf(e);
      const target: ['pipe' | 'el', string] | null = pe ? ['pipe', pe.dataset.simp || (kp || '') + '|' + pe.dataset.hit!.slice(2)] : kEl ? ['el', kEl.dataset.simk!] : hit && hit[0] === 'c' ? ['el', (kp || '') + hit[1]] : null;
      const phProps: MenuItem[] = st.phone.peek() && hitOf(e) ? [{ label: t('Properties'), icon: 'sliders-horizontal', onSelect: () => { const h0 = hitOf(e); if (h0) st.setSel(sh.id, [h0[1]]); st.canvasHooks.openProps?.(); } }, 'sep' as const] as any : [];
      if (!target) { if (phProps.length) openContextMenu(e, phProps.slice(0, 1)); return; } const fl = probeFields(target[0], target[1]); if (!fl.length) { if (phProps.length) openContextMenu(e, phProps.slice(0, 1)); return; }
      openContextMenu(e, [...phProps, ...fl.map(([f, l]) => ({ label: t('Plot') + ' · ' + t(l), icon: 'activity', onSelect: () => { if (addTrace(target[0], target[1], f)) { st.dock.value = { open: true, tab: 'sim' }; } } } as MenuItem)),
        ...(target[0] === 'el' && SIM?.live.get(target[1]) ? ['sep' as const, { label: t('Adjust while running…'), icon: 'sliders-horizontal', onSelect: () => { const box = wrap.current!.getBoundingClientRect(); liveOpen.value = { key: target[1], x: e.clientX - box.left + 10, y: e.clientY - box.top - 10 }; } } as MenuItem] : [])]); return;
    }
    const hit = hitOf(e); const w = toW(e); let items: MenuItem[];
    if (st.phone.peek() && !st.phoneEdit.peek()) { // phone, only looking: properties and view, nothing that changes the circuit
      if (hit) st.setSel(sh.id, [hit[1]]);
      openContextMenu(e, [hit ? { label: t('Properties'), icon: 'sliders-horizontal', onSelect: () => st.canvasHooks.openProps?.() } : { label: t('Sheet properties'), icon: 'layout-template', onSelect: () => st.canvasHooks.openSheetProps?.() },
        { label: t('Zoom to Fit'), icon: 'scan', onSelect: () => runCmd('view.zoomFit') }, ...(hit && hit[0] === 'c' ? [iso ? { label: t('Show all (end isolate)'), icon: 'eye', onSelect: () => { st.isolate.value = null; } } : { label: t('Isolate (ghost the rest)'), icon: 'focus', onSelect: () => { st.isolate.value = { sheet: sh.id, ids: [hit[1]] }; } }] as MenuItem[] : [])]); return;
    }
    { const rp = (e.target as Element).closest?.('[data-rpin]') as HTMLElement | null; const rs = (e.target as Element).closest?.('[data-ruler]') as HTMLElement | null;
      if (rp) { const l = rlines.find(x => x.id === rp.dataset.rpin); if (!l) return; RL.refSel.value = l.id;
        openContextMenu(e, [{ header: l.tag || t('Reference line') }, { label: t('Name (what the line marks)…'), icon: 'tag', onSelect: () => S.promptDlg(t('Reference line'), t('What the line marks (e.g. Power unit, Valve stand zone)'), l.tag).then(v2 => { if (v2 != null) RL.setLine(sh.id, l.id, { tag: v2.trim() }, 'Name reference line'); }) },
          { label: l.on ? t('Hide this line') : t('Show this line'), icon: l.on ? 'eye-off' : 'eye', onSelect: () => RL.setLine(sh.id, l.id, { on: !l.on }, l.on ? 'Hide reference line' : 'Show reference line') },
          { label: t('Opacity, line type…'), icon: 'sliders-horizontal', onSelect: () => { st.dock.value = { open: true, tab: 'ruler' }; st.saveDock(); } }, 'sep', { label: t('Delete line'), icon: 'trash-2', danger: true, onSelect: () => RL.deleteLine(sh.id, l.id) }]); return; }
      if (rs) { const sd = rs.dataset.ruler; const dir = sd === 'top' || sd === 'bottom' ? 'v' : 'h'; const q = snap(dir === 'v' ? w[0] : w[1]);
        openContextMenu(e, [{ label: dir === 'v' ? t('Add vertical reference line here') : t('Add horizontal reference line here'), icon: 'plus', onSelect: () => { RL.refSel.value = RL.addLine(sh.id, dir as any, q); } }, { label: t('Reference lines…'), icon: 'list', onSelect: () => { st.dock.value = { open: true, tab: 'ruler' }; st.saveDock(); } }, 'sep', { label: t('Hide grid ruler'), icon: 'eye-off', onSelect: () => RL.setDPref('ruler', false) }]); return; } }
    if (hit && hit[0] === 'b') { const b = (sh.blockers || []).find(x => x.id === hit[1]); if (!b) return; st.setSel(sh.id, [b.id]);
      openContextMenu(e, [{ header: t('Connector blocker') + (b.name ? ' · ' + b.name : '') }, { label: b.off ? t('Switch on (blocks auto connect)') : t('Switch off (auto connect may connect here)'), icon: b.off ? 'x-circle' : 'eye-off', onSelect: () => st.setBlocker(sh.id, b.id, b.off ? 'Blocker on' : 'Blocker off', x => { if (x.off) delete x.off; else x.off = true; }) },
        { label: t('Hide connector blockers'), icon: 'eye-off', onSelect: () => st.toggleBlockers(false) }, 'sep', { label: t('Delete'), icon: 'trash-2', keys: 'Del', danger: true, onSelect: () => st.deleteIds(sh.id, [b.id]) }]); return; }
    if (hit) {
      const [k, id] = hit; if (!st.selIds(sh.id).includes(id)) st.setSel(sh.id, [id]);
      const n = st.selIds(sh.id).length;
      items = [{ header: n > 1 ? `${n} ${t('items')}` : k === 'c' ? (sh.components.find(c => c.id === id)?.tag || '') : k === 'p' ? t('Line') : k === 'j' ? t('Junction') : k === 't' ? t('Text') : t('Enclosure') },
        ...(st.phone.peek() ? [{ label: t('Properties'), icon: 'sliders-horizontal', onSelect: () => st.canvasHooks.openProps?.() } as MenuItem] : []),
        { label: t('Rotate 90°'), icon: 'rotate-cw', keys: 'R', onSelect: () => runCmd('edit.rotate') }, { label: t('Mirror'), icon: 'flip-horizontal', keys: 'M', onSelect: () => runCmd('des.mirror') },
        'sep', { label: t('Copy'), icon: 'copy', keys: 'Ctrl+C', onSelect: () => runCmd('edit.copy') }, { label: t('Cut'), icon: 'scissors', keys: 'Ctrl+X', onSelect: () => runCmd('edit.cut') }, { label: t('Save as template…'), icon: 'library', onSelect: () => TP.saveSelection(sh.id) }, { label: t('Delete'), icon: 'trash-2', keys: 'Del', danger: true, onSelect: () => runCmd('edit.delete') }];
      if (k === 'p') { const p = sh.pipes.find(x => x.id === id)!; items.push('sep', ...((elec || isWireKind(sh.pipes.find(x => x.id === id)?.kind) ? ['wire', 'power', 'pe'] : ['work', 'pilot', 'drain']) as ('work' | 'pilot' | 'drain' | 'wire' | 'power' | 'pe')[]).map(kd => ({ label: t(LINE[kd].label), checked: p.kind === kd, onSelect: () => S.mutate('Line type', d => { const q = (d.circuits[sh.id] as Sheet).pipes.find(x => x.id === id); if (q) q.kind = kd; }) })), { label: t('Add junction here'), icon: 'git-commit-horizontal', onSelect: () => st.addJunctionOnPipe(sh.id, w[0], w[1]) }); }
      if (k === 'p' && !elec && (sh.type === 'hydraulic' || sh.type === 'pneumatic') && !isWireKind(sh.pipes.find(x => x.id === id)?.kind)) { const p = sh.pipes.find(x => x.id === id)!; const ids = st.selIds(sh.id).filter(x => sh.pipes.some(q => q.id === x)); const auto = LT.autoUse(sh, id);
        items.push('sep', { header: t('Colour as') }, { label: t('Automatic') + ' (' + t(LT.useName(auto, lcp)) + ')', checked: !p.use || !lcp.uses.some(u => u.id === p.use), onSelect: () => st.setLineUse(sh.id, ids, undefined) },
          ...lcp.uses.map(u => ({ label: t(u.name), checked: p.use === u.id, onSelect: () => st.setLineUse(sh.id, ids, u.id) } as MenuItem)),
          { label: t('Show line colours'), icon: 'palette', checked: lcp.on, onSelect: () => st.setLineColorsOn(!lcp.on) }); }
      if (k === 'c' && n > 1) items.push('sep', { label: t('Enclose (assembly boundary)'), icon: 'square-dashed', keys: 'Ctrl+G', onSelect: () => st.encloseSel(sh.id, st.selIds(sh.id)) });
      items.push('sep', { label: t('Snap to nearest grid'), icon: 'magnet', keys: 'Shift+G', onSelect: () => st.snapToGrid(sh.id, st.selIds(sh.id)) });
      const c0 = k === 'c' ? sh.components.find(c => c.id === id) : null;
      if (c0 && isAsm(c0.ref)) { const exp = c0.ref.startsWith('asmx:'); items.push('sep', { label: exp ? t('Collapse to block') : t('Expand (show circuit)'), icon: exp ? 'minimize-2' : 'maximize-2', onSelect: () => st.D.value?.expand?.(st.selIds(sh.id), !exp) }, { label: t('Edit in place'), icon: 'pencil', onSelect: () => st.D.value?.editInPlace?.(id) }, { label: t('Open assembly sheet'), icon: 'external-link', onSelect: () => st.D.value?.openSource?.(id) }); }
      if (c0 && n === 1 && IL.canReverse(sh, c0)) items.push('sep', { label: t('Turn flow round (in line)'), icon: 'arrow-left-right', onSelect: () => st.reverseInLine(sh.id, c0.id) });
      if (k === 'c') items.push('sep', iso ? { label: t('Show all (end isolate)'), icon: 'eye', onSelect: () => { st.isolate.value = null; } } : { label: t('Isolate (ghost the rest)'), icon: 'focus', onSelect: () => { st.isolate.value = { sheet: sh.id, ids: st.selIds(sh.id) }; } });
    } else items = [...(st.phone.peek() ? [{ label: t('Sheet properties'), icon: 'layout-template', onSelect: () => st.canvasHooks.openSheetProps?.() } as MenuItem, 'sep' as const] : []), ...(iso ? [{ label: t('Show all (end isolate)'), icon: 'eye', onSelect: () => { st.isolate.value = null; } } as MenuItem, 'sep' as const] : []), { label: t('Paste'), icon: 'clipboard-paste', keys: 'Ctrl+V', disabled: !st.hasClip.value, onSelect: () => runCmd('edit.paste') }, { label: t('Select All'), icon: 'box-select', keys: 'Ctrl+A', onSelect: () => runCmd('edit.selectAll') }, 'sep', { label: t('Zoom to Fit'), icon: 'scan', keys: 'Ctrl+0', onSelect: () => runCmd('view.zoomFit') }, { label: t('Run Rule Check'), icon: 'shield-check', keys: 'F7', onSelect: () => runCmd('menu.ruleCheck') }];
    if (!hit) items.push('sep', { label: t('Snap all to nearest grid'), icon: 'magnet', keys: 'Shift+G', onSelect: () => st.snapToGrid(sh.id, []) });
    if (!hit) items.push('sep', { label: t('Add connector blocker here'), icon: 'x-circle', onSelect: () => { const tg = findTarget(w); const q = tg?.kind === 'port' ? [tg.x, tg.y] : [snap(w[0]), snap(w[1])]; st.addBlocker(sh.id, q[0], q[1]); } },
      { label: t('Show connector blockers'), icon: 'eye', checked: o.blockers, onSelect: () => st.toggleBlockers() }, { label: t('Auto connect'), icon: 'route', checked: RL.dprefs().autoConnect, onSelect: () => RL.setDPref('autoConnect', !RL.dprefs().autoConnect) },
      { label: t('Grid ruler'), icon: 'ruler', checked: RL.dprefs().ruler, onSelect: () => RL.setDPref('ruler', !RL.dprefs().ruler) });
    openContextMenu(e, items);
  }
  // keyboard while the canvas is shown (single-letter tools are commands, see commands.ts)
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement; if (S.modal.value || /INPUT|TEXTAREA|SELECT/.test(tg?.tagName) || tg?.isContentEditable) return;
      if (e.key === ' ' && !I.space) { I.space = true; if (wrap.current) wrap.current.style.cursor = 'grab'; e.preventDefault(); }
      if (e.key === 'Escape') { if (I.draw) I.draw = null; else if (st.tool.value !== 'select') { st.tool.value = 'select'; st.placing.value = null; I.ghost = null; clearSnap(); } else st.setSel(sh.id, []); redraw(); }
      if (e.key === 'Enter' && I.draw) finish(null, []);
      if (e.key === 'Backspace' && I.draw) { e.preventDefault(); if (I.draw.pts.length > 1) I.draw.pts.pop(); else I.draw = null; redraw(); }
      if (e.key.startsWith('Arrow') && st.selIds(sh.id).length && !I.draw) { e.preventDefault(); const s = e.shiftKey ? 1 : G; const dx = e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0, dy = e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0; st.moveIds(sh.id, st.selIds(sh.id), dx, dy, 'Nudge'); }
    };
    const ku = (e: KeyboardEvent) => { if (e.key === ' ') { I.space = false; if (wrap.current) wrap.current.style.cursor = ''; } };
    window.addEventListener('keydown', kd); window.addEventListener('keyup', ku); return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); };
  }, [sh.id]);
  useEffect(() => { if (!st.LINE_TOOLS.has(tool)) I.draw = null; else if (I.draw) I.draw.kind = tool; if (tool !== 'place') { I.ghost = null; if (!I.dragGhost) clearSnap(); } redraw(); }, [tool]);
  useEffect(() => { if (st.tool.value === 'place' && st.placing.value && I.cur) { const s = lineSnapAt(st.placing.value.ref, I.cur); setSnap(s); if (s) I.ghost = [s.x, s.y]; redraw(); } }, [st.lineFlip.value]);
  // drag from the Parts panel
  const onDragOver = (e: DragEvent) => { if (!st.dragPart.ref) return; e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; if (st.dragPart.ref.startsWith('tpl:')) return; const w = toW(e); I.cur = w; const s = e.altKey ? null : lineSnapAt(st.dragPart.ref, w); setSnap(s); noRoom(e.altKey ? undefined : st.dragPart.ref, w, s); I.ghost = s ? [s.x, s.y] : [snap(w[0]), snap(w[1])]; I.dragGhost = st.dragPart.ref; redraw(); };
  const onDrop = (e: DragEvent) => { if (!st.dragPart.ref) return; e.preventDefault(); const w = toW(e); if (st.dragPart.ref.startsWith('tpl:')) TP.placeTemplate(sh.id, st.dragPart.ref.slice(4), w[0], w[1]); else { const nr = !e.altKey && !I.snap && I.noRoom; const nid = st.addPart(sh.id, st.dragPart.ref, snap(w[0]), snap(w[1]), 0, false, e.altKey ? null : I.snap); if (nr && nid) noRoomToast(nid); } st.dragPart.ref = ''; I.ghost = null; I.dragGhost = null; clearSnap(); redraw(); };
  const onDragLeave = () => { I.ghost = null; I.dragGhost = null; clearSnap(); redraw(); };

  // ----- static layers -----
  const fz = RL.frameZones(S.project.value, sh);
  const frame = useMemo(() => inf ? '' : frameSvg(sh, { sheetNo: ctx.sheetNo, sheets: ctx.sheets, project: ctx.project, units: ctx.units, zones: fz }).svg, [inf, sh.size, sh.orient, sh.scale, sh.name, sh.title, sh.type, ctx.sheetNo, ctx.sheets, ctx.project, ctx.units, fz?.join('x')]);
  const ghostSvg = useMemo(() => ghost ? sheetBody({ ...ghost.host, components: ghost.host.components.filter(c => c.id !== ghost.inst.id) }, { fmt: st.fmtQ, layers: false }) : '', [ghost?.host, ghost?.inst.id]);
  const deg = junctionDegree(sh);
  const xover = useMemo(() => elec || mixed ? E.overlaySvg(sh, S.project.value) : '', [elec, mixed, S.project.value?.circuits]);
  const px = (n: number) => n / v.z; // screen px → world mm
  const showPorts = !simOn && (st.LINE_TOOLS.has(tool) || tool === 'junction');
  const minorOk = G * v.z >= 7; const gstep = minorOk ? G : G * 10 / (G * v.z >= 1.2 ? 2 : 1);
  const ghostRef = tool === 'place' ? st.placing.value?.ref : I.dragGhost; const gp = st.placing.value;
  const fmt = st.fmtQ;
  // visible world rectangle (infinite grid, minimap)
  const vis = [-v.px / v.z, -v.py / v.z, (sz.w - v.px) / v.z, (sz.h - v.py) / v.z];
  // simulation colouring
  const pmax = simOn ? Math.max(SIM!.maxP, 1e5) : 0;
  const lcp = LT.lineColorPrefs(); const pipeCol = (key: string) => { if (!simOn) return null; const nn = SIM!.f.pipeNode.get(key); if (nn == null) return null; return pColor(pShowOf(nn), pmax); };
  const dim = (id: string) => iso && !iso.has(id) ? .16 : 1;
  // preview of the line being drawn
  // ----- touch (phone and tablet): one finger works like the mouse, two fingers pinch-zoom and pan,
  // a long press opens the item menu, empty space pans, and a part being placed follows the finger until Place
  const T = useRef<any>({ pts: new Map<number, { x: number; y: number }>(), pinch: null, lp: 0, lpAt: null, skipUp: false }).current;
  const relXY = (e: PointerEvent) => { const r = svgR.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const clearLp = () => { if (T.lp) { clearTimeout(T.lp); T.lp = 0; } };
  function tDown(e: PointerEvent) {
    if (e.pointerType !== 'touch') { onDown(e); return; }
    if (S.modal.value) return; T.pts.set(e.pointerId, relXY(e)); (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    if (T.pts.size >= 2) { clearLp(); if (I.elecHeld) { ELEC?.operate(I.elecHeld, false); I.elecHeld = null; simFrame.value++; } I.drag = null; const [a, b] = [...T.pts.values()];
      T.pinch = { d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, v0: { ...view() } }; T.skipUp = true; redraw(); return; }
    T.skipUp = false;
    if (st.tool.value === 'place' && st.placing.value && !simOn) { onMove(e); st.ghostOn.value = !!I.ghost; return; } // the ghost follows the finger; the Place button puts it down
    const viewOnly = st.phone.peek() && !st.phoneEdit.peek() && !simOn && !elOn; // phone, not editing: look and select only
    I.phoneTap = st.phone.peek(); try { onDown(e); } finally { I.phoneTap = false; } // phone: a finger on a part selects it (lines are drawn with the Line tool)
    if (viewOnly && st.tool.value !== 'select') st.tool.value = 'select'; // a tap on a port does not start a line
    if (I.drag?.mode === 'band' || (viewOnly && (I.drag?.mode === 'move' || I.drag?.mode === 'seg'))) I.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, v0: { ...view() } }; // a finger on empty space pans (two fingers zoom)
    if (!elOn) { const sx = e.clientX, sy = e.clientY, tg = e.target; T.lpAt = { x: sx, y: sy };
      T.lp = window.setTimeout(() => { T.lp = 0; if (!T.lpAt || T.pts.size !== 1) return; I.drag = null; T.skipUp = true; try { navigator.vibrate?.(15); } catch { }
        onCtx({ preventDefault() { }, stopPropagation() { }, clientX: sx, clientY: sy, target: tg, pageX: sx, pageY: sy } as any); }, 520); }
  }
  function tMove(e: PointerEvent) {
    if (e.pointerType !== 'touch') { onMove(e); return; }
    if (!T.pts.has(e.pointerId)) return; T.pts.set(e.pointerId, relXY(e));
    if (T.lpAt && Math.hypot(e.clientX - T.lpAt.x, e.clientY - T.lpAt.y) > 9) { clearLp(); T.lpAt = null; }
    if (T.pinch && T.pts.size >= 2) { const [a, b] = [...T.pts.values()]; const p0 = T.pinch; const d = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)); const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const z = Math.max(0.25, Math.min(60, p0.v0.z * d / p0.d0)); const wx = (p0.m0.x - p0.v0.px) / p0.v0.z, wy = (p0.m0.y - p0.v0.py) / p0.v0.z; setView({ z, px: m.x - wx * z, py: m.y - wy * z }); return; }
    if (T.pinch) return;
    if (st.tool.value === 'place' && st.placing.value && !simOn) { onMove(e); st.ghostOn.value = !!I.ghost; return; }
    const d = I.drag; if (d && 'sx' in d && !d.started && d.mode !== 'pan' && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 9) return; // a finger wobbles: do not move a part by accident
    onMove(e);
  }
  function tUp(e: PointerEvent) {
    if (e.pointerType !== 'touch') { onUp(e); return; }
    T.pts.delete(e.pointerId); clearLp(); T.lpAt = null;
    if (T.pinch) { if (T.pts.size < 2) T.pinch = null; if (!T.pts.size) T.skipUp = false; I.drag = null; return; }
    if (T.skipUp) { T.skipUp = false; I.drag = null; if (I.elecHeld) { ELEC?.operate(I.elecHeld, false); I.elecHeld = null; simFrame.value++; } return; }
    if (st.tool.value === 'place' && st.placing.value && !simOn) return;
    onUp(e);
  }
  // phone: a part picked for placing appears in the middle of the view at once, so Place works without a tap
  const plRef = st.placing.value?.ref;
  useEffect(() => { if (!st.phone.peek() || !plRef || !sz.w || simOn) return; const vv = view(); const w = [(sz.w / 2 - vv.px) / vv.z, (sz.h / 2 - vv.py) / vv.z]; I.cur = w;
    const s = lineSnapAt(plRef, w); setSnap(s); I.ghost = s ? [s.x, s.y] : [snap(w[0]), snap(w[1])]; st.ghostOn.value = true; redraw(); }, [plRef, sz.w]);
  useEffect(() => { if (!plRef) st.ghostOn.value = false; }, [plRef]);
  st.canvasHooks.hasGhost = () => !!I.ghost;
  st.canvasHooks.place = () => { const pl = st.placing.value; if (!pl || !I.ghost) return false; const nr = !I.snap && I.noRoom;
    const nid = st.addPart(sh.id, pl.ref, I.ghost[0], I.ghost[1], pl.rot, pl.mirror, I.snap); if (nr && nid) noRoomToast(nid); clearSnap(); st.placing.value = null; st.tool.value = 'select'; I.ghost = null; st.ghostOn.value = false; redraw(); return !!nid; };
  let preview: number[][] | null = null; if (I.draw && I.cur) { const tg = I.hover && I.hover.kind ? I.hover : null; const cur = tg ? [tg.x, tg.y] : [snap(I.cur[0]), snap(I.cur[1])]; preview = [...I.draw.pts, ...route(I.draw, cur, tg)]; }
  // grid ruler, reference lines (shared by the sheets of this machine), cross-reference text
  const dpr = RL.dprefs(); const rulerOn = dpr.ruler; const zones = RL.zonesOf(S.project.value, sh);
  const rsel = RL.refSel.value; const showLines = RL.linesShown('canvas', simOn);
  const liveLines = (() => { const l = rlines.map(x => { const q = dg?.mode === 'rpin' && dg.started && dg.id === x.id ? { ...x, pos: dg.cur } : x; return q.id === rsel ? { ...q, weight: (q.weight || .35) * 1.8, opacity: Math.max(q.opacity, .85) } : q; });
    if (dg?.mode === 'rnew') l.push({ id: '_new', dir: dg.dir, pos: dg.cur, tag: '', on: true, ...RL.DEF_LINE }); return l; })();
  const lineBox = inf ? [vis[0], vis[1], vis[2], vis[3]] : [0, 0, W, H];
  const xtexts = useMemo(() => dpr.xrefText && S.project.value ? LR.xrefTexts(S.project.value, sh) : [], [dpr.xrefText, S.project.value?.circuits, S.project.value?.nodes, sh]);
  const mm = inf ? (() => { const b = contentBB(sh) || [vis[0], vis[1], vis[2], vis[3]]; return [Math.min(b[0], vis[0]) - 10, Math.min(b[1], vis[1]) - 10, Math.max(b[2], vis[2]) + 10, Math.max(b[3], vis[3]) + 10]; })() : [0, 0, W, H];

  return <div class={'dcanvas' + (simOn ? ' simon' : '') + (inf ? ' inf' : '') + (rulerOn ? ' ruler' : '')} ref={wrap} tabIndex={0} aria-label={t('Circuit sheet') + ' ' + sh.name} data-tool={tool}
    onDragOver={onDragOver as any} onDrop={onDrop as any} onDragLeave={onDragLeave}>
    <svg ref={svgR} width={sz.w || 10} height={sz.h || 10} onPointerDown={tDown as any} onPointerMove={tMove as any} onPointerUp={tUp as any} onPointerCancel={tUp as any} onDblClick={onDbl as any} onContextMenu={onCtx as any}
      onPointerLeave={() => { st.cursorInfo.value = null; if (I.hover) { I.hover = null; I.hoverKey = ''; redraw(); } }}>
      <defs>
        <pattern id={'dg_' + sh.id} width={gstep} height={gstep} patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r={px(1.05)} fill="#9AA8B8" /></pattern>
        <filter id="dshadow" x="-5%" y="-5%" width="110%" height="110%"><feDropShadow dx="0" dy={px(2)} stdDeviation={px(3)} flood-color="#1B2633" flood-opacity=".14" /></filter>
      </defs>
      <g transform={`translate(${r2(v.px)} ${r2(v.py)}) scale(${v.z})`}>
        {!inf && <><rect x="0" y="0" width={W} height={H} fill="#fff" filter="url(#dshadow)" /><g class="dframe" dangerouslySetInnerHTML={{ __html: frame }} /></>}
        {o.grid && (inf ? <rect x={Math.floor(vis[0] / gstep) * gstep} y={Math.floor(vis[1] / gstep) * gstep} width={vis[2] - vis[0] + 2 * gstep} height={vis[3] - vis[1] + 2 * gstep} fill={`url(#dg_${sh.id})`} pointer-events="none" />
          : <rect x={area[0]} y={area[1]} width={area[2] - area[0]} height={area[3] - area[1]} fill={`url(#dg_${sh.id})`} pointer-events="none" />)}
        {inf && !ghost && isInfinite(sh) && <g pointer-events="none" opacity=".5"><line x1={-4} y1={0} x2={4} y2={0} stroke="#9AA8B8" stroke-width={px(1)} /><line x1={0} y1={-4} x2={0} y2={4} stroke="#9AA8B8" stroke-width={px(1)} /></g>}
        {ghost && <g transform={invXfAttr(ghost.inst)} opacity=".22" pointer-events="none" dangerouslySetInnerHTML={{ __html: ghostSvg }} />}
        {showLines && liveLines.length > 0 && <g class="drefl" pointer-events="none" dangerouslySetInnerHTML={{ __html: RL.linesSvg(liveLines, lineBox, undefined, sh.scale || 1) }} />}
        <g>{sh.enclosures.map(en0 => { const rz = dg?.mode === 'eresize' && dg.started && dg.id === en0.id ? dg.rect : null; const en = rz ? { ...en0, x: rz[0], y: rz[1], w: rz[2], h: rz[3] } : en0; const [dx, dy] = off(en.id); const on = selSet.has(en.id); return <g data-hit={'e:' + en.id} opacity={dim(en.id)}>
          <rect x={en.x + dx} y={en.y + dy} width={en.w} height={en.h} fill="none" stroke={on ? SELC : INK} stroke-width={on ? .55 : .35} stroke-dasharray={ENCL_DASH} />
          <rect x={en.x + dx} y={en.y + dy} width={en.w} height={en.h} fill="none" stroke="transparent" stroke-width={px(8)} pointer-events="stroke" />
          {en.label && <text x={en.x + dx + 2} y={en.y + dy + 5} font-size="3" fill={INK} font-family="IBM Plex Sans, Arial">{en.label}</text>}
          {rz && <g transform={`translate(${en.x + en.w + px(10)} ${en.y + en.h + px(16)}) scale(${1 / v.z})`} pointer-events="none"><rect x="0" y="-12" width="118" height="18" rx="9" fill="#fff" stroke={SELC} /><text x="8" y="1" font-size="11" font-family="JetBrains Mono, Consolas, monospace" fill={INK}>{r2(en.w)} × {r2(en.h)} mm</text></g>}
          {on && !simOn && !ghost && ids.length === 1 && !moving && ENCL_HANDLES.map(([dir, fx, fy]) => <rect data-ehandle={en.id + '|' + dir} class="dehandle" x={en.x + en.w * fx - px(4)} y={en.y + en.h * fy - px(4)} width={px(8)} height={px(8)} fill="#fff" stroke={SELC} stroke-width={px(1.3)} style={{ cursor: HCUR[dir] }}><title>{t('Drag to resize the enclosure')}</title></rect>)}</g>; })}</g>
        <g>{sh.pipes.map(p => { const pts = pipePts(p); const d = ptsD(pts); const L = LINE[p.kind] || LINE.work; const on = selSet.has(p.id); const ev = elOn && (elec || isWireKind(p.kind)) ? ELEC!.wireVolt(sh.id, p.id) : null; const sc = ev != null ? elecWireCol(ev) : pipeCol((kp || '') + '|' + p.id); return <g data-hit={'p:' + p.id} class="dpipe" opacity={dim(p.id)}>
          {ev != null && <title>{`${t('Wire')} ${E.wireNo(S.project.value, sh.id, p.id)}: ${Math.abs(ev) < 0.05 ? '0 V' : ev.toFixed(1) + ' V'}`}</title>}
          {simOn && SIM!.alerts.has((kp || '') + '|' + p.id) && S.prefs.value.sim?.alerts !== false && <path d={d} fill="none" class="dalert" stroke="#F59E0B" stroke-width={L.w + 1.6} opacity=".7" />}
          <path d={d} fill="none" stroke={on ? SELC : sc || (!simOn && LT.lineColor(sh, p, lcp)) || INK} stroke-width={on ? L.w + .25 : sc ? L.w + .3 : L.w} stroke-dasharray={L.dash || undefined} stroke-linejoin="miter" />
          <path d={d} fill="none" stroke="transparent" stroke-width={px(9)} pointer-events="stroke" />
          {on && !simOn && pts.map(q => <rect x={q[0] - px(3)} y={q[1] - px(3)} width={px(6)} height={px(6)} fill="#fff" stroke={SELC} stroke-width={px(1.2)} pointer-events="none" />)}
          {(!p.a || !p.b) && [!p.a ? pts[0] : null, !p.b ? pts[pts.length - 1] : null].filter(Boolean).map((q: any) => <circle cx={q[0]} cy={q[1]} r={1.2} fill="#fff" stroke={PORTC} stroke-width={.4} pointer-events="none" />)}
          {simOn && <FlowArrows pts={pts} k={(kp || '') + '|' + p.id} />}
        </g>; })}</g>
        <g>{sh.junctions.map(j => { const [dx, dy] = off(j.id); const n = deg.get(j.id) || 0; const on = selSet.has(j.id); return <g data-hit={'j:' + j.id} opacity={dim(j.id)}>
          {n >= 3 && <circle cx={j.x + dx} cy={j.y + dy} r={1} fill={on ? SELC : INK} />}
          {(on || n < 3) && !simOn && <circle cx={j.x + dx} cy={j.y + dy} r={n < 3 ? 1.1 : 2} fill={n < 3 ? '#fff' : 'none'} stroke={on ? SELC : PORTC} stroke-width={.35} />}
          <circle cx={j.x + dx} cy={j.y + dy} r={px(7)} fill="transparent" /></g>; })}</g>
        <g>{sh.components.map(c => { const g = geomOf(c.ref); const [dx, dy] = off(c.id); const cc = dx || dy ? { ...c, x: c.x + dx, y: c.y + dy } : c; const b = xfBB(cc, g.bb); const on = selSet.has(c.id); const hov = I.hover?.end?.c === c.id;
          const lp = labelPos(cc, g); const conn = g.kind === 'conn';
          const ms = simOn && !conn && MS.isPrimeMover(c) ? MS.motorState(c) : null; // 0.8: a motor on the sheet: running / stopped, click to switch
          const rd = ms ? { text: ms.stalled ? t('stalled · click') : ms.tripped ? t('tripped · click') : ms.on ? t('running') : t('stopped · click to start'), on: ms.on } : elOn && !conn && (elec || eparts.has(c.id)) ? ELEC!.partRead(c.id) : simOn && !conn ? SIM!.el((kp || '') + c.id)?.read?.(SIM!) : null; const kv = rd ? rd.text : conn ? '' : keyValues(c, g, fmt);
          return <g data-hit={'c:' + c.id} class={'dpart' + (g.kind === 'asm' ? ' dasm' : '')} opacity={dg?.snap && dg.ids[0] === c.id ? .2 : dim(c.id)}>
            <rect x={b[0] - 1.5} y={b[1] - 1.5} width={b[2] - b[0] + 3} height={b[3] - b[1] + 3} fill="transparent" stroke={on ? SELC : hov ? HOV : 'none'} stroke-width={px(1)} stroke-dasharray={on ? `${px(4)} ${px(3)}` : undefined} />
            {simOn && SIM!.alerts.has((kp || '') + c.id) && S.prefs.value.sim?.alerts !== false && <rect x={b[0] - 3} y={b[1] - 3} width={b[2] - b[0] + 6} height={b[3] - b[1] + 6} class="dalert" fill="rgba(245,158,11,.14)" stroke="#F59E0B" stroke-width=".6" rx="1.5" pointer-events="none" />}
            {elOn && (() => { const ps: any = ELEC!.part(c.id); if (!ps) return null; const bad = ps.trip || ps.fault; const live = ps.on || ps.closed || ps.ready || ps.enabled;
              return <rect x={b[0] - 2} y={b[1] - 2} width={b[2] - b[0] + 4} height={b[3] - b[1] + 4} rx="1.2" fill={bad ? 'rgba(220,38,38,.16)' : live ? 'rgba(21,128,61,.14)' : 'none'} stroke={bad ? '#DC2626' : live ? '#15803D' : 'none'} stroke-width=".5" pointer-events="none" />; })()}
            {simOn ? <SimPart c={cc} g={g} k={c.id} path={kp || ''} top /> : <g transform={xfAttr(cc)} dangerouslySetInnerHTML={{ __html: g.inner }} />}
            {c.labelPos !== 'hidden' && <text x={lp.x} y={lp.y} font-size={conn ? 3 : 3.4} font-weight="700" text-anchor={lp.anchor} fill={conn ? INK : SELC} font-family="IBM Plex Sans, Arial" pointer-events="none">{c.tag}</text>}
            {c.labelPos !== 'hidden' && kv && <text x={lp.x} y={lp.y + 3.6} font-size="2.5" text-anchor={lp.anchor} fill={rd ? (rd.on ? '#15803D' : '#0A4F99') : '#5B6878'} font-weight={rd ? 600 : 400} font-family="JetBrains Mono, Consolas, monospace" pointer-events="none">{kv}</text>}
            {on && !simOn && [[b[0] - 1.5, b[1] - 1.5], [b[2] + 1.5, b[1] - 1.5], [b[0] - 1.5, b[3] + 1.5], [b[2] + 1.5, b[3] + 1.5]].map(q => <rect x={q[0] - px(3)} y={q[1] - px(3)} width={px(6)} height={px(6)} fill="#fff" stroke={SELC} stroke-width={px(1.2)} />)}
          </g>; })}</g>
        {(elec || mixed) && <g pointer-events="none" dangerouslySetInnerHTML={{ __html: xover }} />}
        <g>{sh.texts.map(tx => { const [dx, dy] = off(tx.id); const on = selSet.has(tx.id); return <text data-hit={'t:' + tx.id} x={tx.x + dx} y={tx.y + dy} font-size={tx.h} fill={on ? SELC : INK} opacity={dim(tx.id)} font-family="IBM Plex Sans, Arial" text-decoration={on ? 'underline' : undefined}>{tx.s}</text>; })}</g>
        {xtexts.length > 0 && <g class="dxref">{xtexts.map(x => { const [dx, dy] = off(x.comp); return <text data-xgo={x.go.sheet + '|' + x.go.comp} x={x.x + dx} y={x.y + dy} font-size="2.1" fill={SELC} opacity={dim(x.comp)} font-family="JetBrains Mono, Consolas, monospace"><title>{t('Cross-reference — click to go to') + '\n' + x.title}</title>{x.text}</text>; })}</g>}
        {o.blockers && !simOn && <g>{(sh.blockers || []).map(b => { const [dx, dy] = off(b.id); const on = selSet.has(b.id); const r = px(5); const x = b.x + dx, y = b.y + dy; const col = on ? SELC : BLKC;
          return <g data-hit={'b:' + b.id} class="dblk" opacity={b.off ? .5 : 1}><title>{(b.name || t('Connector blocker')) + (b.note ? ' — ' + b.note : '') + (b.off ? ' · ' + t('off') : '')}</title>
            <circle cx={x} cy={y} r={r} fill="#fff" stroke={col} stroke-width={px(1.5)} stroke-dasharray={b.off ? `${px(2)} ${px(2)}` : undefined} />
            <path d={`M${x - r * .5},${y - r * .5}L${x + r * .5},${y + r * .5}M${x + r * .5},${y - r * .5}L${x - r * .5},${y + r * .5}`} stroke={col} stroke-width={px(1.5)} />
            <circle cx={x} cy={y} r={px(9)} fill="transparent" />{b.name && <text x={x + px(8)} y={y - px(6)} font-size={px(10)} fill={col} font-family="IBM Plex Sans, Arial">{b.name}</text>}</g>; })}</g>}
        {!simOn && !ghost && <AiGhost sheetId={sh.id} />}
        {/* ports: open ports always (orange), every port while piping */}
        {(o.ports || showPorts) && !moving && !simOn && <g pointer-events="none">{ports.map(p => { const used = (usedEnds.get(p.c + ':' + p.key) || 0) > 0; if (used && !showPorts) return null; if (!elec && p.domain === 'electrical' && !eparts.has(p.c) && !used && !(showPorts && isWireKind(I.draw?.kind || tool))) return null; return <circle cx={p.wx} cy={p.wy} r={showPorts ? px(4) : px(3.2)} fill={used ? '#fff' : '#FFF4EC'} stroke={used ? SELC : PORTC} stroke-width={px(1.3)} />; })}</g>}
        {I.hover && !simOn && (showPorts || I.hover.kind === 'port') && !I.drag && <g pointer-events="none"><circle cx={I.hover.x} cy={I.hover.y} r={px(7)} fill="none" stroke={PORTC} stroke-width={px(2)} />
          <g transform={`translate(${I.hover.x + px(12)} ${I.hover.y + px(4)}) scale(${1 / v.z})`}><rect x="0" y="-12" width={(I.hover.label.length + 7) * 6.6 + 10} height="18" fill="#fff" stroke="#C9D3DE" /><text x="6" y="1" font-size="11" font-family="JetBrains Mono, Consolas, monospace" fill={INK}>{(I.hover.kind === 'port' ? 'port ' : I.hover.kind === 'junc' ? 'junction ' : '') + I.hover.label}</text></g></g>}
        {preview && <path d={ptsD(preview)} fill="none" stroke={SELC} stroke-width={(LINE[I.draw.kind] || LINE.work).w} stroke-dasharray={(LINE[I.draw.kind] || LINE.work).dash || undefined} pointer-events="none" />}
        {preview && preview.slice(0, I.draw.pts.length).map(q => <circle cx={q[0]} cy={q[1]} r={px(2.5)} fill={SELC} pointer-events="none" />)}
        {(() => { // rings where the part fits; the line it snaps to; a note naming the line and the new tag
          const mv = dg?.mode === 'move' && dg.started && dg.lineRef; const slots: IL.Slot[] | null = mv ? dg.slots : ghostRef && I.ghost ? I.slots : null; const sn: IL.Slot | null = mv ? dg.snap : ghostRef && I.ghost ? I.snap : null;
          if (!sn && I.noRoom && (mv || (ghostRef && I.ghost))) { const nrRef = mv ? dg.lineRef : ghostRef!; const mc0 = mv ? sh.components.find(c => c.id === dg.ids[0]) : null; const at = I.cur || I.ghost; const msg = `${t('No room for')} ${mc0 ? mc0.tag : IL.tagPreview(S.project.value, sh, nrRef)} ${t('on this line · make it longer or move parts apart')}`;
            return <g pointer-events="none"><path d={ptsD(livePts(sh, I.noRoom))} fill="none" stroke="#C62828" stroke-width={px(8)} stroke-linecap="round" opacity=".16" />
              {at && <g transform={`translate(${at[0] + px(14)} ${at[1] - px(16)}) scale(${1 / v.z})`}><rect x="0" y="-13" width={msg.length * 6.3 + 14} height="20" rx="10" fill="#fff" stroke="#C62828" /><text x="7" y="1" font-size="11" font-family="IBM Plex Sans, Arial" fill={INK}>{msg}</text></g>}</g>; }
          if (!slots && !sn) return null; const r = Math.max(2.2, px(8));
          const ref = mv ? dg.lineRef : ghostRef!; const mc = mv ? sh.components.find(c => c.id === dg.ids[0]) : null;
          const note = sn ? `${mc ? mc.tag : IL.tagPreview(S.project.value, sh, ref)} ${sn.mode === 'tee' ? t('teed off') : t('into')} ${IL.lineName(sh, sn)}${tool === 'place' && sn.mode === 'inline' ? ' · ' + t('R turns the flow round') : ''}` : '';
          return <g pointer-events="none">
            {(slots || []).filter(q => q !== sn).map(q => <g class="dslot"><circle cx={q.mark[0]} cy={q.mark[1]} r={r} fill="rgba(10,100,194,.14)" stroke={SELC} stroke-width={px(1.2)} /><path d={`M${q.mark[0] - r * .45},${q.mark[1]}h${r * .9}M${q.mark[0]},${q.mark[1] - r * .45}v${r * .9}`} stroke={SELC} stroke-width={px(1.5)} stroke-linecap="round" /></g>)}
            {sn && <path d={ptsD(sn.segPts)} fill="none" stroke={SELC} stroke-width={px(10)} stroke-linecap="round" opacity=".18" />}
            {sn && sn.mode === 'tee' && <path d={ptsD([sn.portW!, sn.j!])} fill="none" stroke={SELC} stroke-width={(LINE[sn.pipeKind] || LINE.work).w} stroke-dasharray={(LINE[sn.pipeKind] || LINE.work).dash || undefined} />}
            {sn && sn.mode === 'tee' && <circle cx={sn.j![0]} cy={sn.j![1]} r={1} fill={SELC} />}
            {mv && sn && <g opacity=".8"><g transform={xfAttr({ x: sn.x, y: sn.y, rot: sn.rot })} dangerouslySetInnerHTML={{ __html: geomOf(ref).inner }} /></g>}
            {sn && <g transform={`translate(${sn.mark[0] + px(14)} ${sn.mark[1] - px(16)}) scale(${1 / v.z})`}><rect x="0" y="-13" width={note.length * 6.3 + 14} height="20" rx="10" fill="#fff" stroke={SELC} /><text x="7" y="1" font-size="11" font-family="IBM Plex Sans, Arial" fill={INK}>{note}</text></g>}
          </g>; })()}
        {ghostRef && I.ghost && (() => { const g = geomOf(ghostRef); const asm = isAsm(ghostRef); const c = { x: I.ghost[0] - (asm ? (g.bb[0] + g.bb[2]) / 2 : 0), y: I.ghost[1] - (asm ? (g.bb[1] + g.bb[3]) / 2 : 0), rot: I.snap ? I.snap.rot : gp && tool === 'place' ? gp.rot : 0, mirror: I.snap ? false : gp && tool === 'place' ? gp.mirror : false }; return <g opacity={I.snap ? .8 : .55} pointer-events="none"><g transform={xfAttr(c)} dangerouslySetInnerHTML={{ __html: g.inner }} /></g>; })()}
        {I.drag?.mode === 'band' && I.drag.started && (() => { const d = I.drag; const cr = d.w1[0] < d.w0[0]; return <rect x={Math.min(d.w0[0], d.w1[0])} y={Math.min(d.w0[1], d.w1[1])} width={Math.abs(d.w1[0] - d.w0[0])} height={Math.abs(d.w1[1] - d.w0[1])} fill={cr ? 'rgba(21,128,61,.06)' : 'rgba(10,100,194,.06)'} stroke={cr ? '#15803D' : SELC} stroke-width={px(1)} stroke-dasharray={cr ? `${px(5)} ${px(3)}` : undefined} pointer-events="none" />; })()}
        {I.drag?.mode === 'encl' && <rect x={Math.min(I.drag.w0[0], I.drag.w1[0])} y={Math.min(I.drag.w0[1], I.drag.w1[1])} width={Math.abs(I.drag.w1[0] - I.drag.w0[0])} height={Math.abs(I.drag.w1[1] - I.drag.w0[1])} fill="none" stroke={SELC} stroke-width=".35" stroke-dasharray={ENCL_DASH} pointer-events="none" />}
      </g>
      {rulerOn && <RulerBar z={zones} v={v} sz={sz} lines={rlines} sel={rsel} live={dg?.mode === 'rpin' && dg.started ? { id: dg.id, pos: dg.cur } : null} />}
    </svg>
    <Readout />
    {simOn && <SimLegend pmax={pmax} />}
    {simOn && <LineTip />}{simOn && <LivePopup />}
    {iso && <div class="disobar"><Icon name="focus" size={13} />{t('Isolated')} · {iso.size} {t('items')}<button class="link" onClick={() => { st.isolate.value = null; }}>{t('Show all')}</button></div>}
    <MiniMap sh={sh} v={v} sz={sz} box={mm} onPan={(px_, py_) => setView({ ...v, px: px_, py: py_ })} />{(() => { const o = st.ovState.peek(); if (!o || o.sheet !== sh.id || o.v !== v || o.sz !== sz || o.box !== mm) queueMicrotask(() => { st.ovState.value = { sheet: sh.id, v, sz, box: mm }; }); return null; })()}
    {lcp.on && lcp.legend && !simOn && (() => { const us = LT.usesOnSheet(sh, lcp); return us.length ? <div class="dlinekey" aria-label={t('Line colours')}>{us.map(u => <span><i style={{ background: u.color }} />{t(u.name)}</span>)}</div> : null; })()}
    {!sh.components.length && !sh.pipes.length && tool === 'select' && !simOn && <div class="dhint"><b>{inf ? t('Empty canvas') : t('Empty sheet')}</b><span>{(elec ? t('Drag a part from the Parts panel, or click a part and then click on the sheet. Click a terminal to start a wire.') : t('Drag a part from the Parts panel, or click a part and then click on the sheet. Click a port to start a working line.'))}{inf ? ' ' + t('The canvas has no edges — double-click empty space to fit the drawing.') : ''}</span></div>}
  </div>;
}

// ---------- live part in the simulation (valves slide, cylinders move, nested assemblies show their state) ----------
function SimPart({ c, g, k, path, top }: { c: Comp; g: Geom; k: string; path: string; top?: boolean }) { // top: drawn on the sheet shown (path: its place in the machine), not inside an expanded assembly
  const key = path + k; const se: any = SIM?.el(key);
  // own subscription, only for parts that move every frame (valve spools, cylinders, shut-off taps); the rest redraw with the canvas
  if ((g.vparts && se?.kind === 'valve') || (g.anim && se?.kind === 'actuator') || se?.kind === 'shutoff') simFrame.value;
  if (g.vparts && se?.kind === 'valve') { const vp = g.vparts; const dx = (vp.rest - se.state.pos) * 4 * VU; const bx = (vp.rest * 4 - vp.cx) * VU;
    return <g transform={xfAttr(c)} data-simv={key}><rect x={bx} y={-10} width={20} height={20} fill="rgba(10,100,194,.10)" /><g dangerouslySetInnerHTML={{ __html: vp.stat }} /><g transform={`translate(${r2(dx)} 0)`} dangerouslySetInnerHTML={{ __html: vp.move }} />
      <rect x={g.bb[0] - Math.abs(dx)} y={g.bb[1]} width={g.bb[2] - g.bb[0] + 2 * Math.abs(dx)} height={g.bb[3] - g.bb[1]} fill="transparent" /></g>; }
  if (g.anim && se?.kind === 'actuator') { const a = g.anim; const s = se.state.x / se.state.L; const dx = (s - a.s0) * a.travel;
    return <g transform={xfAttr(c)} data-simk={key} style={{ cursor: 'pointer' }}><g dangerouslySetInnerHTML={{ __html: a.stat }} /><g transform={`translate(${r2(dx)} 0)`} dangerouslySetInnerHTML={{ __html: a.move }} /></g>; }
  if (se?.kind === 'shutoff') return <g transform={xfAttr(c)} data-simt={key} style={{ cursor: 'pointer' }}><g dangerouslySetInnerHTML={{ __html: g.inner }} /><rect x={g.bb[0]} y={g.bb[1]} width={g.bb[2] - g.bb[0]} height={g.bb[3] - g.bb[1]} fill={se.state.open ? 'rgba(21,128,61,.12)' : 'rgba(194,65,12,.12)'} /></g>;
  if (g.kind === 'asm' && g.asm?.expanded) { const ch = S.project.value?.circuits[g.asm.sheet] as Sheet | undefined; if (ch) return <g transform={xfAttr(c)}><SimSheet sh={ch} path={path + k + '/'} /></g>; }
  const mm = !se && !top && path && MS.isPrimeMover(c); // 0.8: a motor inside an expanded assembly: click to start / stop it
  return <g transform={xfAttr(c)} data-simk={se ? key : undefined} data-simm={mm ? key : undefined} style={(se && SIM?.live.get(key)) || mm ? { cursor: 'pointer' } : undefined}>{SIM?.alerts.has(key) && path && !top && <rect x={g.bb[0] - 2} y={g.bb[1] - 2} width={g.bb[2] - g.bb[0] + 4} height={g.bb[3] - g.bb[1] + 4} class="dalert" fill="rgba(245,158,11,.14)" stroke="#F59E0B" stroke-width=".6" />}<g dangerouslySetInnerHTML={{ __html: g.inner }} /></g>;
}
function SimSheet({ sh, path }: { sh: Sheet; path: string }) {
  simSlow.value; const pmax = Math.max(SIM?.maxP || 1e5, 1e5); const deg = junctionDegree(sh); // 0.8 speed: line colours and readouts 20 times a second; parts and arrows subscribe themselves
  return <g pointer-events="visiblePainted">
    {sh.enclosures.map(en => <rect x={en.x} y={en.y} width={en.w} height={en.h} fill="none" stroke={INK} stroke-width=".35" stroke-dasharray={ENCL_DASH} />)}
    {sh.pipes.map(p => { const k = path + '|' + p.id; const nn = SIM?.f.pipeNode.get(k); const L = LINE[p.kind] || LINE.work; const pts = livePts(sh, p); const d = ptsD(pts); return <g data-simp={k}>
      {SIM?.alerts.has(k) && S.prefs.value.sim?.alerts !== false && <path d={d} fill="none" class="dalert" stroke="#F59E0B" stroke-width={L.w + 1.6} opacity=".7" />}
      <path d={d} fill="none" stroke={nn != null ? pColor(pShowOf(nn), pmax) : INK} stroke-width={L.w + .3} stroke-dasharray={L.dash || undefined} />
      <path d={d} fill="none" stroke="transparent" stroke-width="3" /><FlowArrows pts={pts} k={k} /></g>; })}
    {sh.junctions.filter(j => (deg.get(j.id) || 0) >= 3).map(j => <circle cx={j.x} cy={j.y} r={1} fill={INK} />)}
    {sh.components.map(c => { const g = geomOf(c.ref); const lp = labelPos(c, g); const ms = g.kind !== 'conn' && MS.isPrimeMover(c) ? MS.motorState(c) : null; const rd = ms ? { text: ms.stalled ? t('stalled · click') : ms.tripped ? t('tripped · click') : ms.on ? t('running') : t('stopped · click to start'), on: ms.on } : g.kind !== 'conn' ? SIM?.el(path + c.id)?.read?.(SIM!) : null; return <g><SimPart c={c} g={g} k={c.id} path={path} />
      {c.labelPos !== 'hidden' && <text x={lp.x} y={lp.y} font-size={g.kind === 'conn' ? 3 : 3.4} font-weight="700" text-anchor={lp.anchor} fill={g.kind === 'conn' ? INK : SELC} font-family="IBM Plex Sans, Arial" pointer-events="none">{c.tag}</text>}
      {rd && <text x={lp.x} y={lp.y + 3.6} font-size="2.5" text-anchor={lp.anchor} fill={rd.on ? '#15803D' : '#0A4F99'} font-weight="600" font-family="JetBrains Mono, Consolas, monospace" pointer-events="none">{rd.text}</text>}</g>; })}
    {sh.texts.map(tx => <text x={tx.x} y={tx.y} font-size={tx.h} fill={INK} font-family="IBM Plex Sans, Arial">{tx.s}</text>)}
  </g>;
}
// moving arrows along a line in the direction of flow (Preferences › Simulation)
const ARROW_PH = new Map<string, { ph: number; t: number; sim: any; sp: number }>();
/** Dec 28 (evening) fix, "still minor jitter": the arrows of a line move at a speed that follows the line's flow speed
 *  smoothly (time constant ARROW_TAU), not frame by frame: on a pulsing flow the arrows sped up and slowed down every few
 *  frames. Phase and speed both run on one time base (animT, the run loop's wall clock); a step is capped at 0.1 s so a
 *  paused or hidden tab does not make the arrows jump, and a line that stops keeps its phase for when it starts again.
 *  Returns the phase (mm along the line, 0 … gap) and the speed (mm/s) for this frame. */
export const ARROW_TAU = 0.3;
export function flowArrowStep(k: string, q: number, vel: number, now: number, sim: any, gap = 100 / Math.max(1, (S.prefs.value.sim as any)?.count || 1)) {
  const target = 6 + 14 * Math.min(vel, 6); let A = ARROW_PH.get(k);
  if (!A || A.sim !== sim) { A = { ph: 0, t: now, sim, sp: target }; ARROW_PH.set(k, A); }
  const dt = Math.max(0, Math.min(0.1, now - A.t)); A.t = now;
  if (!q) return A; // stopped: the phase waits
  A.sp += (1 - Math.exp(-dt / ARROW_TAU)) * (target - A.sp); A.ph = (A.ph + dt * A.sp) % gap;
  return A;
}
function FlowArrows({ pts, k }: { pts: number[][]; k: string }) {
  // Dec 28 fix: the engine decides which lines carry flow (open path, threshold with hysteresis: engine/coresim.ts);
  // a line it shows as 0 draws nothing here (no second threshold that would flicker)
  simFrame.value; const m = S.prefs.value.sim; if (!m?.anim || !SIM) return null; const q = SIM.pipeQ.get(k); if (!q) { flowArrowStep(k, 0, 0, animT, SIM); return null; }
  const nn = SIM.f.pipeNode.get(k)!;
  const vel = SIM.pipeV.get(k) || 0; const sc = m.size / 100, al = m.len * sc, w = m.width * sc, gap = 100 / Math.max(1, m.count);
  const segs: number[] = []; let L = 0; for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); segs.push(l); L += l; } if (L < al * 1.5) return null;
  const dir = q > 0 ? 1 : -1; const ph = flowArrowStep(k, q, vel, animT, SIM, gap).ph;
  const at = (d: number) => { let acc = 0; for (let i = 0; i < segs.length; i++) { if (d <= acc + segs[i] || i === segs.length - 1) { const t0 = segs[i] ? (d - acc) / segs[i] : 0; const a = pts[i], b = pts[i + 1]; return { x: a[0] + (b[0] - a[0]) * t0, y: a[1] + (b[1] - a[1]) * t0, ux: (b[0] - a[0]) / (segs[i] || 1), uy: (b[1] - a[1]) / (segs[i] || 1) }; } acc += segs[i]; } return null; };
  const col = m.color === 'pressure' ? pColorDark(pShowOf(nn), Math.max(SIM.maxP, 1e5)) : m.color === 'accent' ? '#0A64C2' : m.color === 'white' ? '#fff' : '#1B2633';
  let dd = ''; for (let s0 = ph + al / 2; s0 < L - al / 2; s0 += gap) { const pos = dir > 0 ? s0 : L - s0; const p = at(pos); if (!p) continue; const ux = p.ux * dir, uy = p.uy * dir, nx = -uy, ny = ux;
    const tip = [p.x + ux * al / 2, p.y + uy * al / 2], bl = [p.x - ux * al / 2 + nx * w / 2, p.y - uy * al / 2 + ny * w / 2], br = [p.x - ux * al / 2 - nx * w / 2, p.y - uy * al / 2 - ny * w / 2], nt = [p.x - ux * al / 4, p.y - uy * al / 4];
    dd += `M${r2(tip[0])},${r2(tip[1])}L${r2(bl[0])},${r2(bl[1])}L${r2(nt[0])},${r2(nt[1])}L${r2(br[0])},${r2(br[1])}Z`; }
  return dd ? <path class="dflow" d={dd} fill={col} stroke={m.color === 'white' ? '#1B2633' : 'none'} stroke-width=".15" pointer-events="none" /> : null;
}
/** the pressure a line's colour shows: low-passed (≈0.25 s, engine/coresim.ts pShow) so a pulsing pressure does not flicker it */
const pShowOf = (nn: number) => { const ps = (SIM as any)?.pShow as Float64Array | undefined; return ps && ps.length > nn ? ps[nn] : SIM!.p[nn]; };
const pColorDark = (p: number, pmax: number) => pColor(p, pmax).replace(/(\d+)%\)$/, (_, l) => `${Math.max(18, +l - 26)}%)`);
function LineTip() {
  simFrame.value; const hv = simHover.value; if (!hv || !SIM || S.prefs.value.sim?.tooltip === false) return null; const nn = SIM.f.pipeNode.get(hv.key); if (nn == null) return null; const H = SIM.hyd[nn];
  const q = SIM.pipeQ.get(hv.key), v = SIM.pipeV.get(hv.key); const al = SIM.alerts.get(hv.key);
  return <div class="dlinetip" style={{ left: hv.x + 14, top: hv.y + 12 }}><b>{st.fmtQ('pressure', SIM.p[nn])}</b>
    <span>{q == null ? t('flow: in a loop') : H ? `${st.fmtQ('flow', Math.abs(q))}` : `${(Math.abs(q) / 1.185 * 60000).toFixed(0)} Nl/min`}{v != null && H ? ` · ${v.toFixed(2)} m/s` : ''}</span>
    <small>{SIM.f.labels[nn].slice(0, 3).join(' · ')}</small>{al && <small class="al">{al}</small>}</div>;
}
// slider beside a part while running: throttle opening, valve setting, pump speed / displacement, load, proportional command
function LivePopup() {
  simFrame.value; const o = liveOpen.value; if (!o || !SIM) return null; const L = SIM.live.get(o.key); const se = SIM.el(o.key); if (!L || !se) return null;
  const lp = st.livePos.value; const col = st.liveCollapsed.value;
  const drag = (e: any) => { if ((e.target as Element).closest('button')) return; const box = (e.currentTarget.closest('.dlivepop') as HTMLElement); const host = box.offsetParent as HTMLElement; const hr = host.getBoundingClientRect(); const r = box.getBoundingClientRect(); const dx = e.clientX - r.left, dy = e.clientY - r.top;
    const el = e.currentTarget as HTMLElement; try { el.setPointerCapture(e.pointerId); } catch { } const mv = (ev: PointerEvent) => { const x = Math.max(0, Math.min(hr.width - 60, ev.clientX - hr.left - dx)), y = Math.max(0, Math.min(hr.height - 30, ev.clientY - hr.top - dy)); st.livePos.value = { x, y }; };
    const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); if (st.livePos.value) st.setLivePos(st.livePos.value); };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); };
  const pos = lp || { x: Math.max(4, o.x), y: Math.max(4, o.y) };
  return <div class={'dlivepop' + (lp ? ' moved' : '')} style={{ left: pos.x, top: pos.y }} onPointerDown={(e: any) => e.stopPropagation()}>
    <div class="h drag" onPointerDown={drag} title={t('Drag to move — it stays there for the next part')}><Icon name="grip-vertical" size={12} /><b>{se.tag}</b><span>{se.el?.g.name}</span>
      {lp && <button class="iconbtn" title={t('Back beside the part')} aria-label={t('Back beside the part')} onClick={() => st.setLivePos(null)}><Icon name="pin-off" size={12} /></button>}
      <button class="iconbtn" title={col ? t('Expand') : t('Collapse')} aria-label={col ? t('Expand') : t('Collapse')} onClick={() => { st.liveCollapsed.value = !col; }}><Icon name={col ? 'chevron-down' : 'chevron-up'} size={12} /></button>
      <button class="iconbtn" aria-label={t('Close')} onClick={() => { liveOpen.value = null; }}><Icon name="x" size={12} /></button></div>
    {!col && Object.entries(L).map(([k, p]: [string, any]) => { const v = p.get() * p.scale; return <label class="row"><span>{t(p.label)}</span>
      <input type="range" min={p.min} max={p.max} step={p.step} value={v} onInput={(e: any) => setLive(o.key, k, +e.target.value / p.scale)} />
      <input class="in num" type="number" min={p.min} max={p.max} step={p.step} value={+v.toFixed(2)} onChange={(e: any) => setLive(o.key, k, +e.target.value / p.scale)} /><small>{p.unit}</small></label>; })}
    {!col && <small class="muted">{t('Applies now, for this run. Keep it from the Simulation tab.')}</small>}</div>;
}
function SimLegend({ pmax }: { pmax: number }) {
  const v = simView.value!; const f = st.fmtQ;
  return <div class="dsimlegend" aria-live="off"><div class="grad" /><div class="lbl"><span>{f('pressure', 0)}</span><span>{f('pressure', pmax / 2)}</span><span>{f('pressure', pmax)}</span></div>
    <div class="st"><b>t = {v.t.toFixed(2)} s</b> · ×{v.speed}{v.running ? '' : ' · ' + t('paused')}{v.rtf < v.speed * 0.95 ? ` · ${t('real-time')} ${Math.round(v.rtf / v.speed * 100)} %` : ''}</div>
    <div class="hint">{t('Click a valve box to switch it · it stays until you click another')}</div></div>;
}

function Readout() {
  const c = st.cursorInfo.value; const tl = st.tool.value;
  const TL: Record<string, string> = { select: 'Select', work: 'Working line', pilot: 'Pilot line', drain: 'Drain line', wire: 'Wire', power: 'Power wire', pe: 'PE wire', junction: 'Junction', text: 'Text', enclosure: 'Enclosure', place: 'Place part', blocker: 'Connector blocker' };
  return <div class="dreadout" aria-live="off"><span>{c ? `X ${c.x.toFixed(1)} · Y ${c.y.toFixed(1)} mm` : 'X — · Y —'}</span><span>{t('snap')}: {c?.snap || (st.opts.value.snap ? 'grid' : 'off')}</span><span class="dtoolname">{t(TL[tl])}{tl === 'place' && st.placing.value ? ` · R ${t('rotate')} · M ${t('mirror')}` : st.LINE_TOOLS.has(tl) ? ` · ${t('click ports to connect')} · Esc` : ''}</span></div>;
}
export function MiniMap({ sh, v, sz, box, onPan, big }: { sh: Sheet; v: any; sz: any; box: number[]; onPan: (px: number, py: number) => void; big?: number }) {
  const W = box[2] - box[0], H = box[3] - box[1]; const mw = big || 128, mh = big ? Math.round(big * H / Math.max(1, W)) : Math.max(40, Math.min(150, Math.round(128 * H / Math.max(1, W)))); const k = Math.min(mw / W, mh / H); const drag = useRef(false);
  if (!big && st.popWins.value.overview) return null;
  if (!big && !st.overviewOn.value) return <button class="dminimap shut" onClick={() => st.setOverview(true)} title={t('Show overview')}><Icon name="chevron-up" size={12} />{t('overview')}</button>;
  const go = (e: PointerEvent) => { const r = (e.currentTarget as Element).getBoundingClientRect(); const wx = box[0] + (e.clientX - r.left) / k, wy = box[1] + (e.clientY - r.top) / k; onPan(sz.w / 2 - wx * v.z, sz.h / 2 - wy * v.z); };
  const vx = -v.px / v.z, vy = -v.py / v.z, vw = sz.w / v.z, vh = sz.h / v.z;
  return <div class="dminimap" title={t('Overview — drag to pan')}><svg width={mw} height={mh} viewBox={`${box[0]} ${box[1]} ${W} ${H}`} preserveAspectRatio="xMinYMin meet" onPointerDown={(e: any) => { drag.current = true; e.currentTarget.setPointerCapture(e.pointerId); go(e); }} onPointerMove={(e: any) => drag.current && go(e)} onPointerUp={() => drag.current = false}>
    <rect x={box[0]} y={box[1]} width={W} height={H} fill="#fff" stroke="#C9D3DE" stroke-width={W / 300} />
    {sh.components.map(c => { const b = xfBB(c, geomOf(c.ref).bb); return <rect x={b[0]} y={b[1]} width={b[2] - b[0]} height={b[3] - b[1]} fill="#5B6878" />; })}
    {sh.pipes.map(p => <path d={ptsD(p.pts)} fill="none" stroke="#5B6878" stroke-width={W / 400} />)}
    <rect x={vx} y={vy} width={vw} height={vh} fill="rgba(10,100,194,.08)" stroke="#0A64C2" stroke-width={W / 200} />
  </svg>{!big && <div class="dmmbar"><button class="link" onClick={() => st.pops.overview?.()} title={t('Open the overview in its own window')}>⧉</button><button class="link" onClick={() => st.setOverview(false)} title={t('Hide overview')}>{t('overview')} ✕</button></div>}</div>;
}

/** 0.8: live wire colour on an electric sheet while it runs: red at mains voltage, orange at control voltage, blue at 0 V */
export const elecWireCol = (v: number) => Math.abs(v) >= 60 ? '#B91C1C' : Math.abs(v) >= 1 ? '#D9480F' : '#1D4ED8';
