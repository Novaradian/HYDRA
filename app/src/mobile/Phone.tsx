// Phone UI v3 (Dec 23 2026, confirmed by Jigs). Phone shell (Android / iOS app, and narrow touch screens) around the same designer, simulation, PLC and AI as the
// desktop build. Thin title bar, the circuit full screen with floating controls, bottom navigation
// Circuit · Code · + · Run · More (Jigs's pick, Dec 13 2026), bottom sheets for parts, properties and options.
import { h, Fragment } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { signal, computed } from '@preact/signals';
import * as I from 'lucide-preact';
import * as S from '../store';
import { t } from '../i18n';
import * as st from '../designer/state';
import * as Sim from '../designer/sim';
import * as E from '../designer/elec';
import * as A from '../designer/asm';
import * as MS from '../designer/motorstart';
import { isWireKind } from '../designer/mixed';
import { ruleCheck, type Sheet, type Issue } from '../designer/model';
import { geomOf, isConn, isAsm } from '../designer/geom';
import { PartsTab, Props, SimDock, SheetProps, MachineTagsTable } from '../designer/Designer';
import { DesignerTab } from '../ui/shell';
import { runCmd } from '../commands';
import { SAMPLES } from '../symbols';
import { openSampleCopy } from '../actions';
import { machineList, openMachine } from '../machines/index';
import * as Pj from '../project';
import * as L from '../plc/state';
import { PanelView, panelOf } from '../plc/panel/Panel';
import { MachineStrip } from '../plc/MachineStrip';
import { PhoneProgEditor, progIssues, addProgram } from '../plc/LogicCoder';
import { ModalHost } from '../ui/dialogs';
import { ContextMenuHost, Toasts } from '../ui/common';
import { ToolOverlay } from '../ui/shell';
import { AiHost } from '../ai/Panel';
import { aiOn } from '../ai/settings';
import { download } from '../util';

