// Run control (UI side): the Simulate button, pause / step / reset / speed, the animation loop, traces, live sliders,
// valve clicks. Every run is a hydra-core run (engine/coresim.ts). If hydra-core cannot load, or stops on an error
// while running, the run pauses (or does not start) and the reason goes to the notifications; there is no other solver.
import { attachNets } from '../neural/setup';
import { runEnded as nnRunEnded } from '../neural/learning';
import { signal, computed } from '@preact/signals';
import * as S from '../store';
import * as SC from '../designer/scope';
import { DriveSet } from '../designer/drives';
import { simId } from '../designer/geom';
import type { Issue } from '../designer/model';
import { Sim, loadCore, coreReady, coreError, workerStart } from './coresim';
import { BAR, RHO0 } from './parts';

export type SimView = { sheet: string; t: number; running: boolean; speed: number; rtf: number; issues: Issue[]; warns: string[] };
export const simView = signal<SimView | null>(null);
export const simFrame = signal(0);
/** 0.8 speed: the frame counter the whole canvas re-renders on: while a run plays, every 3rd frame (20 times a second:
 *  line colours by pressure, readouts); paused, every change. Moving parts and flow arrows follow simFrame (every frame). */
export const SLOW_EVERY = 3;
export const simSlow = computed(() => { const f = simFrame.value; return simView.value?.running ? Math.floor(f / SLOW_EVERY) : f + 0.5; });
/** the sheet being simulated (null: none): what the canvas needs of simView, without its time and rate that change every few frames */
export const simSheet = computed(() => simView.value?.sheet ?? null);
export let SIM: Sim | null = null;
// 0.8 (Dec 28 evening): a whole-machine run covers every sheet placed on the machine sheet. Where each sheet runs in it
// (designer/scope.ts instancePaths): a part on a circuit sheet of the running machine has the key path + id, so a click,
// a live slider, the Live box and the motor list work there as on the sheet that was simulated.
let RUN_PATHS: Map<string, string[]> | null = null;
/** is this sheet part of the running simulation (the simulated sheet, a sheet placed on it, or an electric sheet in its run)? */
export function inRunSheet(sheetId: string): boolean { return !!SIM && !!simView.peek() && (!!RUN_PATHS?.has(sheetId) || !!ELECSIM.inRun?.(sheetId)); }
/** the instance path of a fluid sheet in the running simulation ('' for the simulated sheet, 'c_inst/' for a sheet placed
 *  on it), or null when it is not in the run. A sheet placed more than once runs at its first place, or at the instance it
 *  was opened from (Edit in place: via = host sheet + instance). */
export function runPathOf(sheetId: string, via?: { host: string; inst: string } | null): string | null {
  if (!SIM || !simView.value) return null; const ps = RUN_PATHS?.get(sheetId); if (!ps?.length) return null;
  if (via) { const hp = RUN_PATHS?.get(via.host)?.[0]; if (hp != null && ps.includes(hp + via.inst + '/')) return hp + via.inst + '/'; }
  return ps[0];
}
/** every instance path of a sheet in the run (empty when it is not in it) */
export const runPathsOf = (sheetId: string): string[] => (SIM && simView.value && RUN_PATHS?.get(sheetId)) || [];
/** the sheets of the running simulation's fluid side (the simulated sheet first) */
export const runFluidSheets = (): string[] => SIM && simView.value && RUN_PATHS ? [...RUN_PATHS.keys()] : [];
/** the engine: loading it, whether it is ready, why it is not, and how to start its Web Worker */
export const ENGINE: { make: (p: any, sheetId: string, o: any, so: any) => Sim; load: () => Promise<boolean>; ready: () => boolean; error: () => string; pending: boolean; thread: { make: (() => any) | null } } =
  { make: (p, sheetId, o, so) => new Sim(p, sheetId, o, so), load: async () => !!(await loadCore()), ready: coreReady, error: coreError, pending: false, thread: workerStart };
