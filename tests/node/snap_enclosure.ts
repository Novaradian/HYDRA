// 0.8 Designer: snap to nearest grid (selection or whole sheet, lines follow, auto connect after, one Undo step) and
// resizable enclosures (handles on every edge and corner, minimum size, typed width / height, Undo, membership).
// Model tests through the Designer's own actions, the handles driven on a jsdom render of the Designer.
import { h, render } from 'preact';
import * as S from '@app/store';
import * as st from '@app/designer/state';
import * as Pj from '@app/project';
import * as RL from '@app/designer/ruler';
import { HydDesigner } from '@app/designer/Designer';
import { enclRect } from '@app/designer/Canvas';
import { geomOf, portWorld } from '@app/designer/geom';
import { produce } from 'immer';
import { needsNormalise, normalise, enclMembers, compPorts, ENCL_MIN } from '@app/designer/model';
import { runCmd, COMMANDS } from '@app/commands';
import { primeValves } from './compare';

const fails: string[] = []; let nChecks = 0;
const check = (ok: any, m: string) => { nChecks++; if (!ok) fails.push(m); return !!ok; };
const tick = () => new Promise(r => setTimeout(r, 30));
const P = () => S.project.value!;
const sheetOf = (id: string) => P().circuits[id];
const comp = (sid: string, id: string) => sheetOf(sid).components.find((c: any) => c.id === id);
const portAt = (sid: string, id: string, key: string) => { const c = comp(sid, id); return portWorld(c, geomOf(c.ref).ports.find(p => p.key === key)!); };
const lineBetween = (sid: string, a: string, pa: string, b: string, pb: string) => sheetOf(sid).pipes.find((p: any) => [p.a, p.b].some((e: any) => e?.c === a && e.p === pa) && [p.a, p.b].some((e: any) => e?.c === b && e.p === pb));
const onG = (v: number, g: number) => Math.abs(v / g - Math.round(v / g)) * g < 0.011;
const portsOnGrid = (sid: string, id: string, g: number) => { const c = comp(sid, id); return onG(c.x, g) && onG(c.y, g); }; // the reference point (what placing with Snap puts on the grid)
const square = (pts: number[][]) => pts.every((q, i) => !i || Math.abs(q[0] - pts[i - 1][0]) < 1e-6 || Math.abs(q[1] - pts[i - 1][1]) < 1e-6);
const lastToast = () => S.toasts.value[S.toasts.value.length - 1]?.text || '';
const J = (x: any) => JSON.stringify(x);

