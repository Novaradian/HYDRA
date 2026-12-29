// 0.8 Designer: grid ruler + reference lines, unique part IDs + link references / cross-references, auto connect +
// connector blockers. Model tests through the Designer's own actions (each one Undo step) and a jsdom render of the
// Designer (properties panel, dock tabs, ruler strips, blockers).
import { h, render } from 'preact';
import * as S from '@app/store';
import * as st from '@app/designer/state';
import * as Pj from '@app/project';
import * as RL from '@app/designer/ruler';
import * as LR from '@app/designer/linkref';
import * as AC from '@app/designer/autoconnect';
import { RulerBar } from '@app/designer/RulerBar';
import { HydDesigner } from '@app/designer/Designer';
import { ModalHost } from '@app/ui/dialogs';
import { sheetSvg } from '@app/designer/render';
import { geomOf, portWorld } from '@app/designer/geom';
import { clone } from '@app/util';
import { produce } from 'immer';
import { needsNormalise, normalise } from '@app/designer/model';
import { primeValves } from './compare';

const fails: string[] = []; const notes: string[] = []; let nChecks = 0;
const check = (ok: any, m: string) => { nChecks++; if (!ok) fails.push(m); return !!ok; };
const tick = () => new Promise(r => setTimeout(r, 30));
const P = () => S.project.value!;
const sheetOf = (id: string) => P().circuits[id];
const comp = (sid: string, id: string) => sheetOf(sid).components.find((c: any) => c.id === id);
const portAt = (sid: string, id: string, key: string) => { const c = comp(sid, id); return portWorld(c, geomOf(c.ref).ports.find(p => p.key === key)!); };
const lineBetween = (sid: string, a: string, pa: string, b: string, pb: string) => sheetOf(sid).pipes.find((p: any) => [p.a, p.b].some((e: any) => e?.c === a && e.p === pa) && [p.a, p.b].some((e: any) => e?.c === b && e.p === pb));