/** electric simulation (elec/esim.ts registers itself here; settings.elecSolver switches it on) */
export const ELECSIM: { start: ((p: any, sim: Sim, o?: { drivePumps?: boolean; sheets?: Set<string> | null }) => any) | null; stop: () => void; wanted: (p: any, sheets?: Set<string> | null) => boolean; running: () => boolean; inRun?: (sheet: string) => boolean; hasSupply?: () => boolean; motorSpeed?: (tag: string) => number | null; /** 0.8: pump load on an electric-sheet motor (current ÷ rated) */ motorLoad?: (tag: string, f: number) => void; onStop?: (msg: string) => void } = { start: null, stop: () => {}, wanted: () => false, running: () => false };
// 0.8 fix: an electric run that stops on an error says so in the notifications (the bell) and the fluid run carries on
ELECSIM.onStop = msg => { simLog(msg + ' The hydraulic / pneumatic run carries on, pumps at their set speed.', 'err'); };
export type Trace = { key: string; label: string; unit: string; color: string; pts: number[]; get: () => number };
export const traces: { t: number[]; list: Trace[] } = { t: [], list: [] };
let raf = 0, last = 0, frames = 0; export let animT = 0;
// alert history (first time each limit was crossed) for the Simulation tab
export const alertLog = new Map<string, { t: number; text: string }>();
const COLORS = ['#0A64C2', '#C2410C', '#15803D', '#7C3AED', '#B45309', '#0E7490', '#BE185D', '#4D7C0F'];

/** 0.8 fix: every simulation / engine error goes to the notifications (bell; also copied into Help › Report an issue) and the console, never silently */
export function simLog(text: string, level: 'info' | 'warn' | 'err' = 'err') { try { S.notify(text, level); } catch { /* no store */ } try { (level === 'err' ? console.error : console.warn)('[HYDRA sim] ' + text); } catch { /* no console */ } }
let startedFromElec = false;
/** 0.8: the prime movers of the running simulation */
export let DRV: DriveSet | null = null;
const elecSpeed = (tag: string) => { try { return ELECSIM.motorSpeed ? ELECSIM.motorSpeed(tag) : null; } catch { return null; } };
/** advance the prime movers by dt seconds of simulated time (call before the engine runs) */
export function drivesTick(dt: number) { if (SIM && DRV) { try { DRV.update(SIM, elecSpeed, dt, (tag, f) => { try { ELECSIM.motorLoad?.(tag, f); } catch { /* electric run gone */ } }); } catch (e: any) { simLog('Prime movers: ' + (e?.message || e), 'err'); } } } let lastRun: { elecSheets?: Set<string> | null; elecOnly?: boolean } = {};
type StartOpts = { local?: boolean; fromElec?: boolean; elecSheets?: Set<string> | null; elecOnly?: boolean };
/** 0.8: the Simulate button. Each circuit runs on its own; other sheets join only through tags (designer/scope.ts).
 *  On an electric sheet: that sheet and the electric sheets tag-linked to it, plus the fluid sheet they drive by tags, or
 *  the electric sheets alone when no fluid part is linked. On a fluid sheet: simStart (it adds tag-linked electric sheets). */