type View = 'circuit' | 'code' | 'run' | 'more';
type RunTab = 'panel' | 'graphs' | 'alarms';
type Dom = 'hyd' | 'pneu' | 'elec'; // the sheet kind (label and icon only: since 0.8 every sheet takes every part)
type Scope = 'sheet' | 'machine';
type SheetKind = null | 'add' | 'details' | 'sheets' | 'sheetprops' | 'library' | 'export' | 'errors' | 'runopts' | 'machine';
export const view = signal<View>('circuit');
export const runTab = signal<RunTab>('panel');
export const scope = signal<Scope>(lsGet0('hydra.phone.scope') === 'machine' ? 'machine' : 'sheet'); // Play runs this sheet, or the whole machine
export const full = signal(false);           // full screen: only the canvas
export const editing = st.phoneEdit;
export const sheet = signal<SheetKind>(null);
function lsGet0(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const exportFrame = signal(lsGet('hydra.phone.exportFrame') !== '0'); // exports: drawing sheet (border + title block) on by default

const ic = (C: any, s = 20) => <C size={s} strokeWidth={2} aria-hidden="true" />;
const haptic = (k = 'light') => { try { (window as any).HYDRA_NATIVE?.haptic?.(k); } catch { } };

// ---------- error log (More › About › Error log): what went wrong, readable on the phone itself ----------
export const errLog = signal<{ t: string; msg: string }[]>([]);
function logErr(msg: string) { const row = { t: new Date().toISOString().slice(11, 19), msg: String(msg).slice(0, 800) }; queueMicrotask(() => { errLog.value = [...errLog.value.slice(-49), row]; }); }
let errHooked = false;
function hookErrors() {
  if (errHooked) return; errHooked = true;
  window.addEventListener('error', (e: any) => logErr(e?.error?.stack || e?.message || 'error'));
  window.addEventListener('unhandledrejection', (e: any) => logErr('promise: ' + (e?.reason?.stack || e?.reason?.message || String(e?.reason))));
  const oe = console.error; console.error = (...a: any[]) => { try { logErr(a.map(x => x?.stack || (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ')); } catch { } oe.apply(console, a); };
}

// ---------- which layout ----------
// the phone app always uses it; a browser uses it on a small touch screen (or with ?phone in the address)
export function wantPhone(): boolean {
  const w: any = window; if (w.HYDRA_NATIVE) return true;
  try { if (/[?&]phone\b/.test(location.search)) return true; if (/[?&]desktop\b/.test(location.search)) return false;
    const mm = w.matchMedia; if (!mm) return false; return mm('(pointer: coarse)').matches && Math.min(screen.width, screen.height) <= 600 && localStorage.getItem('hydra.layout') !== 'desktop'; } catch { return false; }
}

// ---------- helpers ----------
const activeTab = computed(() => S.tabs.value.find(x => x.id === S.activeTab.value) || null);
const sheetNodes = () => { const p = S.project.value; return p ? Object.values(p.nodes).filter(n => n.type === 'sheet') : []; };
const domOfNode = (n: any): Dom => n?.sheetType === 'electric' ? 'elec' : n?.sheetType === 'pneumatic' ? 'pneu' : 'hyd';
const DOMS: Record<Dom, [string, any]> = { hyd: ['Hydraulic', I.Droplets], pneu: ['Pneumatic', I.Wind], elec: ['Electric', I.Zap] };
// the machine sheet a sheet sits in (walks up through the sheets that place it), or null
export function machineRoot(id: string): string | null { const p = S.project.value; if (!p) return null; let cur = id, top: string | null = null; for (let i = 0; i < 20; i++) { const up = A.usesOf(p, cur)[0]; if (!up) break; cur = up.sheet; top = cur; } return top; }
function runSim() { // Play: this sheet, or the machine sheet it sits in (sheets join only by ports and tags, Dec 23)
  const cs = anySheet(); if (!cs) return; const root = scope.value === 'machine' ? machineRoot(cs.nodeId) : null;
  if (root && root !== cs.nodeId) { S.openSheetTab(root); S.toast(t('Running the whole machine') + ': ' + (S.project.value?.nodes[root]?.name || ''), 'ok'); setTimeout(() => st.D.value?.simRun(), 80); return; }
  if (scope.value === 'machine' && !root) S.toast(t('This sheet is not placed on a machine sheet, so it runs on its own'), 'warn');
  st.D.value?.simRun();
}
function setScope(k: Scope) { scope.value = k; try { localStorage.setItem('hydra.phone.scope', k); } catch { } }
const anySheet = (): { sh: Sheet; nodeId: string } | null => { const tb = activeTab.value; const p = S.project.value; if (!tb || tb.kind !== 'designer' || !tb.nodeId || !p) return null; const sh = p.circuits[tb.nodeId] as Sheet | undefined; return sh ? { sh, nodeId: tb.nodeId } : null; };
// the sheet the Circuit tab shows: the open one, whatever its kind (0.8: every sheet takes every part, no domain switch)
const curSheet = anySheet;
function issuesOf(sh: Sheet): Issue[] { const p = S.project.value; try { return E.isElec(sh) ? E.elecRules(sh, p) : [...ruleCheck(sh, p), ...A.asmRules(sh, p), ...(E.hasElecContent(sh) ? E.elecRules(E.elecView(sh)!, p).filter(i => i.level !== 'ok').map(i => ({ ...i, text: 'Electric: ' + i.text })) : [])]; } catch { return []; } }
function ensureSheet() { // a project is open but no sheet is showing: show the first one
  const p = S.project.value; if (!p) return; const tb = activeTab.value; if (tb && tb.kind === 'designer' && tb.nodeId && p.nodes[tb.nodeId]) return;
  const first = S.firstFluidSheet(p) || sheetNodes()[0]?.id; if (first) S.openSheetTab(first);
}
const simState = () => { const r = L.RT.value; if (r && r.rt.state === 'estop') return 'estop'; const v = Sim.simView.value; return !v ? 'stopped' : v.running ? 'running' : 'paused'; };
function startEdit(): boolean {
  if (S.readOnly.value) { S.toast(t('Read-only project — editing is off.'), 'warn'); return false; }
  const r = L.RT.value; if (Sim.simView.value) st.D.value?.simStop(); if (r?.link && r.rt.state !== 'stopped') L.stop(); view.value = 'circuit'; editing.value = true; return true;
}
function addAction() { // the + in the bar: add a part to the circuit shown (Edit turns on by itself)
  haptic('medium'); if (!S.project.value) return; full.value = false; view.value = 'circuit';
  if (!curSheet()) { sheet.value = 'sheets'; return; }
  if (!editing.value && !startEdit()) return; sheet.value = 'add';
}
function setFull(on: boolean) { full.value = on; sheet.value = null; try { (window as any).HYDRA_NATIVE?.fullscreen?.(on); } catch { } }

// ---------- the app ----------
export function PhoneApp() {
  const p = S.project.value; const ed = editing.value && !!p; const placing = !!st.placing.value;
  useEffect(() => { hookErrors(); st.phone.value = true; document.documentElement.classList.add('m-phone');
    st.canvasHooks.openProps = () => { sheet.value = 'details'; }; st.canvasHooks.openSheetProps = () => { st.setSel(anySheet()?.sh.id || '', []); sheet.value = 'sheetprops'; };
    return () => { st.phone.value = false; document.documentElement.classList.remove('m-phone'); st.canvasHooks.openProps = undefined; st.canvasHooks.openSheetProps = undefined; }; }, []);
  useEffect(() => { ensureSheet(); }, [p?.manifest.projectId, Object.keys(p?.nodes || {}).length]);
  useEffect(() => { if (!p) { editing.value = false; sheet.value = null; if (full.value) setFull(false); } }, [!!p]);
  useEffect(() => { if (st.placing.value && !editing.value && !S.readOnly.value) { view.value = 'circuit'; editing.value = true; } }, [st.placing.value]); // a part picked in the library: place it
  useEffect(() => { // Android back button: close what is open first
    const onBack = (e: Event) => { if (S.modal.value) { S.closeModal(); e.preventDefault(); return; } if (sheet.value) { sheet.value = null; e.preventDefault(); return; }
      if (full.value) { setFull(false); e.preventDefault(); return; }
      if (st.placing.value || st.tool.value !== 'select') { st.D.value?.setTool('select'); e.preventDefault(); return; } if (editing.value) { editing.value = false; e.preventDefault(); return; }
      if (view.value !== 'circuit') { view.value = 'circuit'; e.preventDefault(); } };
    window.addEventListener('hydra:back', onBack); return () => window.removeEventListener('hydra:back', onBack);
  }, []);
  const nAl = alarmCount(); const fs = full.value && !!p && view.value === 'circuit';
  const go = (k: View) => { haptic(); view.value = k; sheet.value = null; };
  const tabs: [View, string, any][] = [['circuit', 'Circuit', I.Workflow], ['code', 'Code', I.Binary], ['run', 'Run', I.Gauge], ['more', 'More', I.Menu]];
  const tabBtn = ([k, l, C]: [View, string, any]) => <button class={'m-tab' + (view.value === k ? ' on' : '')} aria-current={view.value === k ? 'page' : undefined} onClick={() => go(k)}>
    <span class="m-ico">{ic(C, 22)}{k === 'run' && nAl > 0 && <span class="m-badge">{nAl > 99 ? '99+' : nAl}</span>}</span><span class="m-lbl">{t(l)}</span></button>;
  return <div class={'m-app' + (ed ? ' editing' : '') + (placing ? ' placing' : '') + (fs ? ' full' : '')}>
    <Header />
    <main class="m-main">
      {!p ? <Home /> : <>
        <section class={'m-view m-circuit' + (view.value === 'circuit' ? ' on' : '')}><CircuitView /></section>
        {view.value === 'code' && <section class="m-view m-codev on"><CodePage /></section>}
        {view.value === 'run' && <section class="m-view m-runv on"><RunPage /></section>}
        {view.value === 'more' && <section class="m-view m-scroll on"><MorePage /></section>}
      </>}
    </main>
    {p && <nav class="m-nav" aria-label={t('Views')}>
      {tabBtn(tabs[0])}{tabBtn(tabs[1])}
      <button class="m-tab m-plus" aria-label={t('Add part')} onClick={addAction}><span class="m-ico">{ic(I.Plus, 24)}</span><span class="m-lbl">{t('Add')}</span></button>
      {tabBtn(tabs[2])}{tabBtn(tabs[3])}
    </nav>}
    {fs && <button class="m-fsx m-glass" aria-label={t('Leave full screen')} onClick={() => setFull(false)}>{ic(I.Minimize2, 18)}</button>}
    <BottomSheet />
    <ModalHost /><ContextMenuHost /><Toasts /><ToolOverlay /><AiHost />
  </div>;
}

function Header() {
  const p = S.project.value; const v = Sim.simView.value; const s = simState(); const r = L.RT.value; const k = view.value;
  const toggleEdit = () => { haptic(); if (editing.value) { st.D.value?.setTool('select'); editing.value = false; return; } startEdit(); };
  const cs = curSheet(); const ed = editing.value;
  const status = p ? <div class="m-stl">{ed ? <span class="m-st edit"><i /><b>{t('EDITING')}</b></span> : <span class={'m-st ' + s}><i /><b>{s === 'estop' ? 'E-STOP' : t(s.toUpperCase())}</b></span>}
    {v && !ed && <span>{v.t.toFixed(2)} s</span>}{v && !ed && v.speed !== 1 && <span>×{v.speed}</span>}
    {r?.link && r.rt.state !== 'stopped' && <span>{t('Machine')}</span>}{!v && !ed && cs && <span>{t(DOMS[domOfNode(p.nodes[cs.nodeId])][0])}{E.hasElecContent(cs.sh) ? ' · ' + t('electric parts') : ''}</span>}</div> : null;
  if (!p) return <header class="m-bar"><i class="m-logo" aria-hidden="true" /><div class="m-ttl"><b>HYDRA</b><div class="m-stl"><span>{t('Hydraulic, pneumatic and electric circuits')}</span></div></div></header>;
  if (k === 'circuit') {
    const name = cs ? (cs.sh.name || p.nodes[cs.nodeId]?.name) : p.manifest.name;
    return <header class="m-bar">
      <button class="m-ttl m-ttlb" onClick={() => { haptic(); sheet.value = 'sheets'; }} aria-label={t('Choose sheet')}><b>{name}{S.dirty.value ? ' •' : ''}{ic(I.ChevronDown, 14)}</b>{status}</button>
      {ed && <button class="m-ib sm" aria-label={t('Undo')} disabled={!S.canUndo.value} onClick={() => S.undo()}>{ic(I.Undo2, 18)}</button>}
      <button class={'m-ib sm m-edit' + (ed ? ' on' : '')} aria-pressed={ed} aria-label={ed ? t('Done') : t('Edit circuit')} onClick={toggleEdit}>{ed ? ic(I.Check, 18) : ic(I.Pencil, 18)}</button>
      <button class="m-ib sm" aria-label={t('Full screen')} onClick={() => setFull(true)}>{ic(I.Maximize, 18)}</button>
    </header>;
  }
  const title = k === 'code' ? t('PLC program') : k === 'run' ? t('Run') : t('More');
  return <header class="m-bar">
    <div class="m-ttl"><b>{title}</b>{k === 'more' ? <div class="m-stl"><span>{p.manifest.name}{S.dirty.value ? ' •' : ''}</span></div> : status}</div>
    {k === 'run' && <button class="m-hbtn" onClick={() => { haptic(); sheet.value = 'runopts'; }}>{scope.value === 'machine' ? t('Whole machine') : t('This sheet')}{ic(I.ChevronDown, 14)}</button>}
    {k === 'more' && <button class="m-ib sm" aria-label={t('Save')} onClick={() => runCmd('file.save')}>{ic(I.Save, 18)}</button>}
  </header>;
}

// ---------- home (no project open) ----------
function Home() {
  const rec = S.recents.value.slice(0, 8);
  return <div class="m-view m-scroll on m-home">
    <div class="m-hero"><i class="m-logo big" /><div><b>HYDRA</b><small>v{S.APP_VERSION}</small></div></div>
    <div class="m-actions">
      <button class="m-big p" onClick={() => runCmd('file.new')}>{ic(I.FilePlus, 24)}<span>{t('New project')}</span></button>
      <button class="m-big" onClick={() => Pj.openProject()}>{ic(I.FolderOpen, 24)}<span>{t('Open project')}</span></button>
    </div>
    {rec.length > 0 && <><div class="m-sec">{t('Recent')}</div><div class="m-list">{rec.map(r => <button class="m-li" onClick={() => Pj.openRecent(r.id)}><span class="grow">{r.name}<small>{String(r.date || '').slice(0, 16).replace('T', ' ')}</small></span>{ic(I.ChevronRight, 18)}</button>)}</div></>}
    <div class="m-sec">{t('Samples')}</div>
    <div class="m-list">{SAMPLES.map(s => <button class="m-li" onClick={() => openSampleCopy(s.id)}><span class="grow">{t(s.name)}<small>{t(s.category)}</small></span>{ic(I.ChevronRight, 18)}</button>)}
      {machineList().map(m => <button class="m-li" onClick={() => openMachine(m.id)}><span class="grow">{m.name}<small>{t('Whole machine with PLC program')}</small></span>{ic(I.ChevronRight, 18)}</button>)}</div>
    <div class="m-sec">{t('Settings')}</div>
    <div class="m-list">
      <button class="m-li" onClick={() => S.openModal('aiconnect')}><span class="grow">{t('AI and API key')}<small>{t('Use your own key from Anthropic, OpenAI or any compatible service')}</small></span>{ic(I.KeyRound, 18)}</button>
      <button class="m-li" onClick={() => runCmd('pref.open')}><span class="grow">{t('Preferences…')}</span>{ic(I.Settings, 18)}</button>
      <button class="m-li" onClick={() => runCmd('help.docs')}><span class="grow">{t('Documentation')}<small>{t('The HYDRA manual, works offline')}</small></span>{ic(I.BookOpen, 18)}</button>
      <button class="m-li" onClick={() => runCmd('help.about')}><span class="grow">{t('About HYDRA')}</span>{ic(I.Info, 18)}</button>
    </div>
  </div>;
}

// ---------- circuit ----------
function CircuitView() {
  const tb = activeTab.value; const cs = curSheet(); const ed = editing.value; const v = Sim.simView.value; const on = !!v && !!cs && Sim.runPathOf(cs.sh.id) != null; // 0.8: a circuit sheet of the running machine is in the run too
  const nodes = sheetNodes(); const idx = cs ? nodes.findIndex(n => n.id === cs.nodeId) : -1; const tl = st.tool.value; const pl = st.placing.value;
  const ids = cs ? st.selIds(cs.sh.id) : []; const one = ids.length === 1 && cs ? ids[0] : null;
  const comp = one && cs ? cs.sh.components.find(c => c.id === one) : null;
  const elec = cs ? E.isElec(cs.sh) : false; const lineTool = elec ? 'wire' : 'work'; const drawing = st.LINE_TOOLS.has(tl); const wiring = isWireKind(tl);
  const showCanvas = tb && tb.kind === 'designer' && !!cs;
  return <>
    {showCanvas ? <DesignerTab tab={tb!} /> : <NoSheet />}
    {cs && <div class="m-rail m-glass">
      <button aria-label={t('Fit to screen')} onClick={() => st.D.value?.zoom('fit')}>{ic(I.Scan, 19)}</button>
      <button aria-label={t('Sheets')} onClick={() => { sheet.value = 'sheets'; }}>{ic(I.Layers, 19)}</button>
      <button aria-label={t('Properties')} onClick={() => { sheet.value = 'details'; }}>{ic(I.SlidersHorizontal, 19)}</button>
      {ed && <button class={drawing && (elec || !wiring) ? 'on' : ''} aria-label={elec ? t('Draw a wire') : t('Draw a line')} onClick={() => st.D.value?.setTool(drawing && (elec || !wiring) ? 'select' : lineTool as any)}>{ic(I.Spline, 19)}</button>}
      {ed && !elec && <button class={wiring ? 'on' : ''} aria-label={t('Draw a wire')} onClick={() => st.D.value?.setTool(wiring ? 'select' : 'wire' as any)}>{ic(I.Zap, 19)}</button>}
      {ed && <button aria-label={t('Undo')} disabled={!S.canUndo.value} onClick={() => S.undo()}>{ic(I.Undo2, 19)}</button>}
    </div>}
    {cs && one && !pl && !drawing && <div class="m-selcard m-glass">
      <span class="tg">{comp ? comp.tag : ''}</span>
      <div class="nm"><span>{comp ? (isConn(comp.ref) ? t('Interface port') : isAsm(comp.ref) ? t('Assembly') : geomOf(comp.ref).name) : st.kindOf(cs.sh, one) === 'pipe' ? t('Line') : t('Item')}</span>{on && comp && <small><LiveVal id={comp.id} /></small>}</div>
      {ed && <button class="m-ib sm" aria-label={t('Rotate 90°')} onClick={() => st.D.value?.rotate()}>{ic(I.RotateCw, 18)}</button>}
      {ed && <button class="m-ib sm" aria-label={t('Delete')} onClick={() => st.D.value?.del()}>{ic(I.Trash2, 18)}</button>}
      <button class="dt" onClick={() => sheet.value = 'details'}>{ic(I.SlidersHorizontal, 15)}<span>{t('Properties')}</span></button>
      <button class="m-ib sm" aria-label={t('Clear selection')} onClick={() => st.setSel(cs.sh.id, [])}>{ic(I.X, 18)}</button>
    </div>}
    {cs && !ed && <SimPill on={on} />}
    {cs && ed && !pl && !drawing && <div class="m-ebar m-glass">
      <button class="cb" aria-label={t('Undo')} disabled={!S.canUndo.value} onClick={() => S.undo()}>{ic(I.Undo2, 19)}</button>
      <button class="cb" aria-label={t('Redo')} disabled={!S.canRedo.value} onClick={() => S.redo()}>{ic(I.Redo2, 19)}</button>
      <button class="cb add" onClick={() => { haptic(); sheet.value = 'add'; }}>{ic(I.Plus, 18)}<span>{t('Add part')}</span></button>
      <button class="cb" aria-label={elec ? t('Wire') : t('Line')} onClick={() => st.D.value?.setTool(lineTool as any)}>{ic(I.Spline, 19)}</button>
      {!elec && <button class="cb m-wire" aria-label={t('Wire')} onClick={() => st.D.value?.setTool('wire' as any)}>{ic(I.Zap, 19)}</button>}
    </div>}
    {cs && ed && drawing && <div class="m-pbar m-glass"><div class="grow"><b>{wiring ? t('Draw a wire') : t('Draw a line')}</b><small>{t('Tap a port, tap the bends, tap the other port. Long-press ends it.')}</small></div>
      <button onClick={() => st.D.value?.setTool('select')}>{t('Done')}</button></div>}
    {cs && pl && <PlaceBar />}
  </>;
}
function NoSheet() { // no sheet open: open the first one, or make one (the kind is the sheet's title and numbering only)
  const first = sheetNodes()[0]; const ro = S.readOnly.value;
  return <div class="m-empty"><div class="m-emptyc">
    <span class="m-emptyi">{ic(I.Layers, 26)}</span>
    <b>{first ? t('No sheet open') : t('No sheets yet')}</b>
    {first && <div class="m-row c"><button class="m-btn p" onClick={() => S.openSheetTab(first.id)}>{ic(I.FolderOpen, 16)}{t('Open')} {first.name}</button></div>}
    {!ro && <SheetAdd />}
  </div></div>;
}
function LiveVal({ id }: { id: string }) { Sim.simFrame.value; const vs = Sim.simView.value; const lsh = (vs && st.sheetById(vs.sheet)) || anySheet()?.sh; const mc = lsh?.components.find(c => c.id === id) || anySheet()?.sh.components.find(c => c.id === id); const m = mc && (MS.isPrimeMover(mc) || MS.isElecMotor(mc)) ? MS.motorState(mc) : null; if (m) return <>{m.stalled ? t('stalled') : m.tripped ? t('tripped') : m.on ? t('running') : t('stopped')}</>; const se: any = Sim.SIM?.el?.((Sim.runPathOf(anySheet()?.sh.id || '') || '') + id); if (!se?.read) return null; try { const r = se.read(Sim.SIM); return <>{r.text}{r.detail ? ' · ' + r.detail : ''}</>; } catch { return null; } }
function PlaceBar() {
  const pl = st.placing.value!; const g = (() => { try { return geomOf(pl.ref); } catch { return null; } })(); const snapped = st.lineSnap.value;
  return <div class={'m-pbar m-glass' + (snapped ? ' snap' : '')}>
    <div class="grow"><b>{g?.name || t('Part')}</b><small>{snapped ? t('It fits this line — press Place.') : t('Drag it where it goes. On a line it snaps in.')}</small></div>
    <button class="m-ib sm" aria-label={t('Rotate 90°')} onClick={() => st.D.value?.rotate()}>{ic(I.RotateCw, 18)}</button>
    <button onClick={() => st.D.value?.setTool('select')}>{t('Cancel')}</button>
    <button class="p" disabled={!st.ghostOn.value} onClick={() => { haptic('medium'); st.canvasHooks.place?.(); }}>{t('Place')}</button>
  </div>;
}
const SPEEDS = [0.25, 0.5, 1, 2, 4];
function SimPill({ on }: { on: boolean }) {
  const v = Sim.simView.value; const run = on && v!.running;
  return <div class="m-ctl m-glass" role="group" aria-label={t('Simulation')}>
    <button class="cb play" aria-label={run ? t('Pause') : t('Run')} onClick={() => { haptic('medium'); on ? st.D.value?.simPause() : runSim(); }}>{run ? ic(I.Pause, 16) : ic(I.Play, 16)}</button>
    <button class="cb" aria-label={t('Stop')} disabled={!on} onClick={() => st.D.value?.simStop()}>{ic(I.Square, 15)}</button>
    <span class="dv" />
    <span class={'m-dot' + (run ? ' on' : on ? ' pa' : '')} />
    <span class="m-time">{on ? v!.t.toFixed(2) : '0.00'} s</span>
    <span class="dv" />
    <button class="m-scope" onClick={() => { haptic(); sheet.value = 'runopts'; }} aria-label={t('What runs')}>{scope.value === 'machine' ? t('Machine') : t('Sheet')}{ic(I.ChevronDown, 13)}</button>
  </div>;
}
function RunOpts() { // what Play runs, plus speed, restart and step (moved off the pill)
  const cs = anySheet(); const p = S.project.value; const root = cs ? machineRoot(cs.nodeId) : null; const v = Sim.simView.value; const on = !!v && !!cs && Sim.runPathOf(cs.sh.id) != null; // 0.8: a circuit sheet of the running machine is in the run too
  const opt = (k: Scope, label: string, sub: string, C: any) => <button class={'m-opt' + (scope.value === k ? ' on' : '')} onClick={() => { haptic(); setScope(k); }}>
    <span class="m-lic">{ic(C, 18)}</span><span class="grow"><b>{label}</b><small>{sub}</small></span>{scope.value === k && ic(I.Check, 18)}</button>;
  return <div class="m-pad">
    {opt('sheet', t('This sheet only'), (cs ? (cs.sh.name || '') + ' · ' : '') + t('plus sheets linked to it by tags'), I.File)}
    {opt('machine', t('Whole machine'), root ? (p?.nodes[root]?.name || '') + ' · ' + t('sheets joined by ports (P, T, X) and tags') : t('No machine sheet holds this sheet yet'), I.Network)}
    {!root && !S.readOnly.value && <div class="m-row"><button class="m-btn" onClick={() => { const id = A.buildMachine(); if (id) { S.openSheetTab(id); sheet.value = null; } }}>{ic(I.Plus, 16)}{t('Make a machine sheet')}</button></div>}
    <p class="m-note">{t('A sheet runs from the pump and motor drawn on it. When the pump sits on the power unit sheet, run the whole machine.')}</p>
    <div class="m-list">
      <div class="m-li"><span class="m-lic">{ic(I.Gauge, 18)}</span><span class="grow">{t('Speed')}</span><div class="m-opts">{SPEEDS.map(x => <button class={(v ? v.speed : 1) === x ? 'on' : ''} disabled={!v} onClick={() => Sim.simSpeed(x)}>×{x}</button>)}</div></div>
      <button class="m-li" disabled={!on} onClick={() => st.D.value?.simReset()}><span class="m-lic">{ic(I.RotateCcw, 18)}</span><span class="grow">{t('Restart from t = 0')}</span></button>
      <button class="m-li" disabled={!on || v!.running} onClick={() => st.D.value?.simStep()}><span class="m-lic">{ic(I.StepForward, 18)}</span><span class="grow">{t('Step 10 ms')}</span></button>
    </div>
  </div>;
}
function MachinePage() { // sheets of the machine and the tags that link them
  const p = S.project.value; if (!p) return null; const cur = activeTab.value?.nodeId; const rows = useMemo(() => { try { return E.machineTags(p); } catch { return []; } }, [p.circuits]);
  const roots = sheetNodes().filter(n => !A.usesOf(p, n.id).length);
  const kids = (id: string) => [...new Set(((p.circuits[id] as any)?.components || []).map((c: any) => A.childOf(c)).filter(Boolean))] as string[];
  const row = (id: string, depth: number): any => { const n = p.nodes[id]; if (!n) return null; const [, C] = DOMS[domOfNode(n)]; const ch = depth < 4 ? kids(id) : [];
    return <><button class={'m-li' + (id === cur ? ' sel' : '')} style={{ paddingLeft: 12 + depth * 18 + 'px' }} onClick={() => { S.openSheetTab(id); view.value = 'circuit'; sheet.value = null; }}>
      <span class="m-lic">{ic(C, 17)}</span><span class="grow">{n.name}<small>{t(n.sheetType || 'hydraulic')}{ch.length ? ' · ' + ch.length + ' ' + t('sheets placed') : ''}</small></span>{id === cur && ic(I.Check, 18)}</button>{ch.map(c => row(c, depth + 1))}</>; };
  const goAny = (g?: { sheet: string; comp: string }) => { if (!g) return; S.openSheetTab(g.sheet); st.setSel(g.sheet, [g.comp]); view.value = 'circuit'; sheet.value = null; };
  const open = rows.filter((r: any) => r.status !== 'linked').length;
  return <div class="m-pad">
    <div class="m-seg sm wide2"><button class={scope.value === 'sheet' ? 'on' : ''} onClick={() => setScope('sheet')}>{t('Run this sheet')}</button><button class={scope.value === 'machine' ? 'on' : ''} onClick={() => setScope('machine')}>{t('Run whole machine')}</button></div>
    <div class="m-sec">{t('Sheets')}</div>
    <div class="m-list">{roots.map(n => row(n.id, 0))}</div>
    <SheetAdd />
    <div class="m-sec">{t('Machine tags')} · {rows.length}{open ? ' · ' + open + ' ' + t('open') : ''}</div>
    <div class="m-tagwrap">{h(MachineTagsTable as any, { p, rows, goAny })}</div>
  </div>;
}

// ---------- bottom sheet ----------
function BottomSheet() {
  const k = sheet.value; const cs = curSheet() || anySheet(); const close = () => { sheet.value = null; };
  useEffect(() => { if ((k === 'add' || k === 'library') && st.placing.value) close(); }, [st.placing.value]);
  const needsSheet = k === 'add' || k === 'details' || k === 'sheetprops';
  const open = !!k && (!needsSheet || !!cs);
  let title = '', body: any = null, tag = '';
  if (k === 'add' && cs) { title = t('Add part'); body = <div class="m-parts">{h(PartsTab as any, { sh: cs.sh })}</div>; }
  if (k === 'library') { title = t('Part library'); body = cs ? <><p class="m-note pad">{t('Tap a part to put it on the circuit. Edit turns on by itself.')}</p><div class="m-parts">{h(PartsTab as any, { sh: cs.sh })}</div></> : <p class="m-note pad">{t('Open a sheet first.')}</p>; }
  if (k === 'details' && cs) { const ids = st.selIds(cs.sh.id); const c = ids.length === 1 ? cs.sh.components.find(x => x.id === ids[0]) : null; tag = c?.tag || '';
    if (ids.length) { title = c ? geomOf(c.ref).name : ids.length > 1 ? `${ids.length} ${t('items selected')}` : st.kindOf(cs.sh, ids[0]) === 'pipe' ? t('Line') : t('Properties'); body = <div class="m-props">{h(Props as any, { sh: cs.sh })}</div>; }
    else { title = t('Sheet properties'); body = <div class="m-props">{h(SheetProps as any, { sh: cs.sh, nodeId: cs.nodeId })}</div>; } }
  if (k === 'sheetprops' && cs) { title = t('Sheet properties'); body = <div class="m-props">{h(SheetProps as any, { sh: cs.sh, nodeId: cs.nodeId })}</div>; }
  if (k === 'sheets') { title = t('Sheets'); body = <SheetList onPick={close} />; }
  if (k === 'export') { title = t('Export'); body = <ExportSheet />; }
  if (k === 'errors') { title = t('Error log'); body = <ErrorList />; }
  if (k === 'runopts') { title = t('What runs when you press Play'); body = <RunOpts />; }
  if (k === 'machine') { title = t('Machine map & tags'); body = <MachinePage />; }
  let sub: any = null;
  if (k === 'details' && cs) { const ids = st.selIds(cs.sh.id); const n = S.project.value?.nodes[cs.nodeId]; const [dl, DC] = DOMS[domOfNode(n)];
    sub = <div class="m-pills"><span class="m-pill acc">{ic(DC, 12)}{t(dl)}</span><span class="m-pill">{cs.sh.name || n?.name}</span>{ids.length === 1 && !!Sim.simView.value && Sim.runPathOf(cs.sh.id) != null && <span class="m-pill ok"><LiveVal id={ids[0]} /></span>}</div>; }
  return <>
    <div class={'m-scrim' + (open ? ' on' : '')} onClick={close} />
    <div class={'m-bs' + (open ? ' on' : '') + (k === 'add' || k === 'library' || k === 'machine' ? ' tall' : '')} role="dialog" aria-modal="true" aria-label={title}>
      <div class="grab" onClick={close}><i /></div>
      <div class="hd">{tag && <span class="tg">{tag}</span>}<div class="grow"><b>{title}</b>{sub}</div><button class="m-ib" aria-label={t('Close')} onClick={close}>{ic(I.X, 20)}</button></div>
      <div class="bd">{open && body}</div>
    </div>
  </>;
}
function SheetAdd({ onDone }: { onDone?: () => void }) {
  if (S.readOnly.value) return null;
  const add = (k: 'hydraulic' | 'pneumatic' | 'electric') => { const id = S.addNode('sheet', null, k); if (id) { S.openSheetTab(id); view.value = 'circuit'; onDone?.(); } };
  return <div class="m-row">{([['hydraulic', 'Hydraulic', I.Droplets], ['pneumatic', 'Pneumatic', I.Wind], ['electric', 'Electric', I.Zap]] as const).map(([k, l, C]) => <button class="m-btn" onClick={() => add(k)}>{ic(I.Plus, 15)}{ic(C, 15)}{t(l)}</button>)}</div>;
}
function SheetList({ onPick }: { onPick?: () => void; all?: boolean }) {
  const p = S.project.value; if (!p) return null; const cur = activeTab.value?.nodeId;
  const list = sheetNodes();
  return <div class="m-pad">
    <div class="m-list">{list.map(n => { const c: any = p.circuits[n.id]; return <button class={'m-li' + (n.id === cur ? ' sel' : '')} onClick={() => { S.openSheetTab(n.id); view.value = 'circuit'; onPick?.(); }}>
      <span class="m-lic">{ic(n.sheetType === 'electric' ? I.Zap : n.sheetType === 'pneumatic' ? I.Wind : I.Droplets, 18)}</span><span class="grow">{n.name}<small>{t(n.sheetType || 'hydraulic')}{E.hasElecContent(c) ? ' · ' + t('electric parts') : ''} · {(c?.components || []).length} {t('parts')}</small></span>{n.id === cur && ic(I.Check, 18)}</button>; })}
      {!list.length && <div class="m-li"><span class="grow muted">{t('No sheets yet')}</span></div>}</div>
    <SheetAdd onDone={onPick} />
    <button class="m-li m-mlink" onClick={() => { sheet.value = 'machine'; }}><span class="m-lic">{ic(I.Network, 18)}</span><span class="grow">{t('Machine map & tags')}<small>{t('How the sheets link: power unit ports and tags')}</small></span>{ic(I.ChevronRight, 18)}</button>
  </div>;
}
function ExportSheet() {
  const cs = curSheet() || anySheet(); const fr = exportFrame.value;
  const setFr = (on: boolean) => { exportFrame.value = on; try { localStorage.setItem('hydra.phone.exportFrame', on ? '1' : '0'); } catch { } };
  const exp = (k: string) => { sheet.value = null; st.D.value?.exportAs(k, { frame: exportFrame.value }); };
  if (!cs) return <p class="m-note pad">{t('Open a sheet first.')}</p>;
  return <div class="m-pad">
    <div class="m-list"><button class="m-li" role="switch" aria-checked={fr} onClick={() => setFr(!fr)}><span class="grow">{t('Drawing sheet')}<small>{t('Border and title block on the PDF, PNG and SVG')}</small></span><span class={'m-sw' + (fr ? ' on' : '')} /></button></div>
    <div class="m-list">
      <button class="m-li" onClick={() => exp('pdf')}><span class="m-lic">{ic(I.FileDown, 18)}</span><span class="grow">{t('PDF (vector)')}</span></button>
      <button class="m-li" onClick={() => exp('png')}><span class="m-lic">{ic(I.Image, 18)}</span><span class="grow">PNG</span></button>
      <button class="m-li" onClick={() => exp('svg')}><span class="m-lic">{ic(I.FileCode, 18)}</span><span class="grow">SVG</span></button>
      <button class="m-li" onClick={() => exp('xlsx')}><span class="m-lic">{ic(I.FileSpreadsheet, 18)}</span><span class="grow">{t('Parts list (XLSX)')}</span></button>
      <button class="m-li" onClick={() => exp('csv')}><span class="m-lic">{ic(I.Sheet, 18)}</span><span class="grow">{t('Parts list (CSV)')}</span></button>
    </div>
  </div>;
}
function ErrorList() {
  const rows = errLog.value; const txt = rows.map(r => `${r.t}  ${r.msg}`).join('\n\n');
  const share = () => download('hydra-error-log.txt', `HYDRA ${S.APP_VERSION} error log\n\n${txt}\n`, 'text/plain');
  return <div class="m-pad">
    <p class="m-note">{t('Errors the app ran into since it started. Share the log to send it to your PC.')}</p>
    {rows.length ? <><div class="m-row"><button class="m-btn" onClick={share}>{ic(I.Share2, 16)}{t('Share log')}</button><button class="m-btn" onClick={() => { errLog.value = []; }}>{ic(I.Trash2, 16)}{t('Clear')}</button></div>
      <div class="m-list">{rows.slice().reverse().map(r => <div class="m-li m-err"><span class="grow"><small>{r.t}</small><code>{r.msg}</code></span></div>)}</div></>
      : <div class="m-list"><div class="m-li"><span class="grow">{t('No errors')}</span><span class="m-pill ok">OK</span></div></div>}
  </div>;
}

// ---------- code (PLC program) ----------
const codeSel = signal('');
function CodePage() {
  const p = S.project.value!; const list = L.programNodes(p); L.tick.value; const ro = S.readOnly.value;
  const pid = (list.find(n => n.id === codeSel.value) || list.find(n => n.id === L.activeProgId(p)) || list[0])?.id || '';
  const r = L.RT.value; const live = !!(r && r.progId === pid && r.rt.state !== 'stopped'); const iss = pid ? progIssues(pid) : null;
  const [showIss, setShowIss] = useState(false);
  const errs = iss ? iss.list.filter((i: any) => i.level === 'err').length : 0, warns = iss ? iss.list.filter((i: any) => i.level === 'warn').length : 0;
  const add = (stLang: boolean) => { const id = addProgram(stLang); if (id) codeSel.value = id; };
  const start = () => { if (!pid) return; const cs = anySheet(); const sheetId = cs && !E.isElec(cs.sh) ? cs.sh.id : (S.firstFluidSheet(p) || undefined); const c = L.run(pid, 'auto', sheetId as any); if (c && !c.ok) { S.toast(t('The program has errors'), 'err'); setShowIss(true); } };
  return <div class="m-code">
    <div class="m-chips">{list.map(n => <button class={'m-chip' + (n.id === pid ? ' on' : '')} onClick={() => { codeSel.value = n.id; }}>{ic(I.Binary, 14)}<span>{n.name}</span></button>)}
      {!ro && <button class="m-chip" onClick={() => add(false)} aria-label={t('New program')}>{ic(I.Plus, 14)}<span>{t('New')}</span></button>}</div>
    {!pid ? <div class="m-pad"><div class="m-card"><h3>{t('PLC program')}</h3><div class="m-in">
      <p class="m-note">{t('A program reads the machine’s inputs and drives its outputs every scan. Write it with blocks or in Structured Text.')}</p>
      {!ro && <div class="m-row"><button class="m-btn p" onClick={() => add(false)}>{ic(I.Plus, 16)}{t('Blocks program')}</button><button class="m-btn" onClick={() => add(true)}>{ic(I.FileText, 16)}{t('Structured Text')}</button></div>}</div></div></div>
      : <>
        <div class="m-codebar">
          <span class={'m-pill ' + (live ? 'ok' : '')}>{live ? r!.rt.state.toUpperCase() : t('STOPPED')}</span>
          <button class={'m-pill ' + (errs ? 'e' : warns ? 'w' : 'ok')} onClick={() => setShowIss(!showIss)}>{errs ? `${errs} ${t('errors')}` : warns ? `${warns} ${t('warnings')}` : t('No errors')}</button>
          <span class="grow" />
          {!live ? <button class="m-btn p sm" onClick={start}>{ic(I.Play, 15)}{t('Run')}</button> : <button class="m-btn sm" onClick={() => L.stop()}>{ic(I.Square, 14)}{t('Stop')}</button>}
          <button class="m-ib sm" aria-label={t('Open the operator panel')} onClick={() => { view.value = 'run'; runTab.value = 'panel'; }}>{ic(I.Gauge, 18)}</button>
        </div>
        {showIss && iss && iss.list.length > 0 && <div class="m-codeiss">{iss.list.slice(0, 30).map((i: any) => <div class="m-li"><span class={'m-sev ' + (i.level === 'err' ? 'F' : i.level === 'warn' ? 'W' : 'I')} /><span class="grow">{i.text}</span></div>)}</div>}
        <div class="m-codeed">{h(PhoneProgEditor as any, { progId: pid, key: pid })}</div>
      </>}
  </div>;
}

// ---------- run: operator panel, graphs, alarms ----------
function RunPage() {
  const k = runTab.value; const nAl = alarmCount();
  return <div class="m-run">
    <div class="m-seg wide" role="tablist" aria-label={t('Run')}>
      {([['panel', 'Panel', I.Gauge], ['graphs', 'Graphs', I.ChartLine], ['alarms', 'Alarms', I.Bell]] as const).map(([kk, l, C]) =>
        <button role="tab" aria-selected={k === kk} class={k === kk ? 'on' : ''} onClick={() => { haptic(); runTab.value = kk; }}>{ic(C, 15)}<span>{t(l)}</span>{kk === 'alarms' && nAl > 0 && <small class="bad">{nAl > 99 ? '99+' : nAl}</small>}</button>)}
    </div>
    <div class="m-runbody m-scroll">{k === 'panel' ? <PanelPage /> : k === 'graphs' ? <GraphsPage /> : <AlarmsPage />}</div>
  </div>;
}
function PanelPage() {
  const p = S.project.value!; const r = L.RT.value; L.tick.value; const cs = anySheet(); const pid = L.activeProgId(p);
  const live = !!(r && r.rt.state !== 'stopped'); const rt = r?.rt; const v = Sim.simView.value;
  const start = () => { if (!pid) return; const sheetId = cs && !E.isElec(cs.sh) ? cs.sh.id : (S.firstFluidSheet(p) || undefined); const c = L.run(pid, 'auto', sheetId as any); if (c && !c.ok) S.toast(t('The program has errors — open it in Code'), 'err'); };
  return <div class="m-pad">
    <div class="m-card"><h3>{t('Operator')}<span class="sp" /><span class={'m-pill ' + (rt?.state === 'estop' ? 'e' : live ? 'ok' : '')}>{rt ? (rt.state === 'estop' ? 'E-STOP' : rt.state.toUpperCase()) : t('READY')}</span></h3>
      <div class="m-in"><div class="m-oprow">
        <button class={'m-estop' + (rt?.estopCmd ? ' on' : '')} aria-label={t('Emergency stop')} disabled={!live} onClick={() => { haptic('heavy'); L.estop(); }}><span>EMERG.<br />STOP</span></button>
        <div class="m-pbs">
          {!live ? <button class="m-pb g" disabled={!pid} onClick={start}>{t('START')}<small>{pid ? t('machine: simulation + PLC program') : t('this project has no PLC program')}</small></button>
            : <button class="m-pb r" onClick={() => L.stop()}>{t('STOP')}<small>{t('stop the machine')}</small></button>}
          <button class="m-pb b" disabled={!live} onClick={() => L.reset()}>{t('RESET')}<small>{t('after an E-stop or fault')}</small></button>
        </div>
      </div></div></div>
    <LiveCard />
    {live && r?.link && <div class="m-card"><h3>{t('Machine')}</h3><div class="m-in m-strip"><MachineStrip sheet={r.link.sheet} /></div></div>}
    {live && r && panelOf(p, r.progId) && <div class="m-card"><h3>{t('Operator panel')}</h3><div class="m-in m-opview"><PanelView progId={r.progId} view="dock" compact width={Math.min(window.innerWidth - 40, 520)} /></div></div>}
    {!pid && <div class="m-card"><h3>{t('Without a PLC program')}</h3><div class="m-in">
      <p class="m-note">{t('Run the circuit with Play on the Circuit tab and tap a valve box to switch it. Electric parts (on any sheet): tap pushbuttons and switches while it runs; tap a motor to start or stop it.')}</p>
      <div class="m-row"><button class="m-btn p" onClick={() => { view.value = 'circuit'; if (!v) st.D.value?.simRun(); }}>{ic(I.Play, 16)}{v ? t('Back to the circuit') : t('Run the simulation')}</button>
        {!S.readOnly.value && <button class="m-btn" onClick={() => { view.value = 'code'; }}>{ic(I.Binary, 16)}{t('Write a program')}</button>}</div></div></div>}
  </div>;
}
function LiveCard() { // cylinders, motors and pumps of the running sheet (or the open sheet of the running machine) with their live values
  const v = Sim.simView.value; Sim.simFrame.value; if (!v || !Sim.SIM) return null;
  const open = anySheet()?.sh; const kpOpen = open ? Sim.runPathOf(open.id) : null; const sh = kpOpen != null ? open! : st.sheetById(v.sheet); if (!sh) return null; const kp = (kpOpen != null ? kpOpen : Sim.runPathOf(sh.id)) || '';
  const motors = MS.machineMotors(S.project.value); const mIds = new Set(motors.map(m => m.comp)); // every motor of the run (whole machine too), each with a Start / Stop row
  const rows = sh.components.filter(c => { if (mIds.has(c.id)) return false; const e: any = Sim.SIM?.el?.(kp + c.id); return e?.read && /actuator|pump|compressor|motor/.test(e.kind || ''); }).slice(0, 10);
  if (!rows.length && !motors.length) return null;
  return <div class="m-card"><h3>{t('Live')}<span class="sp" /><span class="m-pill">{v.t.toFixed(1)} s</span></h3><div class="m-live">{rows.map(c => <button class="m-lrow" onClick={() => { st.setSel(sh.id, [c.id]); view.value = 'circuit'; sheet.value = 'details'; }}>
    <span class="tg">{c.tag || '—'}</span><span class="nm">{(() => { try { return geomOf(c.ref).name; } catch { return ''; } })()}</span><span class="vl"><LiveVal id={c.id} /></span></button>)}
    {motors.map(m => <div class="m-lrow m-motor"><span class="tg">{m.tag || '—'}</span><span class="nm">{m.label}{m.pumps.length ? ' → ' + m.pumps.join(', ') : ''}{m.sheetName ? ' · ' + t('on') + ' ' + m.sheetName : ''}</span>
      <button class={'m-btn sm' + (m.on ? '' : ' p')} aria-pressed={m.on} onClick={() => { haptic('medium'); const msg = MS.motorSet(m.c, !m.on); if (msg) S.toast(msg, 'info'); }}>{m.on ? t('Stop') : t('Start')}</button></div>)}</div></div>;
}
function defaultTraces() { // nothing plotted yet: the cylinders' strokes and the pumps' pressures
  const els = Sim.SIM?.els || []; let n = 0;
  for (const e of els) { if (n >= 6) break; if (e.kind === 'actuator' && Sim.addTrace('el', e.key, 'x')) n++; }
  for (const e of els) { if (n >= 6) break; if ((e.kind === 'pump' || e.kind === 'compressor') && Sim.addTrace('el', e.key, 'p')) n++; }
  return n;
}
function GraphsPage() {
  const cs = anySheet(); const v = Sim.simView.value; Sim.simFrame.value;
  useEffect(() => { if (v && !Sim.traces.list.length) defaultTraces(); }, [!!v]);
  if (!cs && !v) return <div class="m-pad"><p class="m-note">{t('Open a sheet first.')}</p></div>;
  const sh = (v && st.sheetById(v.sheet)) || cs?.sh;
  return <div class="m-pad">
    {!v && <div class="m-card"><h3>{t('Graphs')}</h3><div class="m-in"><p class="m-note">{t('Run the simulation: the cylinders and the pump pressure are plotted here. Long-press a line or a part on the circuit and choose Plot to add more (up to 8).')}</p>
      <button class="m-btn p" onClick={() => { view.value = 'circuit'; st.D.value?.simRun(); }}>{ic(I.Play, 16)}{t('Run the simulation')}</button></div></div>}
    {v && sh && <div class="m-card m-graph"><h3>{t('Signals')}<span class="sp" />{!Sim.traces.list.length && <button class="m-pill" onClick={() => defaultTraces()}>{t('Plot defaults')}</button>}<span class="m-pill">{v.t.toFixed(1)} s</span></h3><div class="m-in">{h(SimDock as any, { sh })}</div></div>}
  </div>;
}
function alarmCount() { L.tick.value; const r = L.RT.value; return (r?.rt.alarms || []).filter(a => a.active && !a.acked).length + (Sim.SIM ? Sim.SIM.alerts.size : 0); }
function AlarmsPage() {
  const [all, setAll] = useState(false); L.tick.value; Sim.simFrame.value; const r = L.RT.value; const cs = anySheet();
  const plc = (r?.rt.alarms || []).filter(a => all || a.active || !a.acked);
  const sim = [...Sim.alertLog.entries()].filter(([k]) => all || Sim.SIM?.alerts.has(k));
  const issues = useMemo(() => cs ? issuesOf(cs.sh).filter(i => i.level !== 'ok') : [], [cs?.sh, S.project.value?.circuits]);
  const sevOf = (s: string) => /^f|^e|crit|high/i.test(s) ? 'F' : /^w|med/i.test(s) ? 'W' : 'I';
  const go = (ids?: string[]) => { if (!cs || !ids?.length) return; st.setSel(cs.sh.id, ids); st.viewReq.value = { n: st.viewReq.value.n + 1, kind: 'items', ids }; view.value = 'circuit'; };
  return <div class="m-pad">
    <div class="m-row"><div class="m-seg sm"><button class={!all ? 'on' : ''} onClick={() => setAll(false)}>{t('Active')}</button><button class={all ? 'on' : ''} onClick={() => setAll(true)}>{t('History')}</button></div><span class="grow" />
      {r && plc.some(a => !a.acked) && <button class="m-btn sm" onClick={() => { r.rt.ack(); L.tick.value++; }}>{ic(I.CheckCheck, 15)}{t('Ack all')}</button>}</div>
    <div class="m-sec">{t('Machine')}</div>
    <div class="m-list">{plc.length ? plc.map(a => <div class={'m-li' + (a.acked ? ' acked' : '')}><span class={'m-sev ' + sevOf(a.sev)} /><span class="grow">{a.text}<small>{a.code.split(':')[0]} · {a.t.toFixed(2)} s{a.active ? '' : ' · ' + t('cleared')}</small></span>{!a.acked && <button class="m-btn sm" onClick={() => { a.acked = true; L.tick.value++; }}>{t('Ack')}</button>}</div>)
      : <div class="m-li"><span class="grow muted">{r ? t('No alarms') : t('The machine is not running')}</span></div>}</div>
    <div class="m-sec">{t('Simulation')}</div>
    <div class="m-list">{sim.length ? sim.map(([k, a]) => <button class="m-li" onClick={() => go([k.startsWith('|') ? k.slice(1) : k.split('/')[0]])}><span class="m-sev W" /><span class="grow">{a.text}<small>{a.t.toFixed(2)} s</small></span>{ic(I.ChevronRight, 18)}</button>)
      : <div class="m-li"><span class="grow muted">{Sim.simView.value ? t('No warnings') : t('Not running')}</span></div>}</div>
    <div class="m-sec">{t('Rule check')} {cs ? '· ' + (cs.sh.name || '') : ''}</div>
    <div class="m-list">{issues.length ? issues.slice(0, 60).map(i => <button class="m-li" onClick={() => go(i.ids)}><span class={'m-sev ' + (i.level === 'err' ? 'F' : i.level === 'warn' ? 'W' : 'I')} /><span class="grow">{i.text}</span>{i.ids?.length ? ic(I.ChevronRight, 18) : null}</button>)
      : <div class="m-li"><span class="grow">{t('Rule check passed')}</span><span class="m-pill ok">OK</span></div>}</div>
  </div>;
}

// ---------- more ----------
const Row = ({ icon, label, sub, onClick, right }: { icon: any; label: string; sub?: string; onClick: () => void; right?: any }) =>
  <button class="m-li" onClick={onClick}><span class="m-lic">{ic(icon, 18)}</span><span class="grow">{label}{sub && <small>{sub}</small>}</span>{right ?? ic(I.ChevronRight, 18)}</button>;
function MorePage() {
  const p = S.project.value!; const cs = anySheet(); const u = S.prefs.value.unitSystem; const v = Sim.simView.value; const ps = st.phoneSheet.value; const nErr = errLog.value.length;
  const share = async () => { try { const blob = await Pj.toZip(p); download((p.manifest.name || 'project').replace(/[^\w.-]+/g, '_') + '.hydra', blob, 'application/zip'); } catch (e: any) { S.notify(t('Export failed') + ': ' + (e?.message || e), 'err'); } };
  return <div class="m-pad">
    <div class="m-hero m-calc">
      <b>{ic(I.Calculator, 18)}{t('Calculator')}</b><small>{t('Cylinder, pump, pipe, accumulator and more')}</small>
      <div class="m-qc">{['Cylinder force & speed', 'Pump flow & power', 'Pipe velocity', 'Accumulator size'].map(l => <button onClick={() => runCmd('menu.calc')}>{t(l)}</button>)}</div>
    </div>
    <div class="m-sec">{t('Machine')}</div>
    <div class="m-list">
      <Row icon={I.Network} label={t('Machine map & tags')} sub={sheetNodes().length + ' ' + t('sheets') + ' · ' + t('power unit links and tags')} onClick={() => { sheet.value = 'machine'; }} />
      <Row icon={I.BrainCircuit} label={t('Neural network map')} sub={t('Watch the networks learn and solve live')} onClick={() => runCmd('sim.neural')} />
    </div>
    <div class="m-sec">{t('Files')}</div>
    <div class="m-list">
      <Row icon={I.FileInput} label={t('Import circuit')} sub={t('Circuit PDF, picture or screenshot, part library zip')} onClick={() => runCmd('file.import')} />
      <Row icon={I.FileDown} label={t('Export')} sub={t('PDF with drawing sheet, PNG, SVG, parts list')} onClick={() => { sheet.value = 'export'; }} />
      <Row icon={I.Share2} label={t('Share project file')} sub={t('.hydra to Drive, WhatsApp, mail')} onClick={share} />
    </div>
    <div class="m-sec">{t('Design')}</div>
    <div class="m-list">
      <Row icon={I.Library} label={t('Part library')} sub={t('Tap a part to put it on the circuit')} onClick={() => { sheet.value = 'library'; }} />
      <Row icon={I.Palette} label={t('Line colours')} sub={t('Pressure, return, pilot, drain, air')} onClick={() => S.openModal('prefs', { tab: 'lines' })} />
    </div>
    <div class="m-sec">{t('Project')}</div>
    <div class="m-list">
      <Row icon={I.Save} label={t('Save')} sub={p.manifest.location || t('In the HYDRA folder on this phone')} onClick={() => runCmd('file.save')} right={null} />
      <Row icon={I.SaveAll} label={t('Save As…')} onClick={() => runCmd('file.saveAs')} />
      <Row icon={I.FolderOpen} label={t('Open project')} onClick={() => Pj.openProject()} />
      <Row icon={I.FilePlus} label={t('New project')} onClick={() => runCmd('file.new')} />
      <Row icon={I.FileText} label={t('Project Properties…')} onClick={() => runCmd('file.props')} />
      <Row icon={I.LifeBuoy} label={t('Recover unsaved work')} sub={t('Recovery copies kept when HYDRA closed with unsaved changes')} onClick={() => runCmd('file.recover')} />
      <Row icon={I.X} label={t('Close Project')} onClick={() => runCmd('file.close')} right={null} />
    </div>
    {cs && <><div class="m-sec">{t('Circuit')}</div>
    <div class="m-list">
      <Row icon={I.LayoutTemplate} label={t('Sheet properties')} sub={t('Name, paper, scale, grid, title block')} onClick={() => { st.setSel(cs.sh.id, []); sheet.value = 'sheetprops'; }} />
      <Row icon={I.ListChecks} label={t('Rule check')} onClick={() => { view.value = 'run'; runTab.value = 'alarms'; }} />
    </div></>}
    <div class="m-sec">{t('Simulation')}</div>
    <div class="m-list">
      <div class="m-li"><span class="m-lic">{ic(I.Gauge, 18)}</span><span class="grow">{t('Speed')}</span><div class="m-opts">{SPEEDS.map(x => <button class={(v ? v.speed : 1) === x ? 'on' : ''} disabled={!v} onClick={() => Sim.simSpeed(x)}>×{x}</button>)}</div></div>
      <div class="m-li"><span class="m-lic">{ic(I.Ruler, 18)}</span><span class="grow">{t('Units')}</span><div class="m-opts">{([['SI-bar', 'bar', 'pref.sibar'], ['SI', 'MPa', 'pref.si'], ['Imperial', 'psi', 'pref.imp']] as const).map(([k, l, c]) => <button class={u === k ? 'on' : ''} onClick={() => runCmd(c)}>{l}</button>)}</div></div>
      <Row icon={I.Cpu} label={t('Solver & Fluid…')} sub={t('Engine, fluid, electric simulation')} onClick={() => runCmd('set.solver')} />
      <Row icon={I.SlidersHorizontal} label={t('Simulation Preferences…')} onClick={() => runCmd('sim.prefs')} />
    </div>
    <div class="m-sec">{t('AI')}</div>
    <div class="m-list">
      <Row icon={I.KeyRound} label={t('AI and API key')} sub={t('Anthropic, OpenAI or any OpenAI-compatible service; the key stays on this phone')} onClick={() => S.openModal('aiconnect')} />
      {aiOn.value && <Row icon={I.Sparkles} label={t('HYDRA AI')} onClick={() => runCmd('ai.panel')} />}
    </div>
    <div class="m-sec">{t('Display')}</div>
    <div class="m-list">
      <button class="m-li" role="switch" aria-checked={ps} onClick={() => st.setPhoneSheet(!ps)}><span class="m-lic">{ic(I.LayoutTemplate, 18)}</span><span class="grow">{t('Drawing sheet while working')}<small>{t('Border and title block on the canvas. Exports have them anyway.')}</small></span><span class={'m-sw' + (ps ? ' on' : '')} /></button>
      <Row icon={I.Palette} label={t('Appearance…')} onClick={() => runCmd('set.appearance')} />
      <Row icon={I.Settings} label={t('Preferences…')} onClick={() => runCmd('pref.open')} />
      <Row icon={I.FolderCog} label={t('Custom parts…')} sub={t('Library Manager: parts you made or imported')} onClick={() => runCmd('menu.libManager')} />
    </div>
    <div class="m-sec">{t('About')}</div>
    <div class="m-list"><Row icon={I.Info} label={`HYDRA v${S.APP_VERSION}`} sub={(window as any).HYDRA_NATIVE ? t('Phone app') : t('Phone layout in the browser')} onClick={() => runCmd('help.about')} />
      <Row icon={I.BookOpen} label={t('Documentation')} sub={t('The HYDRA manual, works offline')} onClick={() => runCmd('help.docs')} />
      <Row icon={I.Bug} label={t('Error log')} sub={nErr ? `${nErr} ${t('entries')}` : t('No errors')} onClick={() => { sheet.value = 'errors'; }} />
      {!(window as any).HYDRA_NATIVE && <Row icon={I.Monitor} label={t('Desktop layout')} onClick={() => { try { localStorage.setItem('hydra.layout', 'desktop'); } catch { } location.reload(); }} />}</div>
  </div>;
}