export async function run(api: any) {
  primeValves(api);
  const out: any = {}; const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
  S.savePrefs({ ...S.prefs.value, designer: {} }); // defaults: auto connect on, ruler on, lines on
  const p0 = Pj.newProjectData({ name: 'Test machine', template: 'electrohydraulic', unitSystem: 'SI-bar' }); S.project.value = p0; S.resetHistory();
  const hyd = Object.values(p0.nodes).find((n: any) => n.type === 'sheet' && n.sheetType === 'hydraulic')!.id;
  const el = Object.values(p0.nodes).find((n: any) => n.type === 'sheet' && n.sheetType === 'electric')!.id;
  const pn = S.addNode('sheet', null, 'pneumatic')!;
  // the Designer lays out a sheet once when it opens it (outside Undo); do the same for the sheets drawn here
  S.project.value = produce(P(), (d: any) => { Object.values(d.circuits).forEach((c: any) => { if (needsNormalise(c)) normalise(c); }); }) as any; S.resetHistory();

  // ======================= 1. unique part IDs =======================
  const v1 = st.addPart(hyd, 'std:v_43_dsol_bt', 200, 100)!;
  const pump = st.addPart(hyd, 'std:h_pump_fixed', 400, 160)!;
  const relief = st.addPart(hyd, 'std:h_relief', 300, 160)!;
  const coil = st.addPart(el, 'std:e_sol', 100, 100)!;
  const lamp = st.addPart(el, 'std:e_lamp', 300, 100)!;
  const thr = st.addPart(pn, 'std:h_throttle', 100, 100)!; // ISO symbol for oil and air: on a pneumatic sheet it is a pneumatic part
  out.ids = { v1: comp(hyd, v1).pid, pump: comp(hyd, pump).pid, relief: comp(hyd, relief).pid, coil: comp(el, coil).pid, lamp: comp(el, lamp).pid, thr: comp(pn, thr).pid };
  check(out.ids.v1 === 'H-0001' && out.ids.pump === 'H-0002' && out.ids.relief === 'H-0003', 'hydraulic series: ' + JSON.stringify(out.ids));
  check(out.ids.coil === 'E-0001' && out.ids.lamp === 'E-0002', 'electric series: ' + JSON.stringify(out.ids));
  check(out.ids.thr === 'P-0001', 'pneumatic series: ' + out.ids.thr);
  // no reuse: delete the highest, the next part gets a new number
  st.deleteIds(hyd, [relief]); const relief2 = st.addPart(hyd, 'std:h_relief', 300, 160)!; out.reuse = comp(hyd, relief2).pid;
  check(out.reuse === 'H-0004', 'deleted ID reused or skipped wrongly: ' + out.reuse);
  // undo of a placement takes its part (and its ID) away in the same step
  const nBefore = sheetOf(hyd).components.length; const tmp = st.addPart(hyd, 'std:h_filter', 600, 300)!; const tmpPid = comp(hyd, tmp).pid; S.undo();
  check(sheetOf(hyd).components.length === nBefore && !LR.index(P()).has(tmpPid), 'undo did not remove the placed part / its ID');
  // copy / paste: new ID, no links
  st.copyIds(hyd, [pump]); st.paste(hyd); const pasted = st.sel.value.ids.find(id => comp(hyd, id)); out.pasted = pasted && comp(hyd, pasted).pid;
  check(pasted && out.pasted && out.pasted !== out.ids.pump && /^H-\d{4}$/.test(out.pasted), 'paste kept the same ID: ' + out.pasted);
  // duplicate a sheet: the copies get new IDs, the originals keep theirs
  const dup = S.duplicateNodes([pn])![0]; const dupThr = sheetOf(dup).components[0];
  check(dupThr.pid && dupThr.pid !== out.ids.thr && /^P-/.test(dupThr.pid) && comp(pn, thr).pid === out.ids.thr, `duplicate sheet IDs: ${dupThr.pid} / ${comp(pn, thr).pid}`);
  S.deleteNodes([dup]);
  // every ID unique
  const all = Object.values(P().circuits).flatMap((c: any) => c.components.map((x: any) => x.pid).filter(Boolean)); check(new Set(all).size === all.length, 'duplicate IDs in the project');
  // migration: an older project without IDs gets them in sheet / part order, the same on every load
  const old = clone(P()); Object.values(old.circuits).forEach((c: any) => c.components.forEach((x: any) => { delete x.pid; delete x.xref; })); delete (old.registry as any).partSeq;
  const fx = LR.fixIds(old); check(!!fx, 'fixIds found nothing to do on a project without IDs');
  const m1 = clone(old); fx!(m1); const m2 = clone(old); LR.fixIds(m2)!(m2);
  const order = (q: any) => Object.values(q.circuits).flatMap((c: any) => c.components.map((x: any) => x.pid));
  out.migrated = order(m1); check(JSON.stringify(order(m1)) === JSON.stringify(order(m2)) && order(m1).every(Boolean), 'migration not stable: ' + out.migrated.join(','));
  check(m1.circuits[hyd].components[0].pid === 'H-0001', 'migration does not start at H-0001 in sheet order');
  // project open path (setProject) gives IDs too
  let opened = false; try { await Pj.setProject(clone(old) as any, { dirty: false }); opened = order(P()).every(Boolean); } catch (e: any) { notes.push('setProject: ' + (e?.message || e)); }
  check(opened, 'opening an older project did not give IDs');
  // back to the working project
  await Pj.setProject(m1 as any, { replace: true }).catch(() => { S.project.value = m1 as any; }); S.resetHistory();
  check(comp(hyd, v1)?.pid === 'H-0001', 'working project not restored');

  // ======================= 2. link references + cross-references =======================
  st.setComp(hyd, v1, 'Solenoid a', x => { x.values = { ...(x.values || {}), ya: '1Y1', yb: '1Y2' }; });
  st.setComp(el, coil, 'Tag', x => { x.tag = '1Y1'; });
  // via tag: the valve sees its coil, the coil sees its valve
  const rv = LR.rowsOf(P(), hyd, comp(hyd, v1)); out.viaTag = rv.map(r => `${r.kind}:${r.pid}:${r.why || ''}`);
  check(rv.some(r => r.kind === 'tag' && r.comp === coil), 'valve does not cross-reference its coil by tag: ' + out.viaTag.join(' | '));
  check(LR.rowsOf(P(), el, comp(el, coil)).some(r => r.kind === 'tag' && r.comp === v1), 'coil does not cross-reference its valve');
  // a manual link, two-way, one Undo step
  const hist0 = S.canUndo.value; LR.addLink(hyd, v1, comp(el, lamp).pid!);
  check((comp(hyd, v1).xref || []).includes(comp(el, lamp).pid) && (comp(el, lamp).xref || []).includes(comp(hyd, v1).pid), 'link not stored on both parts');
  const rl = LR.rowsOf(P(), el, comp(el, lamp)); check(rl.some(r => r.kind === 'link' && r.comp === v1 && !r.oneWay), 'link not shown on the partner');
  S.undo(); check(!comp(hyd, v1).xref && !comp(el, lamp).xref, 'undo did not remove the link from both parts'); S.redo();
  check(!LR.addLink(hyd, v1, comp(hyd, v1).pid!), 'a part linked to itself');
  check(LR.resolve(P(), 'e-0002')?.comp.id === lamp && LR.resolve(P(), '1Y1')?.comp.id === coil, 'Add box: ID / tag not resolved');
  check(LR.candidates(P(), hyd, comp(hyd, v1), '')[0] && LR.sheetLabel(P(), LR.candidates(P(), hyd, comp(hyd, v1), '')[0].sheet) === P().nodes[el].name, 'candidates: electric parts not first for a valve');
  // go to: opens the partner's sheet, selects it, asks the canvas to centre it
  LR.goTo(el, lamp, st.setSel); const at = S.tabs.value.find(x => x.id === S.activeTab.value);
  check(at?.nodeId === el && st.sel.value.sheet === el && st.sel.value.ids[0] === lamp && LR.focusReq.value?.ids[0] === lamp, 'go to did not open / select the partner');
  // cross-reference text: partner sheet number and zone
  const xt = LR.xrefTexts(P(), sheetOf(hyd)).find(x => x.comp === v1); out.xrefText = xt?.text;
  const elNo = LR.sheetNo(P(), el); check(xt && xt.text.includes(`/${elNo}.`) && /\/\d+\.\d+[A-Z]/.test(xt.text), 'cross-reference text: ' + xt?.text);
  // the check: a solenoid valve with no electric part, a link whose partner was deleted, a tag mismatch
  const v2 = st.addPart(hyd, 'std:v_42_switch', 500, 300)!; st.setComp(hyd, v2, 'Solenoid a', x => { x.values = { ...(x.values || {}), ya: '1Y7' }; });
  let ck = LR.check(P()); out.check1 = ck.map(i => i.level + ': ' + i.text);
  check(ck.some(i => i.level === 'warn' && i.text.startsWith(comp(hyd, v2).tag) && /no linked electric part/.test(i.text)), 'check: unlinked solenoid valve not reported');
  check(!ck.some(i => /no linked electric part/.test(i.text) && i.text.startsWith(comp(hyd, v1).tag + ' ')), 'check: linked valve reported as unlinked');
  check(ck.some(i => i.level === 'info' && /Tag mismatch/.test(i.text)), 'check: valve 1Y1/1Y2 linked to lamp with another tag not reported');
  st.deleteIds(el, [lamp]); ck = LR.check(P()); out.check2 = ck.map(i => i.level + ': ' + i.text);
  check(ck.some(i => i.level === 'err' && /was deleted/.test(i.text)), 'check: link to a deleted part not reported');
  const goneRow = LR.rowsOf(P(), hyd, comp(hyd, v1)).find(r => r.missing); check(goneRow, 'deleted partner not shown as a missing row');
  LR.removeLink(hyd, v1, goneRow!.pid); check(!comp(hyd, v1).xref, 'delete link did not clear it');

  // ======================= 3. grid ruler + reference lines =======================
  const shH = sheetOf(hyd); const z = RL.zonesOf(P(), shH); out.zones = [z.cols, z.rows];
  check(z.paper && z.cols === 8 && z.rows === 6, 'A3 zones not ISO 5457 8 × 6: ' + out.zones);
  check(RL.zoneAt(P(), shH, z.x0 + 1, z.y0 + 1) === '1A' && RL.zoneAt(P(), shH, z.x1 - 1, z.y1 - 1) === '8F', 'zone at corners');
  check(RL.segments(z, 'x', -1e6, 1e6).length === 8 && RL.segments(z, 'y', -1e6, 1e6)[5][2] === 'F', 'ruler segments');
  const L1 = RL.addLine(hyd, 'v', 150, 'Power unit'); const L2 = RL.addLine(el, 'h', 120);
  const root = P().rootId; out.storedOn = { root: (P().nodes[root] as any).ruler?.lines.length, sheet: !!sheetOf(hyd).ruler };
  check(out.storedOn.root === 2 && !out.storedOn.sheet, 'lines not stored with the machine: ' + JSON.stringify(out.storedOn));
  check(RL.rulerOf(P(), el).lines.length === 2 && RL.rulerOf(P(), pn).lines.some(l => l.id === L1), 'lines not shared by every sheet of the machine');
  check(RL.sheetsSharing(P(), hyd).length === 3, 'sheets sharing: ' + RL.sheetsSharing(P(), hyd).length);
  // another machine keeps its own set; a sheet with no machine keeps its own on the sheet
  const other = Pj.newProjectData({ name: 'Other', template: 'hydraulic', unitSystem: 'SI-bar' }); const os = Object.keys(other.circuits)[0];
  check(RL.rulerOf(other, os).lines.length === 0 && RL.ownerOf(other, os).id === other.rootId, 'another machine sees this machine’s lines');
  const loose: any = { nodes: { s1: { id: 's1', type: 'sheet', parent: null, children: [] } }, circuits: { s1: { id: 's1', ruler: { lines: [{ id: 'x', dir: 'v', pos: 1 }] } } } };
  check(RL.ownerOf(loose, 's1').kind === 'sheet' && RL.rulerOf(loose, 's1').lines.length === 1, 'sheet without a machine does not keep its own lines');
  // edits: tag, opacity, type, colour, position, visibility — one Undo step each
  RL.setLine(hyd, L1, { opacity: 0.3 }, 'Reference line opacity'); RL.setLine(hyd, L1, { style: 'dashdot' }); RL.setLine(hyd, L2, { tag: 'Valve stand zone' }); RL.moveLine(hyd, L1, 155);
  let l1 = RL.rulerOf(P(), hyd).lines.find(l => l.id === L1)!; check(l1.opacity === 0.3 && l1.style === 'dashdot' && l1.pos === 155, 'line edits: ' + JSON.stringify(l1));
  S.undo(); l1 = RL.rulerOf(P(), hyd).lines.find(l => l.id === L1)!; check(l1.pos === 150 && l1.style === 'dashdot', 'undo of a line move'); S.redo();
  check(RL.rulerOf(P(), el).lines.find(l => l.id === L2)!.tag === 'Valve stand zone', 'tag edit');
  // custom zones for the machine (frame + ruler follow)
  RL.setZones(hyd, { cols: 10, rows: 4 }); check(RL.zonesOf(P(), sheetOf(el)).cols === 10 && RL.frameZones(P(), sheetOf(hyd))?.join('x') === '10x4', 'custom zones not shared');
  RL.setZones(hyd, { cols: 0, rows: 0 }); check(!RL.frameZones(P(), sheetOf(hyd)), 'back to ISO zones');
  // print / export: lines shown, hidden when Preferences › Designer says so; hidden during simulation when set
  const ctx = { sheetNo: 1, sheets: 3, project: 'Test', units: 'SI-bar', fmt: st.fmtQ };
  const svg1 = sheetSvg(sheetOf(hyd), ctx); check(svg1.includes(`data-refline="${L1}"`) && svg1.includes('Power unit'), 'reference line missing from the export');
  RL.setDPref('refHidePrint', true); const svg2 = sheetSvg(sheetOf(hyd), ctx); check(!svg2.includes('data-refline'), 'reference line printed although hidden for printing');
  RL.setDPref('refHidePrint', false); RL.setLine(hyd, L1, { on: false }); check(!sheetSvg(sheetOf(hyd), ctx).includes(`data-refline="${L1}"`), 'a hidden line is exported'); RL.setLine(hyd, L1, { on: true });
  check(RL.linesShown('canvas', true) && RL.linesShown('canvas', false), 'lines should show during simulation by default');
  RL.setDPref('refHideSim', true); check(!RL.linesShown('canvas', true) && RL.linesShown('canvas', false), 'hide during simulation not applied'); RL.setDPref('refHideSim', false);
  RL.setDPref('refLines', false); check(!RL.linesShown('canvas') && !sheetSvg(sheetOf(hyd), ctx).includes('data-refline'), 'reference lines off: still drawn'); RL.setDPref('refLines', true);

  // ======================= 4. auto connect + connector blockers =======================
  // valve above a tank: valve T (down) and tank T (up) on one vertical → one working line, same Undo step as the placement
  const v3 = st.addPart(hyd, 'std:v_43_closed', 600, 100)!; const vT = portAt(hyd, v3, 'T');
  const np0 = sheetOf(hyd).pipes.length; const tank = st.addPart(hyd, 'std:h_tank', vT.x, vT.y + 40)!;
  const ln = lineBetween(hyd, v3, 'T', tank, 'T'); out.auto1 = ln ? { kind: ln.kind, pts: ln.pts } : null;
  check(ln && ln.kind === 'work' && sheetOf(hyd).pipes.length === np0 + 1, 'valve T ↔ tank T not auto-connected');
  check(ln && ln.pts.length === 2 && ln.pts[0][0] === ln.pts[1][0], 'auto line is not one straight segment');
  S.undo(); check(!comp(hyd, tank) && sheetOf(hyd).pipes.length === np0, 'undo did not take the tank and its auto line together'); S.redo();
  // cylinder (turned so its ports face down) placed above a tank in line: connected
  const cyl = st.addPart(hyd, 'std:h_cyl_double', 900, 100, 180)!; const cA = portAt(hyd, cyl, 'A'); check(cA.dir === 90, 'cylinder port does not face down: ' + cA.dir);
  const tank2 = st.addPart(hyd, 'std:h_tank', cA.x, cA.y + 30)!; check(lineBetween(hyd, cyl, 'A', tank2, 'T'), 'cylinder ↔ tank in line not auto-connected');
  // ports that already have a line are skipped
  const tank3 = st.addPart(hyd, 'std:h_tank', cA.x, cA.y + 80)!; check(!sheetOf(hyd).pipes.some((p: any) => [p.a, p.b].some((e: any) => e?.c === tank3)), 'a connected port got a second auto line');
  // same medium only: a pneumatic source under a hydraulic valve port stays unconnected
  const v4 = st.addPart(hyd, 'std:v_43_closed', 1100, 100)!; const v4T = portAt(hyd, v4, 'T'); const src = st.addPart(hyd, 'std:p_source', v4T.x, v4T.y + 40)!;
  check(!sheetOf(hyd).pipes.some((p: any) => [p.a, p.b].some((e: any) => e?.c === src)), 'hydraulic and pneumatic ports auto-connected');
  // a part in the way: no line through its body
  const v5 = st.addPart(hyd, 'std:v_43_closed', 1300, 100)!; const v5T = portAt(hyd, v5, 'T'); st.addPart(hyd, 'std:h_tank', v5T.x, v5T.y + 25, 90); const tank5 = st.addPart(hyd, 'std:h_tank', v5T.x, v5T.y + 70)!;
  check(!lineBetween(hyd, v5, 'T', tank5, 'T'), 'auto line drawn through another part');
  // blocker on the port: no line
  const v6 = st.addPart(hyd, 'std:v_43_closed', 1500, 100)!; const v6T = portAt(hyd, v6, 'T'); const b1 = st.addBlocker(hyd, v6T.x, v6T.y, 'keep T open');
  const tank6 = st.addPart(hyd, 'std:h_tank', v6T.x, v6T.y + 40)!; check(!lineBetween(hyd, v6, 'T', tank6, 'T'), 'blocker on the port did not stop auto connect');
  check(st.kindOf(sheetOf(hyd), b1) === 'blk' && st.opts.value.blockers, 'blocker not stored / not shown after adding');
  // switched off, the blocker lets a move connect; moving the blocker onto the path blocks again
  st.setBlocker(hyd, b1, 'Blocker off', x => { x.off = true; }); st.moveIds(hyd, [tank6], 0, 5); st.moveIds(hyd, [tank6], 0, -5);
  check(lineBetween(hyd, v6, 'T', tank6, 'T'), 'move into line with a switched-off blocker did not auto-connect');
  const v7 = st.addPart(hyd, 'std:v_43_closed', 1700, 100)!; const v7T = portAt(hyd, v7, 'T'); const b2 = st.addBlocker(hyd, v7T.x, v7T.y + 20);
  const tank7 = st.addPart(hyd, 'std:h_tank', v7T.x, v7T.y + 40)!; check(!lineBetween(hyd, v7, 'T', tank7, 'T'), 'blocker on the path did not stop auto connect');
  st.moveIds(hyd, [b2], 40, 0); check(comp(hyd, tank7) && sheetOf(hyd).blockers!.find((b: any) => b.id === b2).x === v7T.x + 40, 'blocker did not move');
  st.deleteIds(hyd, [b2]); check(!sheetOf(hyd).blockers!.some((b: any) => b.id === b2), 'blocker not deleted');
  // auto connect on a move, undone in one step
  const v8 = st.addPart(hyd, 'std:v_43_closed', 1900, 100)!; const v8T = portAt(hyd, v8, 'T'); const tank8 = st.addPart(hyd, 'std:h_tank', v8T.x + 20, v8T.y + 40)!;
  check(!lineBetween(hyd, v8, 'T', tank8, 'T'), 'unaligned tank connected'); st.moveIds(hyd, [tank8], -20, 0);
  check(lineBetween(hyd, v8, 'T', tank8, 'T'), 'moving the tank into line did not auto-connect'); S.undo();
  check(!lineBetween(hyd, v8, 'T', tank8, 'T') && comp(hyd, tank8).x === v8T.x + 20, 'undo of the move left the auto line or the position');
  // electric: a contact above a coil in line → wire
  const k1 = st.addPart(el, 'std:e_no', 400, 100)!; const k14 = portAt(el, k1, '14'); const k2 = st.addPart(el, 'std:e_coil', k14.x, k14.y + 30)!;
  const w = lineBetween(el, k1, '14', k2, 'A1'); check(w && w.kind === 'wire', 'contact ↔ coil wire not auto-connected');
  // toggle off: nothing is joined
  RL.setDPref('autoConnect', false); const v9 = st.addPart(hyd, 'std:v_43_closed', 2100, 100)!; const v9T = portAt(hyd, v9, 'T'); const tank9 = st.addPart(hyd, 'std:h_tank', v9T.x, v9T.y + 40)!;
  check(!lineBetween(hyd, v9, 'T', tank9, 'T'), 'auto connect off but a line was drawn'); RL.setDPref('autoConnect', true);
  check(AC.plan(sheetOf(hyd), [tank9]).length === 1, 'plan() should find the pair once auto connect is on');

  // ======================= 5. save / load round trip =======================
  RL.setLine(hyd, L1, { opacity: 0.45, style: 'dotted', color: '#15803D' }); LR.addLink(hyd, v2, comp(el, coil).pid!);
  const snap = P(); let back: any = null;
  try { back = (await Pj.fromZip(await Pj.toZip(snap))).p; out.roundTrip = 'zip'; } catch (e: any) { notes.push('zip round trip: ' + (e?.message || e)); back = Pj.fromJson(Pj.toJson(snap)).p; out.roundTrip = 'json'; }
  const bl = RL.rulerOf(back, hyd).lines.find((l: any) => l.id === L1);
  check(bl && bl.opacity === 0.45 && bl.style === 'dotted' && bl.color === '#15803D' && bl.tag === 'Power unit' && RL.rulerOf(back, el).lines.length === 2, 'reference lines lost on save / load: ' + JSON.stringify(bl));
  check(back.circuits[hyd].components.find((c: any) => c.id === v2).xref?.includes(comp(el, coil).pid), 'link references lost on save / load');
  check(JSON.stringify(order(back)) === JSON.stringify(order(snap)), 'unique IDs changed on save / load');
  check((back.circuits[hyd].blockers || []).some((b: any) => b.id === b1 && b.name === 'keep T open'), 'connector blockers lost on save / load');
  check(back.registry.partSeq?.H >= 4, 'ID registry lost on save / load');
  const bj = Pj.fromJson(Pj.toJson(snap)).p; check(RL.rulerOf(bj, pn).lines.length === 2 && order(bj).every(Boolean), 'JSON export lost lines / IDs');

  // ======================= 6. Designer UI (jsdom) =======================
  const rootEl = document.createElement('div'); document.body.appendChild(rootEl);
  st.setSel(hyd, [v1]); st.rightTab.value = 'props'; st.dock.value = { open: true, tab: 'ruler' };
  let err = ''; try { render(h(HydDesigner, { tab: { id: 't1', title: 'x', kind: 'designer', nodeId: hyd } as any }), rootEl); await tick(); await tick(); } catch (e: any) { err = e.stack || e.message; }
  check(!err, 'Designer did not render: ' + err.slice(0, 300));
  const txt = rootEl.textContent || '';
  const uid = [...rootEl.querySelectorAll('input')].find(i => (i as HTMLInputElement).value === 'H-0001'); check(uid && (uid as HTMLInputElement).readOnly, 'Unique ID not shown read-only in Identity');
  check(/LINK REFERENCE/.test(txt) && /via tag/.test(txt), 'Link reference section / tag row missing in the part properties');
  check(rootEl.querySelector('.dlinkadd input') && [...rootEl.querySelectorAll('.dlinkrow button')].some(b => /Go to/.test(b.textContent || '')), 'Link reference add box / Go to button missing');
  check(/Reference lines · 2/.test(txt) && /Power unit|Valve stand zone/.test(rootEl.querySelector('.drefl-t')?.innerHTML || ''), 'Reference lines dock tab missing its lines');
  check(rootEl.querySelector('.dcanvas .drefl [data-refline]'), 'reference lines not drawn on the canvas');
  check(rootEl.querySelector('.dcanvas .dxref text[data-xgo]'), 'cross-reference text not drawn on the canvas');
  check(rootEl.querySelector('.dcanvas .dblk'), 'connector blockers not drawn while shown');
  check([...rootEl.querySelectorAll('.dtoolbar button')].some(b => /Auto connect/.test(b.textContent || '') && b.getAttribute('aria-pressed') === 'true'), 'Auto connect toolbar toggle missing');
  st.toggleBlockers(false); await tick(); check(!rootEl.querySelector('.dcanvas .dblk'), 'connector blockers drawn while hidden');
  st.dock.value = { open: true, tab: 'xref' }; await tick(); check(/no linked electric part|Cross-references in order/.test(rootEl.textContent || ''), 'Cross-references tab empty');
  // a blocker selected: its properties
  st.toggleBlockers(true); st.setSel(hyd, [b1]); await tick(); check(/Connector blocker/.test(rootEl.querySelector('.dright')?.textContent || '') && /keep T open/.test(rootEl.querySelector('.dright')?.innerHTML || ''), 'blocker properties not shown');
  render(null, rootEl);
  // Preferences › Designer: the auto connect toggle and the reference-line options
  S.modal.value = { name: 'prefs', props: { tab: 'designer' } }; render(h(ModalHost, {}), rootEl); await tick();
  const pt = rootEl.textContent || ''; check(/Auto connect/.test(pt) && /Hide reference lines during simulation/.test(pt) && /Hide reference lines when printing/.test(pt) && /Cross-reference text/.test(pt), 'Preferences › Designer tab incomplete');
  S.modal.value = null; render(null, rootEl);
  // the ruler strips (screen space): zone labels and a pin per line
  const box = document.createElement('div'); document.body.appendChild(box);
  render(h('svg', {}, h(RulerBar, { z: RL.zonesOf(P(), sheetOf(hyd)), v: { z: 2, px: 20, py: 20 }, sz: { w: 1000, h: 700 }, lines: RL.rulerOf(P(), hyd).lines, sel: L1 })), box);
  const labs = [...box.querySelectorAll('.rlab')].map(x => x.textContent); out.rulerLabels = labs.slice(0, 16);
  check(box.querySelectorAll('[data-ruler]').length === 4 && labs.includes('1') && labs.includes('8') && labs.includes('A') && labs.includes('F'), 'ruler strips / zone labels: ' + labs.join(','));
  check(box.querySelectorAll('[data-rpin]').length === 4 && box.querySelector(`[data-rpin="${L1}"].on`), 'ruler pins (2 lines × 2 strips) missing');
  render(null, box);
  console.error = oe;
  out.consoleErrors = errs.slice(0, 10); check(!errs.some(e => /Error|TypeError/.test(e)), 'console errors: ' + errs.slice(0, 3).join(' | '));
  out.notes = notes; out.failures = fails; out.failed = fails.length > 0; out.summary = { checks: nChecks, failures: fails.length, failed: fails.slice(0, 12) };
  return out;
}