export function simStartSheet(sheetId: string): boolean {
  const p = S.project.value; if (!p) return false; const sh = p.circuits?.[sheetId];
  if (sh?.type === 'electric') { const grp = SC.elecGroup(p, [sheetId]); const fl = SC.fluidSheetFor(p, grp); return simStart(fl || sheetId, { fromElec: true, elecSheets: grp, elecOnly: !fl }); }
  return simStart(sheetId);
}
/** a copy of the project in which `sheetId` has nothing to simulate on the fluid side (an electric-only run steps hydra-core on an empty circuit, which only moves the clock) */
const emptyFluid = (p: any, sheetId: string) => ({ ...p, circuits: { ...p.circuits, [sheetId]: { ...p.circuits[sheetId], components: [], pipes: [], junctions: [] } } });
const notLoaded = (why: string) => 'The simulation cannot run: the hydra-core engine could not load (' + why + '). Reload HYDRA; if it keeps failing, report it with Help › Report an issue.';
export function simStart(sheetId: string, so2: StartOpts = {}) {
  const p = S.project.value; if (!p) return false;
  if (!so2.fromElec && p.circuits?.[sheetId]?.type === 'electric') return simStartSheet(sheetId); // an electric sheet: its own electric run
  startedFromElec = !!so2.fromElec;
  const so = S.settings.value.solver as any;
  const opts = { beta: 1.4e9, rho: so.density || 870, pilotAuto: so.pilotAuto !== false, dt: so.simDt ? so.simDt / 1000 : undefined };
  // 0.8: only electric sheets linked by tags join a fluid run; started from an electric sheet, its own group runs
  const elecSheets: Set<string> | null = so2.elecSheets !== undefined ? so2.elecSheets : so2.fromElec ? null : SC.elecSheetsFor(p, sheetId);
  lastRun = { elecSheets, elecOnly: so2.elecOnly };
  const withElec = !!S.settings.value.elecSolver && !!ELECSIM.start && (!elecSheets || elecSheets.size > 0) && ELECSIM.wanted(p, elecSheets);
  if (so2.elecOnly && !withElec) { simLog(!S.settings.value.elecSolver ? 'Electric simulation is off in Settings › Solver & fluid: turn it on to run this electric circuit.' : 'There is nothing to simulate on this electric sheet.', 'warn'); return false; }
  if (!ENGINE.ready()) { // first start: load the WebAssembly engine (fluid and electric simulation both run in it), then start again
    if (!ENGINE.pending) { ENGINE.pending = true; S.toast('Loading the hydra-core engine…', 'info'); ENGINE.load().then(ok => { ENGINE.pending = false;
      if (ok) simStart(sheetId, so2); else simLog(notLoaded(ENGINE.error()), 'err'); }); }
    return false; }
  RUN_PATHS = so2.elecOnly ? new Map() : SC.instancePaths(p, sheetId);
  try { SIM = ENGINE.make(so2.elecOnly ? emptyFluid(p, sheetId) : p, sheetId, opts, so); }
  catch (e: any) { simLog('The simulation could not start: hydra-core could not take this sheet (' + (e?.message || e) + ').', 'err'); SIM = null; return false; }
  try { attachNets(SIM, so, typeof SIM.goRemote === 'function', p, sheetId); } catch { }
  // 0.8: a sheet runs from the pump / motor drawn on it. One with none (a circuit that a machine sheet joins to its power
  // unit through Port X) still runs alone, with nothing supplied: the Simulation tab says so and where its supply comes from.
  if (!so2.elecOnly && SIM.els.length && !SIM.els.some((e: any) => SC.SOURCE_KINDS.has(e.kind))) {
    const nm = SC.sheetName(p, sheetId); const par = SC.parentsOf(p, sheetId).map(id => SC.sheetName(p, id));
    SIM.issues.push({ level: 'info', text: `${nm} has no pump or power unit of its own, so nothing is supplied when it runs alone.` + (par.length ? ` It is joined to its power unit on ${par.join(', ')}: press Simulate there to run them together.` : ' Draw a pump and motor here, or place this sheet and the power-unit sheet on a machine sheet (Port X) to run them together.') } as any); }
  let el: any = null;
  if (withElec) { try { el = ELECSIM.start!(p, SIM, { drivePumps: !!so2.fromElec, sheets: elecSheets }); } catch (e: any) { simLog('Electric simulation could not start: ' + (e?.message || e) + '. The hydraulic / pneumatic run carries on.', 'err'); el = null; } }
  // 0.8: prime movers drive the pumps (an electric motor through its contactor / drive when it is tagged to an electric sheet)
  DRV = new DriveSet(SIM.drives).attach(SIM, !!el); DRV.notes.forEach(n => SIM!.issues.push({ level: 'info', text: n } as any)); try { DRV.update(SIM, elecSpeed, 0); } catch { /* checked each frame */ }
  // 0.8: an electric circuit with no supply in its run (no supply symbol, no +24V / L1 label, no tag link to the sheet that has one) runs with no voltage: say so
  if (so2.fromElec && el && ELECSIM.hasSupply && !ELECSIM.hasSupply()) S.toast('This electric circuit has no supply, so nothing is powered: see the Simulation tab.', 'warn');
  if (!SIM.els.length && !el) { S.toast('Nothing to simulate on this sheet', 'warn'); try { SIM.destroy(); } catch { /* gone */ } SIM = null; return false; }
  // Settings › Solver & fluid › background thread: hydra-core moves into a Web Worker before the first step
  // (never with an electric run or when the PLC asked for the page; if the worker cannot start, the run stays in the page)
  if (so?.engineThread && !withElec && !so2.local && ENGINE.thread.make) {
    const me = SIM; me.goRemote(ENGINE.thread.make, () => { if (SIM === me && simView.value && !simView.value.running) { SIM.measure(); simView.value = { ...simView.value, t: SIM.t }; simFrame.value++; } })
      .then((r: any) => { if (SIM !== me) return; if (r.ok) S.toast('hydra-core is running in a background thread', 'info'); else S.notify('The background thread could not start (' + r.why + '), so this run uses the page.', 'warn'); }); }
  if (el?.b?.issues?.length) el.b.issues.forEach((i: any) => SIM!.issues.push({ level: i.level, text: 'Electric: ' + i.text } as any));
  traces.t = []; traces.list = []; liveChanged.clear();
  alertLog.clear();
  SIM.els.filter(e => e.kind === 'actuator').slice(0, 3).forEach(e => addTrace('el', e.key, 'x'));
  SIM.els.filter(e => e.kind === 'pump' || e.kind === 'compressor').slice(0, 2).forEach(e => addTrace('el', e.key, 'p'));
  S.editLock.value = 'Simulation running — stop it (Shift+F5) to edit the circuit';
  simView.value = { sheet: sheetId, t: 0, running: true, speed: simView.value?.speed || 1, rtf: 1, issues: SIM.issues, warns: [] };
  if (SIM.issues.some(i => i.level === 'err')) S.toast('Simulation started with problems — see the Simulation tab', 'warn');
  last = performance.now(); cancelAnimationFrame(raf); raf = requestAnimationFrame(loop); return true;
}
export const stopHooks: (() => void)[] = [];
// the line networks learn what this run taught them once it stops (neural/learning.ts)
stopHooks.push(() => nnRunEnded());
export function simStop() { DRV = null; RUN_PATHS = null; stopHooks.forEach(f => { try { f(); } catch {} }); try { ELECSIM.stop(); } catch {} cancelAnimationFrame(raf); try { SIM?.destroy(); } catch {} SIM = null; simView.value = null; S.editLock.value = null; simFrame.value++; }
export function simPause(on?: boolean) { const v = simView.value; if (!v) return; const run = on == null ? !v.running : !on; if (run && SIM?.coreError) { simLog('hydra-core stopped at ' + SIM.t.toFixed(2) + ' s (' + SIM.coreError + '): reset the simulation to run again.', 'err'); return; } simView.value = { ...v, running: run }; if (run) { last = performance.now(); cancelAnimationFrame(raf); raf = requestAnimationFrame(loop); } }
export function simReset() { const v = simView.value; if (!v) return; const sp = v.speed; const fe = startedFromElec; const lr = lastRun; simStop(); simStart(v.sheet, { fromElec: fe, elecSheets: fe ? lr.elecSheets : undefined, elecOnly: lr.elecOnly }); if (simView.value) simView.value = { ...simView.value, speed: sp }; }
export function simSpeed(x: number) { const v = simView.value; if (v) simView.value = { ...v, speed: x }; }
export function simStepOnce() { if (!SIM) return; drivesTick(0.01); SIM.run(0.01, 200); SIM.measure(); sample(); simView.value = { ...simView.value!, t: SIM.t, running: false }; simFrame.value++; if (SIM.coreError) coreHalted(); }
function sample() { if (!SIM) return; traces.t.push(SIM.t); traces.list.forEach(tr => { let y = 0; try { y = tr.get(); } catch { y = 0; } tr.pts.push(isFinite(y) ? y : 0); });
  if (traces.t.length > 6000) { traces.t.splice(0, 2000); traces.list.forEach(tr => tr.pts.splice(0, 2000)); } }