export async function run(api: any) {
  primeValves(api);
  const out: any = {}; const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
  S.savePrefs({ ...S.prefs.value, designer: {} }); // defaults: auto connect on
  const p0 = Pj.newProjectData({ name: 'Snap test', template: 'electrohydraulic', unitSystem: 'SI-bar' }); S.project.value = p0;
  const hyd = Object.values(p0.nodes).find((n: any) => n.type === 'sheet' && n.sheetType === 'hydraulic')!.id;
  const h2 = S.addNode('sheet', null, 'hydraulic')!; const h3 = S.addNode('sheet', null, 'hydraulic')!;
  S.project.value = produce(P(), (d: any) => { Object.values(d.circuits).forEach((c: any) => { if (needsNormalise(c)) normalise(c); }); }) as any; S.resetHistory();
  const G = sheetOf(hyd).grid || 5; out.grid = G;

  // ======================= 1. snap off-grid parts: lines follow, one Undo step =======================
  RL.setDPref('autoConnect', false); // parts put down freely, without auto connect
  const v1 = st.addPart(hyd, 'std:v_43_closed', 201.3, 102.7)!; const t1 = st.addPart(hyd, 'std:h_tank', 236.8, 171.1)!;
  const vT = portAt(hyd, v1, 'T'), tT = portAt(hyd, t1, 'T');
  const L1 = st.addPipe(hyd, 'work', { c: v1, p: 'T' }, { c: t1, p: 'T' }, [[vT.x, vT.y], [vT.x, (vT.y + tT.y) / 2], [tT.x, (vT.y + tT.y) / 2], [tT.x, tT.y]]);
  check(L1 && !portsOnGrid(hyd, v1, G) && !portsOnGrid(hyd, t1, G), 'setup: parts should start off the grid');
  const before1 = J(sheetOf(hyd)); RL.setDPref('autoConnect', true);
  const r1 = st.snapToGrid(hyd, [v1, t1]); out.snap1 = { r: r1, toast: lastToast(), v: [comp(hyd, v1).x, comp(hyd, v1).y], t: [comp(hyd, t1).x, comp(hyd, t1).y] };
  check(r1.parts === 2 && portsOnGrid(hyd, v1, G) && portsOnGrid(hyd, t1, G), 'snap: reference points not on the grid ' + J(out.snap1));
  check(Math.abs(comp(hyd, v1).x - 201.3) <= G / 2 + 0.01 && Math.abs(comp(hyd, v1).y - 102.7) <= G / 2 + 0.01, 'snap moved a part further than half a grid step');
  { const ln = sheetOf(hyd).pipes.find((p: any) => p.id === L1); const a = portAt(hyd, v1, 'T'), b = portAt(hyd, t1, 'T'); out.snap1.line = ln?.pts;
    check(ln && Math.hypot(ln.pts[0][0] - a.x, ln.pts[0][1] - a.y) < 0.01 && Math.hypot(ln.pts[ln.pts.length - 1][0] - b.x, ln.pts[ln.pts.length - 1][1] - b.y) < 0.01, 'line did not follow the snapped ports');
    check(ln && square(ln.pts), 'line not square after the snap: ' + J(ln?.pts)); }
  check(/^Snapped 2 parts to the grid/.test(out.snap1.toast), 'toast: ' + out.snap1.toast);
  S.undo(); check(J(sheetOf(hyd)) === before1 && /Undo: Snap to grid/.test(lastToast()), 'one Undo did not restore the parts and the line');
  S.redo(); check(portsOnGrid(hyd, v1, G), 'redo of the snap');
  // nothing to do: a message, no Undo step
  const nU = S.canUndo.value; const before1b = J(sheetOf(hyd)); const r1b = st.snapToGrid(hyd, [v1, t1]);
  check(r1b.parts === 0 && J(sheetOf(hyd)) === before1b && /on the grid already/.test(lastToast()) && nU === S.canUndo.value, 'second snap should change nothing');

  // ======================= 2. selection only vs. the whole sheet (junction and text too) =======================
  RL.setDPref('autoConnect', false);
  const a2 = st.addPart(h2, 'std:h_filter', 101.7, 51.2)!; const b2 = st.addPart(h2, 'std:h_check', 303.4, 52.9)!;
  const j2 = st.addJunctionOnPipe(h2, 0, 0); // no pipe there: no junction
  check(!j2, 'junction on nothing');
  S.mutate('test text', d => { (d.circuits[h2] as any).texts.push({ id: 'tx1', x: 51.3, y: 21.7, s: 'Note', h: 3.5 }); (d.circuits[h2] as any).junctions.push({ id: 'jx1', x: 151.2, y: 151.9 }); });
  const bBefore = [comp(h2, b2).x, comp(h2, b2).y];
  st.snapToGrid(h2, [a2]); check(portsOnGrid(h2, a2, G) && comp(h2, b2).x === bBefore[0] && comp(h2, b2).y === bBefore[1], 'selection snap moved a part outside the selection');
  check(sheetOf(h2).texts[0].x === 51.3 && sheetOf(h2).junctions[0].x === 151.2, 'selection snap moved the text / junction');
  st.setSel(h2, []); runCmd('des.snapGrid'); // no Designer shown: the command has nothing to act on
  st.snapToGrid(h2, []); out.snap2 = { toast: lastToast(), b: [comp(h2, b2).x, comp(h2, b2).y], text: [sheetOf(h2).texts[0].x, sheetOf(h2).texts[0].y], junc: [sheetOf(h2).junctions[0].x, sheetOf(h2).junctions[0].y] };
  check(portsOnGrid(h2, b2, G), 'whole-sheet snap left a part off the grid');
  check(onG(sheetOf(h2).texts[0].x, G) && onG(sheetOf(h2).texts[0].y, G) && onG(sheetOf(h2).junctions[0].x, G) && onG(sheetOf(h2).junctions[0].y, G), 'whole-sheet snap: text / junction not on the grid ' + J(out.snap2));
  check(/Snapped 1 part and 2 other items to the grid/.test(out.snap2.toast), 'toast (whole sheet): ' + out.snap2.toast);
  check(COMMANDS.some(c => c.id === 'des.snapGrid' && c.keys === 'shift+g'), 'command des.snapGrid / Shift+G missing');

  // ======================= 3. snap lines up two ports 1.3 mm off → auto connect (and not when it is off) =======================
  const v3 = st.addPart(h3, 'std:v_43_closed', 200, 100)!; st.snapToGrid(h3, [v3]); const v3T = portAt(h3, v3, 'T');
  RL.setDPref('autoConnect', true);
  const t3 = st.addPart(h3, 'std:h_tank', v3T.x + 1.3, v3T.y + 40)!; // placed 1.3 mm out of line: not joined
  check(!lineBetween(h3, v3, 'T', t3, 'T'), 'tank 1.3 mm out of line was connected');
  const np3 = sheetOf(h3).pipes.length; const r3 = st.snapToGrid(h3, []); out.snap3 = { r: r3, toast: lastToast(), tankX: portAt(h3, t3, 'T').x, valveX: portAt(h3, v3, 'T').x };
  const ln3 = lineBetween(h3, v3, 'T', t3, 'T');
  check(ln3 && ln3.kind === 'work' && sheetOf(h3).pipes.length === np3 + 1, 'snap to grid did not auto-connect the lined-up ports ' + J(out.snap3));
  check(/· 1 line auto-connected/.test(out.snap3.toast), 'toast does not count the auto line: ' + out.snap3.toast);
  S.undo(); check(!lineBetween(h3, v3, 'T', t3, 'T') && Math.abs(portAt(h3, t3, 'T').x - (v3T.x + 1.3)) < 0.01, 'one Undo did not take the snap and its auto line together');
  RL.setDPref('autoConnect', false); st.snapToGrid(h3, []); out.snap3off = lastToast();
  check(!lineBetween(h3, v3, 'T', t3, 'T') && Math.abs(portAt(h3, t3, 'T').x - v3T.x) < 0.01, 'auto connect off: snapped but a line was drawn (or not snapped)');
  check(!/auto-connected/.test(out.snap3off), 'toast with auto connect off: ' + out.snap3off);
  S.undo(); RL.setDPref('autoConnect', true);
  // ports already in line and left unjoined before the snap stay unjoined (only what the snap lines up is joined)
  RL.setDPref('autoConnect', false); const v4 = st.addPart(h3, 'std:v_43_closed', 600, 100)!; st.snapToGrid(h3, [v4]); const v4T = portAt(h3, v4, 'T'); const t4 = st.addPart(h3, 'std:h_tank', v4T.x, v4T.y + 41.2)!;
  RL.setDPref('autoConnect', true); st.snapToGrid(h3, [t4]); check(!lineBetween(h3, v4, 'T', t4, 'T'), 'a pair already lined up before the snap got an auto line');

  // ======================= 4. enclosures: membership, resize (model), min size, undo =======================
  RL.setDPref('autoConnect', false);
  const pa = st.addPart(hyd, 'std:h_filter', 400, 300)!; const pb = st.addPart(hyd, 'std:h_check', 460, 300)!; const pc = st.addPart(hyd, 'std:h_throttle', 560, 300)!;
  st.encloseSel(hyd, [pa, pb]); const en = sheetOf(hyd).enclosures[sheetOf(hyd).enclosures.length - 1]; const eid = en.id;
  const mem = () => enclMembers(sheetOf(hyd), sheetOf(hyd).enclosures.find((e: any) => e.id === eid)).map((c: any) => c.id).sort();
  out.encl0 = { rect: [en.x, en.y, en.w, en.h], members: mem().map(id => comp(hyd, id).tag) };
  check(J(mem()) === J([pa, pb].sort()), 'Enclose: the parts inside are not its members ' + J(out.encl0));
  const posBefore = J([pa, pb, pc].map(id => [comp(hyd, id).x, comp(hyd, id).y]));
  const e0 = sheetOf(hyd).enclosures.find((e: any) => e.id === eid); const base = [e0.x, e0.y, e0.x + e0.w, e0.y + e0.h];
  // grow to the right over the third part: it joins; shrink from the right past the second: it leaves
  st.resizeEnclosure(hyd, eid, { w: e0.w + 120 }); check(mem().includes(pc), 'enclosure grown over a part: not a member');
  st.resizeEnclosure(hyd, eid, { w: 40 }); check(J(mem()) === J([pa]), 'enclosure shrunk: membership did not follow ' + J(mem().map(id => comp(hyd, id).tag)));
  check(J([pa, pb, pc].map(id => [comp(hyd, id).x, comp(hyd, id).y])) === posBefore, 'resizing moved parts');
  st.resizeEnclosure(hyd, eid, { w: 2, h: 1 }); { const e = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); check(e.w === ENCL_MIN && e.h === ENCL_MIN, 'minimum size not kept: ' + J(e)); }
  S.undo(); S.undo(); S.undo(); { const e = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); check(J([e.x, e.y, e.x + e.w, e.y + e.h]) === J(base) && /Undo: Resize enclosure/.test(lastToast()), 'three Undos did not give back the frame'); }
  // the rule the handles use: every edge and corner, minimum size
  const er = (d: string, q: number[]) => enclRect(base, d, q); const [X0, Y0, X1, Y1] = base;
  check(J(er('e', [X1 + 20, 0])) === J([X0, Y0, X1 + 20 - X0, Y1 - Y0]) && J(er('w', [X0 - 20, 0])) === J([X0 - 20, Y0, X1 - X0 + 20, Y1 - Y0]), 'enclRect e / w');
  check(J(er('n', [0, Y0 - 15])) === J([X0, Y0 - 15, X1 - X0, Y1 - Y0 + 15]) && J(er('s', [0, Y1 + 15])) === J([X0, Y0, X1 - X0, Y1 - Y0 + 15]), 'enclRect n / s');
  check(J(er('e', [X0 - 50, 0])) === J([X0, Y0, ENCL_MIN, Y1 - Y0]) && J(er('nw', [X1 + 50, Y1 + 50])) === J([X1 - ENCL_MIN, Y1 - ENCL_MIN, ENCL_MIN, ENCL_MIN]), 'enclRect minimum size');

  // ======================= 5. the handles on the canvas, the typed width / height, the toolbar =======================
  (window as any).Element.prototype.setPointerCapture = function () {}; (window as any).Element.prototype.releasePointerCapture = function () {};
  const rootEl = document.createElement('div'); document.body.appendChild(rootEl); let err = '';
  st.opts.value = { ...st.opts.value, snap: true };
  try { render(h(HydDesigner, { tab: { id: 't1', title: 'x', kind: 'designer', nodeId: hyd } as any }), rootEl); await tick(); await tick(); } catch (e: any) { err = e.stack || e.message; }
  check(!err, 'designer did not render: ' + err.slice(0, 300));
  const svg = rootEl.querySelector('.dcanvas svg') as SVGSVGElement | null;
  check([...rootEl.querySelectorAll('.dtoolbar button')].some(b => /Snap to grid/.test(b.textContent || '')), 'toolbar: Snap to grid button missing');
  st.setSel(hyd, []); await tick(); check(!rootEl.querySelector('[data-ehandle]'), 'handles shown on an unselected enclosure');
  st.setSel(hyd, [eid]); await tick(); check(rootEl.querySelectorAll(`[data-ehandle^="${eid}|"]`).length === 8, 'selected enclosure: 8 handles expected, got ' + rootEl.querySelectorAll('[data-ehandle]').length);
  const vw = st.views.get(hyd) || { z: 2, px: 20, py: 20 }; const at = (wx: number, wy: number) => ({ clientX: wx * vw.z + vw.px, clientY: wy * vw.z + vw.py, bubbles: true, button: 0 });
  const g = G; const sn = (x: number) => Math.round(x / g) * g;
  const drag = async (dir: string, to: number[]) => { const hd = rootEl.querySelector(`[data-ehandle="${eid}|${dir}"]`) as Element | null; if (!hd) return false; const r = sheetOf(hyd).enclosures.find((x: any) => x.id === eid);
    const hx = r.x + r.w * (dir.includes('w') ? 0 : dir.includes('e') ? 1 : .5), hy = r.y + r.h * (dir.includes('n') ? 0 : dir.includes('s') ? 1 : .5);
    hd.dispatchEvent(new window.MouseEvent(pev('down'), at(hx, hy))); svg!.dispatchEvent(new window.MouseEvent(pev('move'), at(to[0], to[1]))); await tick();
    svg!.dispatchEvent(new window.MouseEvent(pev('up'), at(to[0], to[1]))); await tick(); return true; };
  out.handles = {};
  // jsdom has no onpointer… properties, so Preact listens under the handler's own name (PointerDown …): send those
  const pev = (k: 'down' | 'move' | 'up') => ('onpointerdown' in svg! ? 'pointer' + k : 'Pointer' + k[0].toUpperCase() + k.slice(1));
  for (const dir of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
    const r = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); const b0 = [r.x, r.y, r.x + r.w, r.y + r.h];
    const to = [ (dir.includes('w') ? b0[0] - 13.2 : dir.includes('e') ? b0[2] + 17.6 : b0[0] + 3), (dir.includes('n') ? b0[1] - 11.4 : dir.includes('s') ? b0[3] + 8.7 : b0[1] + 3) ];
    const exp = enclRect(b0, dir, [sn(to[0]), sn(to[1])]); const ok = await drag(dir, to); const r2_ = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); const got = [r2_.x, r2_.y, r2_.w, r2_.h];
    out.handles[dir] = { exp, got }; check(ok && J(got) === J(exp), `handle ${dir}: ${J(exp)} expected, got ${J(got)}`);
    check(/Undo/.test('Undo') && S.canUndo.value, 'no Undo step after the handle drag');
    if (J(got) !== J([r.x, r.y, r.w, r.h]) || J(got) === J(exp)) S.undo(); const r3_ = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); if (!check(r3_ && J([r3_.x, r3_.y, r3_.x + r3_.w, r3_.y + r3_.h]) === J(b0), `Undo of handle ${dir}`)) break;
    st.setSel(hyd, [eid]); await tick();
  }
  // a handle dragged past the opposite edge stops at the minimum size
  await drag('e', [base[0] - 40, base[1] + 5]); { const r = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); out.handleMin = [r.x, r.w]; check(r.w === ENCL_MIN && r.x === base[0], 'handle: minimum width not kept ' + J(out.handleMin)); }
  S.undo(); st.setSel(hyd, [eid]); await tick();
  // typed width / height in the properties
  const setNum = async (label: string, v: string) => { const inp = [...rootEl.querySelectorAll('.dright input')].find(i => i.getAttribute('aria-label') === label) as HTMLInputElement | undefined; if (!inp) return false;
    inp.value = v; inp.dispatchEvent(new window.Event('input', { bubbles: true })); await tick(); inp.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await tick(); return true; };
  check(/Inside/.test(rootEl.querySelector('.dright')?.textContent || '') && (rootEl.querySelector('.dright')?.textContent || '').includes(comp(hyd, pa).tag), 'properties: parts inside not listed');
  const okW = await setNum('Width (mm)', '210'), okH = await setNum('Height (mm)', '80'); { const r = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); out.typed = [r.w, r.h];
    check(okW && okH && r.w === 210 && r.h === 80 && r.x === base[0] && r.y === base[1], 'typed width / height not applied: ' + J(out.typed)); }
  check(mem().includes(pc), 'typed width over the third part: membership did not follow');
  S.undo(); { const r = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); check(r.w === 210 && r.h === base[3] - base[1], 'Undo of the typed height (one step each)'); }
  await setNum('Width (mm)', '3'); { const r = sheetOf(hyd).enclosures.find((x: any) => x.id === eid); check(r.w === 210, 'a width under the minimum was accepted'); }
  // Shift+G through the command, with the Designer shown: nothing selected → the whole sheet
  RL.setDPref('autoConnect', true); st.setSel(hyd, []); const q1 = st.addPart(hyd, 'std:h_filter', 700.9, 300.4)!; st.setSel(hyd, []); runCmd('des.snapGrid'); await tick();
  check(portsOnGrid(hyd, q1, G), 'Snap to grid command (nothing selected) did not snap the sheet');
  render(null, rootEl);
  console.error = oe;
  out.consoleErrors = errs.slice(0, 10); check(!errs.some(e => /Error|TypeError/.test(e)), 'console errors: ' + errs.slice(0, 3).join(' | '));
  out.failures = fails; out.failed = fails.length > 0; out.summary = { checks: nChecks, failures: fails.length, failed: fails.slice(0, 12) };
  return out;
}