// what can be plotted for a line or a part
export function probeFields(kind: 'pipe' | 'el', key: string): [string, string][] {
  if (!SIM) return []; if (kind === 'pipe') return [['p', 'Pressure'], ['q', 'Flow'], ['v', 'Velocity']];
  const e: any = SIM.el(key); if (!e) return []; const out: [string, string][] = [];
  if (e.kind === 'actuator') out.push(['x', e.rot ? 'Angle (% of swing)' : 'Stroke (% of stroke)'], ['v', 'Speed'], ['F', e.rot ? 'Net torque' : 'Net force'], ['L', e.rot ? 'Load torque' : 'Load']);
  if (e.kind === 'valve') out.push(['pos', 'Valve position (box)']);
  if (e.kind === 'pump' || e.kind === 'compressor') out.push(['p', 'Outlet pressure'], ['q', 'Delivery']);
  if (e.kind === 'motor') out.push(['w', 'Speed (rpm)']);
  if (e.kind === 'tank' || e.kind === 'thermal' || /thermo/.test(simId(e.el?.g))) out.push(['T', 'Oil temperature'], ['nu', 'Viscosity']);
  if (e.el && Object.keys(e.el.ports).length && !out.some(x => x[0] === 'p')) out.push(['pp', 'Pressure at ' + e.el.g.ports.find((q: any) => e.el.ports[q.key] != null)?.name]);
  return out;
}
export function addTrace(kind: 'pipe' | 'el', key: string, field: string) {
  if (!SIM) return false; const id = kind + ':' + key + ':' + field; if (traces.list.some(t => t.key === id)) return false;
  if (traces.list.length >= 8) { S.toast('Up to 8 signals can be plotted — remove one first', 'warn'); return false; }
  const s = SIM; let label = '', unit = '', get: () => number = () => 0;
  if (kind === 'pipe') { const nn = s.f.pipeNode.get(key)!; const nm = s.f.labels[nn].slice(0, 2).join('–') || 'line'; const H = s.hyd[nn];
    if (field === 'p') { label = nm + ' p'; unit = 'bar'; get = () => s.p[nn] / BAR; } else if (field === 'q') { label = nm + ' Q'; unit = H ? 'L/min' : 'Nl/min'; get = () => (s.pipeQ.get(key) ?? 0) * 60000 / (H ? 1 : RHO0); } else { label = nm + ' v'; unit = 'm/s'; get = () => s.pipeV.get(key) ?? 0; } }
  else { const e: any = s.el(key); if (!e) return false; const tg = e.tag;
    const m: Record<string, [string, string, () => number]> = {
      x: [tg + (e.rot ? ' angle' : ' stroke'), '%', () => Math.max(0, Math.min(1, e.state.x / e.state.L)) * 100], v: [tg + ' speed', e.rot ? 'rpm' : 'mm/s', () => e.rot ? e.state.v * 30 / Math.PI : e.state.v * 1000], F: [tg + (e.rot ? ' torque' : ' force'), e.rot ? 'N·m' : 'kN', () => e.rot ? e.state.F : e.state.F / 1000], L: [tg + (e.rot ? ' load torque' : ' load'), e.rot ? 'N·m' : 'kN', () => e.rot ? e.state.Fl : e.state.Fl / 1000],
      pos: [tg + ' position', 'box', () => e.state.pos], p: [tg + ' p', 'bar', () => (s.p[e.nodes[1] ?? e.nodes[0]] ?? 0) / BAR], q: [tg + ' Q', e.kind === 'pump' ? 'L/min' : 'Nl/min', () => (e.read?.(s)?.val ?? 0) * 60000],
      w: [tg + ' speed', 'rpm', () => e.state.w * 60 / (2 * Math.PI)], T: ['Oil temperature', '°C', () => s.thermal.T], nu: ['Oil viscosity', 'cSt', () => s.nu()],
      pp: [tg + ' p', 'bar', () => { const n0 = Object.values(e.el.ports)[0] as number; return (s.p[n0] ?? 0) / BAR; }] };
    const d = m[field]; if (!d) return false; [label, unit, get] = d; }
  const used = new Set(traces.list.map(t => t.color)); const color = COLORS.find(c => !used.has(c)) || COLORS[traces.list.length % COLORS.length];
  traces.list.push({ key: id, label, unit, color, pts: traces.t.map(() => NaN), get }); return true;
}
export function removeTrace(id: string) { traces.list = traces.list.filter(t => t.key !== id); simFrame.value++; }
export function tracesCsv() { const head = ['t (s)', ...traces.list.map(t => `${t.label} (${t.unit})`)]; const rows = traces.t.map((tt, i) => [tt.toFixed(4), ...traces.list.map(t => isFinite(t.pts[i]) ? t.pts[i].toPrecision(6) : '')].join(','));
  return [head.join(','), ...rows].join('\n'); }
// live parameters ("Keep these settings" writes them back to the parts)
export const liveChanged = new Map<string, Record<string, number>>();
export function setLive(key: string, prm: string, v: number) { const L = SIM?.live.get(key)?.[prm]; if (!L) return; L.set(v); const m = liveChanged.get(key) || {}; m[prm] = v; liveChanged.set(key, m); simFrame.value++; }

function loop(now: number) {
  const v = simView.value; if (!SIM || !v || !v.running) return;
  const wall = Math.min(0.05, (now - last) / 1000); last = now; const want = wall * v.speed; const t0 = SIM.t;
  drivesTick(want); try { SIM.run(want, 18); } catch (e: any) { runFailed(e); return; }
  if (SIM.halt && SIM.coreError) { coreHalted(); return; }
  SIM.alerts.forEach((tx, k) => { if (!alertLog.has(k)) alertLog.set(k, { t: SIM!.t, text: tx }); }); const got = SIM.t - t0; frames++; SIM.measure(); animT += wall * (S.prefs.value.sim?.speed ?? 100) / 100;
  sample();
  if (frames % 3 === 0 || got < want * 0.9) simView.value = { ...v, t: SIM.t, rtf: want > 0 ? Math.min(1, got / want) * v.speed : v.speed, warns: [...SIM.warn] };
  simFrame.value++;
  raf = requestAnimationFrame(loop);
}
/** 0.8 fix: a run that throws never freezes silently: an electric error stops the electric side, anything else pauses with the error in the notifications */
function runFailed(e: any) {
  const msg = String(e?.message || e); const v = simView.value; if (!SIM || !v) return;
  if (ELECSIM.running()) { try { ELECSIM.stop(); } catch { /* gone */ } simLog('Electric simulation stopped: ' + msg + '. The hydraulic / pneumatic run carries on, pumps at their set speed.', 'err'); raf = requestAnimationFrame(loop); return; }
  coreHalted(msg);
}
/** hydra-core stopped on an error: the run pauses at that time, with the reason in the notifications */
function coreHalted(why?: string) {
  const v = simView.value; if (!SIM || !v) return; const msg = why || SIM.coreError || 'unknown error';
  simView.value = { ...v, t: SIM.t, running: false, warns: [...SIM.warn] }; simLog('hydra-core stopped at ' + SIM.t.toFixed(2) + ' s (' + msg + '). The run is paused; reset it to start again from 0 s.', 'err'); simFrame.value++;
}
export function simClickValve(key: string, box: number) { const e = SIM?.el(key) as any; if (!e || e.kind !== 'valve') return; e.command(box, SIM!); simFrame.value++; }
export function simToggle(key: string) { const e = SIM?.el(key) as any; if (!e) return; if (e.kind === 'shutoff') { SIM!.toggle(key); simFrame.value++; } }
// pressure → colour (ISO-style: light blue at rest, through blue to red at the highest setting)
export function pColor(p: number, pmax: number) {
  const r = Math.max(0, Math.min(1, p / Math.max(pmax, 1e3)));
  if (p < 0) return '#7C3AED'; // vacuum
  const hue = 210 - 210 * r, light = 62 - 22 * Math.min(1, r * 3);
  return `hsl(${hue.toFixed(0)} ${(55 + 30 * r).toFixed(0)}% ${light.toFixed(0)}%)`;
}
export const BAR_ = BAR;
