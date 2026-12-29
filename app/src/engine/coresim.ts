// The fluid simulation of one sheet (hydraulic and pneumatic), whole machine (assemblies flattened), on hydra-core.
// hydra-core (the Rust engine, compiled to WebAssembly: crates/hydra-physics = part models and flow laws,
// crates/hydra-sim = variable-step BDF solver with events) advances time and owns every equation. This object is
// what the Circuit Designer, the Simulation tab, the PLC / electric links and the AI layer read: the part list
// (engine/parts.ts), node pressures, part states, line flows, alerts and the oil temperature. After every engine step
// pressures and part states are copied back; port flows, part capacities, storage rates and heat come from
// hydra-core's flows() call when the screen needs them. Valve clicks, live sliders, shut-off taps and PLC / electric
// solenoid outputs are passed to hydra-core. There is no other solver: if hydra-core cannot load or stops on an
// error, the run pauses with the message in the notifications (engine/run.ts).
import { applyLineNets, type LineNN } from '../neural/lines';
import * as S from '../store';
import { flatten, type Flat } from '../designer/asm';
import { driveMap, motorLoad, type PumpDrive } from '../designer/drives';
import type { Issue } from '../designer/model';
import { exportFlat, techSettings, type EngineSettings } from './export';
import { coreHandle } from './corehandle';
import { build, fmtP, BAR, PATM, RT, KAP, RHO0, type SimEl } from './parts';
export type { SimEl, Readout } from './parts';

type CoreApi = { version: string; create: (json: any) => any; vm?: (src: string, ext: [string, string][]) => any; plcCheck?: (src: string) => any };
let core: CoreApi | null = null; let loading: Promise<CoreApi | null> | null = null; let loadError = '';

/** the one simulation engine */
export const ENGINE_NAME = 'hydra-core';
/** true once the WebAssembly engine is ready to use */
export const coreReady = () => !!core;
export const coreError = () => loadError;
export const coreVersion = () => core?.version || '';
/** the loaded engine module (null until loadCore() finished) — the Structured Text PLC uses its VM */
export const coreApi = () => core;

function b64bytes(s: string) { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }

/** Load hydra-core once. The build puts the WebAssembly file into lib/hydra-core.js as base64, so this works from file:// too. */
export function loadCore(): Promise<CoreApi | null> {
  if (core) return Promise.resolve(core); if (loading) return loading;
  const w: any = globalThis as any;
  loading = (async () => {
    try {
      if (!w.HydraCore || !w.HYDRA_CORE_WASM_B64) throw new Error('lib/hydra-core.js is missing from this build');
      core = await w.HydraCore.load(b64bytes(w.HYDRA_CORE_WASM_B64)); coreHandle.core = core; return core;
    } catch (e: any) { loadError = String(e?.message || e); loading = null; return null; }
  })();
  return loading;
}
/** for tests: use an already loaded engine (Node) */
export function useCore(c: CoreApi) { core = c; coreHandle.core = c; }
coreHandle.load = loadCore;

export function engineSettings(so: any, o: { beta?: number; rho?: number; pilotAuto?: boolean }): EngineSettings {
  return { ...techSettings(so), beta: o.beta || 1.4e9, rho: o.rho || so.density || 870, pilotAuto: o.pilotAuto !== false, nu40: so.viscosity || 46, temp: so.temp ?? 40,
    tol: so.tol || 1e-6, hmax: Math.max(1e-5, (so.dt || 1) / 1000) };
}

/** a Web Worker, or anything that talks like one (tests use Node worker_threads) */
export type WorkerLike = { postMessage(m: any, t?: any[]): void; onmessage: ((ev: { data: any }) => void) | null; onerror?: ((e: any) => void) | null; terminate(): void };
/** how to start the engine worker; null when this page cannot start one */
export const workerStart: { make: (() => WorkerLike) | null } = { make: null };
{ const w: any = globalThis as any;
  if (typeof w.Worker === 'function' && typeof w.Blob === 'function' && w.URL?.createObjectURL)
    workerStart.make = () => { if (!w.HYDRA_CORE_WORKER_SRC) throw new Error('this build has no engine worker'); return new w.Worker(w.URL.createObjectURL(new w.Blob([w.HYDRA_CORE_WORKER_SRC], { type: 'text/javascript' }))); }; }

/** hydra-core running in a Web Worker. It answers like the in-page engine, except that run() only asks for time:
 *  the newest state (and flows) the worker sent back is what state() / flows() return. Valve clicks, live values and solenoids are posted in order. */
export class RemoteCore {
  last: any = null; lastFlows: any = null; error = ''; busy = false; owed = 0; ms = 0; version = ''; got = 0;
  onState: (() => void) | null = null; private id = 0;
  constructor(public w: WorkerLike) {
    w.onmessage = (ev) => { const m = ev.data || {};
      if (m.op === 'state') { this.last = m.state; if (m.flows) this.lastFlows = m.flows; this.got++; if (m.id === this.runId) { this.busy = false; this.ms = m.ms || 0; } this.onState?.(); }
      else if (m.op === 'error') { this.error = String(m.message || 'engine worker error'); this.busy = false; this.onState?.(); }
      else if (m.op === 'ready') { this.version = m.version; this.readyFn?.(); } };
    w.onerror = (e: any) => { this.error = 'engine worker stopped: ' + String(e?.message || e); this.busy = false; this.readyFn?.(); this.onState?.(); };
  }
  private readyFn: (() => void) | null = null; private runId = -1;
  /** start the worker's engine and load the circuit; resolves with the first state */
  start(wasm: Uint8Array, circuit: any): Promise<any> {
    return new Promise((res, rej) => {
      const tm = setTimeout(() => rej(new Error('the engine worker did not answer within 15 s')), 15000);
      this.readyFn = () => { this.readyFn = null; if (this.error) { clearTimeout(tm); rej(new Error(this.error)); return; }
        const id = ++this.id; const prev = this.onState;
        this.onState = () => { if (this.error) { clearTimeout(tm); this.onState = prev; rej(new Error(this.error)); } else if (this.last) { clearTimeout(tm); this.onState = prev; res(this.last); } };
        this.w.postMessage({ op: 'create', circuit, id }); };
      const copy = wasm.slice().buffer; this.w.postMessage({ op: 'init', wasm: copy }, [copy]);
    });
  }
  /** ask for `dt` more seconds; while a run is out, the time is added to the next one */
  request(dt: number) { if (!(dt > 0)) return; this.owed += dt; if (this.busy || this.error) return; const d = Math.min(this.owed, 0.25); this.owed -= d; this.busy = true; this.runId = ++this.id; this.w.postMessage({ op: 'run', dt: d, id: this.runId }); }
  // the in-page engine's calls
  run(dt: number) { this.request(dt); return this.last; }
  state() { return this.last; }
  flows() { return this.lastFlows; }
  command(key: string, pos: number) { this.w.postMessage({ op: 'command', key, pos, id: ++this.id }); }
  toggle(key: string) { this.w.postMessage({ op: 'toggle', key, id: ++this.id }); }
  setLive(key: string, name: string, v: number) { this.w.postMessage({ op: 'live', key, name, v, id: ++this.id }); }
  setSol(key: string, on: boolean, a: boolean, b: boolean) { this.w.postMessage({ op: 'sol', key, on, a, b, id: ++this.id }); }
  destroy() { try { this.w.postMessage({ op: 'destroy' }); } catch { /* gone */ } try { this.w.terminate(); } catch { /* gone */ } }
}

type SimOpts = { dt?: number; beta?: number; rho?: number; pilotAuto?: boolean };

export class Sim {
  engine = ENGINE_NAME;
  f: Flat; n: number; p: Float64Array; hyd: boolean[]; els: SimEl[] = []; t = 0; issues: Issue[] = [];
  /** the time step the PLC / electric links run in (hydra-core stops exactly at each of their scans) and that readouts use */
  dt: number;
  /** each node's capacity (base volume + part chambers), as hydra-core reports it with its flows */
  C: Float64Array;
  /** 0.8: the prime mover of each hydraulic pump (designer/drives.ts) */
  drives: Map<string, PumpDrive> = new Map();
  // the PLC / electric links run in lock-step with the engine (a hook after every step); halt stops run() at a breakpoint or an error
  hooks: ((s: Sim) => void)[] = []; halt = false;
  /** 0.8 neural networks on the lines (display only; see neural/) */
  nnLines: LineNN | null = null;
  /** solver work counters read by the health network (hydra-core reports its own in coreStats) */
  work = { iters: 0, capped: 0, halves: 0 };
  // oil viscosity: ν(T) from the grade (ν at 40 °C)
  nu40 = 46; vf = 1; nu() { return this.nu40 * Math.exp(-0.0336 * (this.thermal.T - 40)); }
  live = new Map<string, any>(); // per-element live parameters (sliders while running)
  alerts = new Map<string, string>(); pipeQ = new Map<string, number>(); qShow = new Map<string, number>(); tMeas = 0; aSince = new Map<string, number>(); aSeen = new Map<string, number>(); aText = new Map<string, string>(); peakSeen = new Map<string, number>();
  /** oil temperature (hydra-core's thermal model of the tank) and the heat generated in the last step (W) */
  thermal = { T: (S.settings.value.solver as any).temp ?? 40, Tamb: 25, Q: 0, init: false };
  beta: number; rho: number; pilotAuto: boolean; maxP = 10 * BAR; warn = new Set<string>(); steps = 0; sheet: string; pmaxSeen = 0;
  core: any; coreStats: any = null; coreError = '';
  /** hydra-core's full state (keys, tags, part states, issues) at the current time. 0.8 speed: steps send a compact state
   *  (applyLite), so the full one is fetched only when something reads this */
  private cs: any = null; private csVer = -1;
  get coreState(): any { if (this.csVer !== this.ver && !this.remote && this.core && typeof this.core.state === 'function') { try { this.cs = this.core.state(); } catch { /* keep the last */ } this.csVer = this.ver; } return this.cs; }
  set coreState(v: any) { this.cs = v; this.csVer = this.ver; }
  private solSeen = new Map<string, string>(); private byKey = new Map<string, any>();
  /** set while the engine runs in a Web Worker (Settings › Solver & fluid › background thread) */
  remote: RemoteCore | null = null; remotePending = false; private flat: any;
  /** hydra-core's parts in its own order: key and nodes (the order of its port flows) */
  private lay: { key: string; kind: string; nodes: number[] }[] = []; private q = new Map<string, number[]>(); private caps = new Map<string, [number, number][]>();
  private sto: Float64Array; private ver = 0; private flowsVer = -1; private syncVer = -1;
  constructor(p: any, sheetId: string, o: SimOpts = {}, so: any = {}) {
    if (!core) throw new Error('the hydra-core engine is not loaded');
    this.sheet = sheetId; this.f = flatten(p, sheetId); this.n = this.f.n; this.issues = [...this.f.issues];
    // 0.8: pumps need a prime mover; a pump / motor with nothing driving its shaft is a hydraulic motor; a hydraulic motor's
    // screw or winch load becomes its load torque and inertia (hydra-core reads these values)
    try { this.drives = driveMap(p, this.f); } catch (err: any) { this.drives = new Map(); this.issues.push({ level: 'warn', text: 'Prime movers not read: ' + (err?.message || err) }); }
    this.f.els.forEach(e => { const x: any = e; if (e.g.cls === 'pumpmotor' && e.medium !== 'pneumatic' && !this.drives.get(e.key)?.drive) x.simCls = 'motor';
      if ((x.simCls || e.g.cls) === 'motor' && e.medium !== 'pneumatic') { const ld = motorLoad(e.values || {}); if (ld) e.values = { ...e.values, torque: ld.torque, inertia: ld.inertia }; } });
    this.nu40 = (S.settings.value.solver as any).viscosity || 46;
    this.p = new Float64Array(this.n); this.C = new Float64Array(this.n); this.sto = new Float64Array(this.n);
    this.hyd = this.f.medium.map(m => m !== 'pneumatic'); this.beta = o.beta || 1.4e9; this.rho = o.rho || 870; this.pilotAuto = o.pilotAuto !== false;
    this.dt = o.dt || (this.n > 80 ? 1e-3 : 5e-4);
    this.f.els.forEach(e => { try { const se = build(this, e); if (se) this.els.push(...(Array.isArray(se) ? se : [se])); } catch (err: any) { this.issues.push({ level: 'warn', text: `${e.tag}: not shown (${err?.message || err})` }); } });
    const sets = this.f.els.map(e => (['pressure', 'source', 'frl'].includes(e.g.cls) ? e.values.set ?? e.values.p : e.g.cls === 'pump' ? (e.values.pc || e.values.pmax || null) : null)).filter((x: any) => typeof x === 'number' && x > 0) as number[];
    this.maxP = Math.max(...sets, this.hyd.some(Boolean) ? 50 * BAR : 6 * BAR);
    // hydra-core: the circuit, its parts' layout and what it says about them
    this.flat = exportFlat(this.f, engineSettings(so, o)); this.core = core.create(this.flat);
    this.lay = this.core.layout().els || [];
    const mine = new Map(this.els.map(e => [e.key, e] as [string, SimEl])); const byFlat = new Map(this.f.els.map(e => [e.key, e]));
    for (const c of this.lay) { const se = mine.get(c.key);
      if (se) { se.nodes = c.nodes; continue; }
      // a part only hydra-core has (the tank line of a lone pump suction, the vent of an open exhaust …)
      const fe = byFlat.get(c.key.includes(':') && !/^(gnd|vent):/.test(c.key) ? c.key.slice(0, c.key.lastIndexOf(':')) : c.key);
      const ne: SimEl = { key: c.key, tag: fe?.tag || c.key.split(':').slice(2).join(':') || c.key, nodes: c.nodes, kind: c.kind, ...(fe && !/^(gnd|vent):/.test(c.key) ? { el: fe } : {}) };
      this.els.push(ne); mine.set(c.key, ne); }
    const known = new Set(this.lay.map(c => c.key)); this.els.forEach(e => { if (!known.has(e.key)) e.nodes = []; }); // shown only: no flows of its own
    const self = this;
    for (const e of this.els as any[]) {
      if (e.kind === 'valve' && typeof e.command === 'function') { const own = e.command;
        e.command = (box: number) => { own(box); try { self.core.command(e.key, box); } catch (err: any) { self.fail(err); } self.pull(); }; }
      if (typeof e.read === 'function') { const r = e.read; e.read = (ss: Sim) => { self.fresh(); return r(ss); }; }
    }
    this.live.forEach((prm: any, key: string) => Object.keys(prm || {}).forEach(nm => { const L = prm[nm]; if (!L || typeof L.set !== 'function') return; const os = L.set.bind(L);
      L.set = (v: number) => { os(v); try { self.core.setLive(key, nm, v); } catch { /* the part has no live value of that name in hydra-core */ } self.ver++; }; }));
    this.pull();
    // hydra-core's notes on the parts (simulated as a plain connection, no simulation model, not simulated …)
    const seen = new Set(this.issues.map(i => i.text));
    ((this.coreState?.issues || []) as string[]).forEach(x => { const k = x.indexOf(':'); const level = x.slice(0, k), text = x.slice(k + 1); if (!seen.has(text)) { seen.add(text); this.issues.push({ level: (level === 'warn' || level === 'err' ? level : 'info') as any, text } as any); } });
  }
  private fail(err: any) { this.coreError = String(err?.message || err); this.halt = true; this.warn.add('hydra-core: ' + this.coreError); }
  /** copy hydra-core's state into the objects the screen reads */
  apply(st: any) {
    if (!st) return; this.ver++; this.coreState = st; this.t = st.t;
    const p = st.p as number[]; for (let i = 0; i < this.n && i < p.length; i++) { this.p[i] = p[i]; if (p[i] > this.pmaxSeen) this.pmaxSeen = p[i]; }
    if (typeof st.T === 'number') this.thermal.T = st.T;
    (st.els || []).forEach((x: any) => this.byKey.set(x.key, x));
    for (const e of this.els as any[]) {
      const c = this.byKey.get(e.key); const cs = c?.state; if (!cs || typeof cs !== 'object') continue;
      if (e.state && typeof e.state === 'object') for (const k of Object.keys(cs)) { const v = cs[k]; if (k in e.state && typeof e.state[k] === typeof v) e.state[k] = v; }
    }
    (st.warns || []).forEach((w: string) => this.warn.add(w)); this.coreNw = (st.warns || []).length; if (st.error) this.fail(st.error);
    if (st.stats) this.coreStats = st.stats;
  }
  /** 0.8 speed: hydra-core's compact state after a step (runLite: part states by layout order, new warnings only) —
   *  the same numbers apply() copies, without the keys, tags and issues the full state repeats every step */
  private coreNw = 0; private liteMap: [any, number][] | null = null; private stale = false;
  applyLite(st: any) {
    if (!st) return; this.ver++; this.t = st.t;
    const p = st.p as number[]; for (let i = 0; i < this.n && i < p.length; i++) { this.p[i] = p[i]; if (p[i] > this.pmaxSeen) this.pmaxSeen = p[i]; }
    if (typeof st.T === 'number') this.thermal.T = st.T;
    if (!this.liteMap) { const at = new Map(this.lay.map((c, i) => [c.key, i] as [string, number])); this.liteMap = []; for (const e of this.els as any[]) { const i = at.get(e.key); if (i != null && e.state && typeof e.state === 'object') this.liteMap.push([e, i]); } }
    const ss = st.s as any[];
    for (const [e, i] of this.liteMap) { const cs = ss[i]; if (!cs || typeof cs !== 'object') continue; const es = e.state; for (const k in cs) { const v = cs[k]; if (k in es && typeof es[k] === typeof v) es[k] = v; } }
    const w = st.w as string[]; if (w && w.length) w.forEach(x => this.warn.add(x)); if (typeof st.nw === 'number') this.coreNw = st.nw; if (st.error) this.fail(st.error);
    if (st.stats) this.coreStats = st.stats;
  }
  pull() { try { this.apply(this.core.state()); } catch (err: any) { this.fail(err); } }
  /** hydra-core's port flows, capacities, storage rates and heat at the current state (fetched once per state) */
  private flowsNow() {
    if (this.flowsVer === this.ver) return; this.flowsVer = this.ver;
    let fl: any = null; try { fl = this.remote ? this.remote.flows() : this.core.flows(); } catch (err: any) { this.fail(err); }
    if (!fl) return;
    this.q.clear(); this.caps.clear(); (fl.q || []).forEach((qa: number[], i: number) => { const c = this.lay[i]; if (c) this.q.set(c.key, qa); });
    (fl.c || []).forEach((ca: [number, number][], i: number) => { const c = this.lay[i]; if (c && ca.length) this.caps.set(c.key, ca); });
    for (let i = 0; i < this.n; i++) { this.C[i] = fl.C?.[i] ?? 0; this.sto[i] = fl.sto?.[i] ?? 0; }
    this.thermal.Q = +fl.heat || 0;
  }
  /** the flow part `key` sends into each of its nodes (same order as its `nodes`; + = into the node), from hydra-core */
  qOf(key: string): number[] | null { this.flowsNow(); return this.q.get(key) || null; }
  /** the net flow part `key` sends into node `nn` (m³/s oil, kg/s air; negative = it takes from the node) */
  qIn(key: string, nn: number) { if (nn < 0) return 0; const q = this.qOf(key); if (!q) return 0; const e = this.el(key); if (!e) return 0; let s = 0; e.nodes.forEach((x, i) => { if (x === nn) s += q[i] || 0; }); return s; }
  /** the capacity part `key` adds at its nodes ([node, C] pairs; chambers, accumulators, receivers) */
  capOf(key: string) { this.flowsNow(); return this.caps.get(key) || null; }
  /** readouts worked out from hydra-core's numbers, once per state */
  fresh() { if (this.syncVer === this.ver) return; this.syncVer = this.ver; this.flowsNow(); for (const e of this.els) if (e.sync) { try { e.sync(this); } catch { /* readout only */ } } }
  /** PLC and electric outputs write sol.on / sol.a / sol.b on the valve objects; pass changes to hydra-core */
  private pushSol() {
    for (const e of this.els as any[]) { if (e.kind !== 'valve' || !e.sol) continue; const k = `${+!!e.sol.on}${+!!e.sol.a}${+!!e.sol.b}`; if (this.solSeen.get(e.key) === k) continue;
      this.solSeen.set(e.key, k); try { this.core.setSol(e.key, !!e.sol.on, !!e.sol.a, !!e.sol.b); } catch (err: any) { this.fail(err); } }
  }
  /** move this run's engine into a Web Worker before the first step. Until the worker answers, run() waits at t = 0;
   *  if the worker cannot start, the run carries on in the page and `why` says what happened. */
  goRemote(make: () => WorkerLike, onState?: () => void): Promise<{ ok: boolean; why: string }> {
    const w: any = globalThis as any;
    if (this.t > 0 || this.hooks.length) return Promise.resolve({ ok: false, why: 'the run had already started or has a PLC or electric link' });
    let wasm: Uint8Array; try { wasm = w.HYDRA_CORE_WASM_BYTES || b64bytes(w.HYDRA_CORE_WASM_B64); } catch (e: any) { return Promise.resolve({ ok: false, why: String(e?.message || e) }); }
    let rc: RemoteCore; try { rc = new RemoteCore(make()); } catch (e: any) { return Promise.resolve({ ok: false, why: String(e?.message || e) }); }
    this.remotePending = true;
    return rc.start(wasm, this.flat).then(st => {
      this.remotePending = false; if (this.t > 0 || this.hooks.length) { rc.destroy(); return { ok: false, why: 'the run moved on before the worker was ready' }; }
      const local = this.core; this.core = rc; this.remote = rc; this.solSeen.clear(); try { local.destroy(); } catch { /* already gone */ }
      rc.onState = () => { if (rc.error) this.fail(rc.error); onState?.(); }; this.apply(st); return { ok: true, why: '' };
    }, (e: any) => { this.remotePending = false; rc.destroy(); return { ok: false, why: String(e?.message || e) }; });
  }
  toggle(key: string) { try { this.core.toggle(key); } catch (err: any) { this.fail(err); } this.pull(); }
  step() { this.run(this.dt, 1e9); }
  /** advance by `seconds`; with PLC or electric hooks attached it stops every `dt` (and exactly at each scan a hook asks for) so they run in step */
  run(seconds: number, budgetMs = 14) {
    if (this.remotePending) return 0; // the worker is still loading: wait at t = 0
    if (this.remote) { // background thread: take the newest state, ask for the next piece of time
      if (this.hooks.length) { this.fail('a PLC or electric link needs the engine in the page: stop the simulation and start it again'); return 0; }
      this.pushSol(); const before = this.t; this.apply(this.remote.state()); if (this.remote.error) { this.fail(this.remote.error); return 0; }
      this.remote.request(seconds); if (this.t > before) { this.steps++; return 1; } return 0; }
    const t0 = performance.now(); const end = this.t + seconds; let k = 0;
    while (this.t < end - 1e-12 && !this.halt) {
      // with hooks (the PLC link) run in dt pieces, and stop exactly at the next scan time a hook asks for,
      // so every scan runs at its own time (hooks without nextAt run after each piece)
      let h = this.hooks.length ? this.dt : Math.min(0.02, end - this.t);
      for (const f of this.hooks as any[]) { const na = typeof f.nextAt === 'function' ? +f.nextAt() : NaN; if (na > this.t + 1e-9 && na - this.t < h) h = na - this.t; }
      this.pushSol(); let st: any; const lite = typeof this.core.runLite === 'function'; const hs = Math.min(h, end - this.t);
      // 0.8 speed: a piece after which no hook acts needs no state (hooks marked onlyAt act only at their nextAt time, the
      // PLC scan); the state is fetched again before anything reads it (the next acting piece, or the end of this call)
      const quiet = lite && this.hooks.length > 0 && (this.hooks as any[]).every(f => f.onlyAt && typeof f.nextAt === 'function' && +f.nextAt() > this.t + hs + 1e-9);
      try { st = lite ? this.core.runLite(hs, this.coreNw, false, quiet) : this.core.run(hs); } catch (err: any) { this.fail(err); break; }
      const before = this.t; if (lite) { if (st?.q) { this.t = st.t; (st.w || []).forEach((x: string) => this.warn.add(x)); if (typeof st.nw === 'number') this.coreNw = st.nw; if (st.error) this.fail(st.error); this.stale = true; } else { this.applyLite(st); this.stale = false; } } else this.apply(st); this.steps++; k++;
      if (this.t <= before + 1e-15 && !this.halt) { this.fail('time did not advance'); break; }
      for (const f of this.hooks) f(this);
      if ((k & 7) === 0 && performance.now() - t0 > budgetMs) break;
    }
    if (this.stale) { this.stale = false; try { if (typeof this.core.stateLite === 'function') this.applyLite(this.core.stateLite(this.coreNw, false)); else this.apply(this.core.state()); } catch (err: any) { this.fail(err); } }
    return k;
  }
  destroy() { try { this.core.destroy(); } catch { /* already gone */ } }
  private elIdx: Map<string, SimEl> | null = null; private elIdxN = -1;
  /** the part `key` (0.8 speed: by a map, not a search of every part, which the canvas and measure() ask per part and frame) */
  el(key: string) { if (!this.elIdx || this.elIdxN !== this.els.length) { this.elIdx = new Map(); for (let i = this.els.length - 1; i >= 0; i--) this.elIdx.set(this.els[i].key, this.els[i]); this.elIdxN = this.els.length; } return this.elIdx.get(key); }
  pressureAt(elKey: string, port: string) { const n = this.f.portNode.get(elKey + ':' + port); return n == null ? null : this.p[n]; }
  /** rate at which each net stores oil (air), C·dp/dt: its net inflow through hydra-core's cavitation gate */
  storageRate(): Float64Array { this.flowsNow(); return Float64Array.from(this.sto); }

  // flow in every line (tree solution from hydra-core's flows at the ports; lines inside a closed loop: the loop's exact balance) + limit checks
  pipeV = new Map<string, number>(); nodeClass: string[] = [];
  /** line → direction it shows now (+1 / −1; absent: nothing shown), for the on / off hysteresis */
  lineOn = new Map<string, number>();
  /** per line: its real flow and the activity on its two sides averaged over LINE_AVG (A2: over LINE_AVG2), when real flow last went through it each
   *  way, when its state last changed (tc), the last gap in the real flow while it showed (gap), the times its average turned round (flips) */
  lineSt = new Map<string, { A: number; A2: number; nA: number; fA: number; actP: number; actN: number; tc: number; gap: number; res: number; last: number; quiet: boolean; sA: number; flips: number[] }>();
  /** node pressures low-passed (P_SHOW_TAU) for the line colours */
  pShow = new Float64Array(0);
  measure() {
    this.fresh();
    const f = this.f, P = this.p;
    // 0.8 speed: the line graph, its leaf-to-root walk and each part's port ends are fixed for a run (built once, plan())
    const mp = this.mPlan || (this.mPlan = this.plan()); const adj = mp.adj;
    const byEN = new Map<string, number>();
    for (const e of this.els) { if (!e.el) continue; const qa = this.q.get(e.key); if (!qa) continue; const ks = mp.enKey(e); e.nodes.forEach((x, a) => { if (x < 0) return; const k = ks[a]; byEN.set(k, (byEN.get(k) || 0) + (qa[a] || 0)); }); }
    const inj = new Map<string, number>();
    for (const [enk, cnt, raw] of mp.portEnds) { const q = (byEN.get(enk) || 0) / cnt; inj.set(raw, (inj.get(raw) || 0) + q); }
    // what the parts themselves send into each line end (their port flows, plus the oil going into their own chambers:
    // accumulators, cylinder chambers, receivers), before the oil compressed in the lines is spread over the line ends
    const real = new Map(inj); this.balance(inj, adj, real);
    // per net: how much the parts on it move in all (Σ |real flow| over its line ends)
    const act = new Map<string, number>(); const actTot = new Float64Array(this.n);
    adj.forEach((_, v) => { const a = Math.abs(real.get(v) || 0); act.set(v, a); const nn = this.vNode.get(v); if (nn != null) actTot[nn] += a; });
    const deg0 = mp.deg0;
    this.pipeQ.clear(); const realQ = new Map<string, [number, number]>(); const loopFar = new Map<string, number>(); // line → [real flow from its far side, what the parts on the near side move]
    for (const [v, key, u, sg] of mp.walk) { const qv = inj.get(v) || 0; const rv = real.get(v) || 0, av = act.get(v) || 0;
      if (!key.startsWith('L')) { this.pipeQ.set(key, sg * qv); realQ.set(key, [sg * rv, av]); }
      inj.set(u, (inj.get(u) || 0) + qv); real.set(u, (real.get(u) || 0) + rv); act.set(u, (act.get(u) || 0) + av); }
    // Dec 28 (evening) fix: lines inside a closed loop (a ring main, two lines between the same points, a triangle of tees)
    // used to stay unknown and showed nothing while the lines around them did. What the walk could not reach is solved
    // exactly: the flow balance at every point of the loop, the flow splitting between parallel lines as their laminar
    // conductance (∝ d⁴ / L). The real path flow splits the same way; a loop line counts as on an open path when real flow
    // goes through it.
    for (const lp of mp.loops) {
      const n = lp.verts.length; const dv = new Float64Array(n), dr = new Float64Array(n);
      lp.verts.forEach((v, i) => { dv[i] = inj.get(v) || 0; dr[i] = real.get(v) || 0; });
      { let P = 0, N = 0; dr.forEach(x => { if (x > 0) P += x; else N -= x; }); // real flow without the lines' own compression: what one side sends the other takes
        if (P > N && P > 0) { const k = N / P; dr.forEach((x, i) => { if (x > 0) dr[i] = x * k; }); } else if (N > P && N > 0) { const k = P / N; dr.forEach((x, i) => { if (x < 0) dr[i] = x * k; }); } }
      const pot = (d: Float64Array) => { const ph = new Float64Array(n); for (let i = 0; i < n - 1; i++) { const r = lp.inv[i]; let a = 0; for (let j = 0; j < n - 1; j++) a += r[j] * d[j]; ph[i] = a; } return ph; };
      const ph = pot(dv), pr = pot(dr);
      for (const [key, i, j, w] of lp.edges) { if (key.startsWith('L')) continue; const rq = w * (pr[i] - pr[j]); this.pipeQ.set(key, w * (ph[i] - ph[j])); realQ.set(key, [rq, Math.abs(rq)]); }
      // the far side of a loop line is the same loop: what goes through it is taken on the other side
      for (const [key] of lp.edges) { const r = realQ.get(key); if (r) loopFar.set(key, r[1]); }
    }
    // display: flows shown on lines are low-passed (≈50 ms). Dec 28 fix: a line shows flow (arrows, L/min) only when it lies
    // on an open path: the parts on one side of it send real flow (port flows, their own chambers; not oil compressed in the
    // lines) and the parts on the other side take it, above a clear threshold with hysteresis (on above FLOW_ON, off below
    // FLOW_OFF), so a line to a closed port, a leak of a closed spool or the compression of a dead-end line shows nothing.
    // Dec 28 (evening) fix, "flow arrows go into wrong lines and still jitter": that decision used the flow of the moment.
    // Where the physics really pulses (a counterbalance or pilot check chattering at 20–30 Hz on the press machine's
    // descent, a relief valve hunting) the real flow drops to zero and back every few frames, so whole chains of lines
    // blinked on and off and lines with a small average flow showed arrows turning round many times a second (press
    // machine: about 3 900 on/off changes and 130 reversals in 11 s). The decision now uses the flow averaged over 0.12 s
    // (and the parts' activity on both sides, averaged the same way), and the arrow points the way that average goes. A
    // line turns off as soon as no real flow has gone through it for 0.04 s, or 0.2 s when its flow pulses (a gap bridged,
    // so a chattering valve does not blink the arrows); any other change waits until the line has kept its state 0.15 s;
    // a small flow that swings both ways is shown by its 0.4 s average. Lines inside closed loops: solved above.
    { const dtm = Math.max(0, this.t - this.tMeas); this.tMeas = this.t; const al = dtm > 0 ? 1 - Math.exp(-dtm / 0.05) : 1, ad = dtm > 0 ? 1 - Math.exp(-dtm / LINE_AVG) : 1, ad2 = dtm > 0 ? 1 - Math.exp(-dtm / LINE_AVG2) : 1;
      const nq = new Map<string, number>(); const smM = new Map<string, number>();
      this.pipeQ.forEach((qv, key) => { const nn = f.pipeNode.get(key)!; const prev = this.qShow.get(key); const sm = prev == null ? qv : prev + al * (qv - prev); this.qShow.set(key, sm); smM.set(key, sm);
        const H = this.hyd[nn]; const u = H ? 1 / 60000 : RHO0 / 60000; const on = this.lineOn.get(key) || 0;
        const [rq, near] = realQ.get(key) || [0, 0]; const lf = loopFar.get(key); const far = lf != null ? lf : actTot[nn] - near;
        let L = this.lineSt.get(key); if (!L) { L = { A: rq, A2: rq, nA: near, fA: far, actP: -1e9, actN: -1e9, tc: -1e9, gap: -1e9, res: -1e9, last: 0, quiet: true, sA: 0, flips: [] }; this.lineSt.set(key, L); }
        else if (dtm > 0) { L.A += ad * (rq - L.A); L.A2 += ad2 * (rq - L.A2); L.nA += ad * (near - L.nA); L.fA += ad * (far - L.fA); }
        // the times the averaged flow turned round (counted when it is clear of zero)
        if (Math.abs(L.A) >= FLOW_OFF * u) { const sg = Math.sign(L.A); if (L.sA && sg !== L.sA) { L.flips.push(this.t); if (L.flips.length > 3) L.flips.shift(); } L.sA = sg; }
        // when real flow last went through the line, each way
        const lo = FLOW_OFF * u; if (Math.abs(rq) >= lo && near >= lo && far >= lo) { if (rq > 0) L.actP = this.t; else L.actN = this.t; }
        // a line whose flow came back after a gap within the last second pulses: its gaps (up to QUIET_OFF) are bridged; a
        // line whose flow ran without gaps and now stops turns off within QUIET_FAST
        const lim = this.t - L.res <= 1 ? QUIET_OFF : QUIET_FAST;
        const recent = (dir: number) => this.t - (dir > 0 ? L!.actP : L!.actN) <= lim + 1e-9; const held = this.t - L.tc >= DWELL - 1e-9;
        const thr = (on ? FLOW_OFF : FLOW_ON) * u; const dA = Math.sign(L.A), d2 = Math.sign(L.A2);
        let d = on, quiet = false;
        if (on && !recent(on)) { d = 0; quiet = true; } // the flow stopped (or turned round): off at once
        else if (held) {
          const ok = Math.abs(L.A) >= thr && L.nA >= thr && L.fA >= thr && Math.abs(sm) >= FLOW_OFF * u && recent(dA);
          // a small flow that swings both ways (its average turned round twice within the last second, and it is under 5 % of
          // what the parts on the line's two sides move) is shown by its slow (0.4 s) average alone: an arrow only while that
          // average is above the on threshold and 1 % of what the two sides move (off again below 60 % of that) and the 0.12 s
          // average and the flow of the last 0.2 s go the same way
          const swings = L.flips.length >= 2 && this.t - L.flips[L.flips.length - 2] <= 1 && Math.abs(L.A) < 0.05 * (L.nA + L.fA);
          if (swings) { const ts = (on ? FLOW_OFF / FLOW_ON : 1) * Math.max(FLOW_ON * u, 0.01 * (L.nA + L.fA));
            d = Math.abs(L.A2) >= ts && dA === d2 && recent(d2) ? d2 : 0; }
          else if (!ok) { if (!on || dA === on || Math.abs(L.A) < thr) d = 0; }
          else if (!on) d = dA;
          else if (dA !== on && Math.abs(L.A) >= FLOW_ON * u) d = dA;
        }
        if (d !== on) { L.tc = this.t; L.gap = this.t; if (on) L.last = on; L.quiet = quiet; if (d) this.lineOn.set(key, d); else this.lineOn.delete(key); }
        else if (d) { if (!(Math.sign(rq) === d && Math.abs(rq) >= lo && near >= lo && far >= lo)) L.gap = this.t; // a gap in the real flow of a line that shows (pulsing flow)
          else if (L.gap > L.res && L.gap > L.tc) L.res = this.t; } // … and the flow back after it
        // the value shown keeps the arrow's direction (the 50 ms average, or the 0.12 s one while the 50 ms one still points back)
        nq.set(key, d ? (Math.sign(sm) === d ? sm : d * Math.max(Math.abs(L.A), FLOW_OFF * u)) : 0); });
      // 0.8 neural networks on the lines (Settings › Solver & fluid › Neural networks): display only; they never show a
      // line the rule above hides
      if (this.nnLines) applyLineNets(this, this.pipeQ, smM, nq, dtm, deg0);
      // pressures for the line colours, low-passed (P_SHOW_TAU) so a pulsing pressure does not flicker the colours
      const ap = dtm > 0 ? 1 - Math.exp(-dtm / P_SHOW_TAU) : 1; if (this.pShow.length !== this.n) this.pShow = Float64Array.from(P); else for (let i = 0; i < this.n; i++) this.pShow[i] += ap * (P[i] - this.pShow[i]);
      this.pipeQ = nq; }
    // limit checks
    const raw = new Map<string, string>(); if (!this.nodeClass.length) { this.nodeClass = Array(this.n).fill('pressure'); f.els.forEach(e => Object.entries(e.ports).forEach(([k, n]) => { const r = e.g.ports.find(x => x.key === k)?.role; if (r === 'suction') this.nodeClass[n] = 'suction'; else if ((r === 'return' || e.g.cls === 'tank') && this.nodeClass[n] !== 'suction') this.nodeClass[n] = 'return'; })); }
    const lim: Record<string, number> = { pressure: 5, return: 3, suction: 1.2 };
    this.pipeV.clear(); f.pipeEnds.forEach((_, key) => { const qq = this.pipeQ.get(key); const nn = f.pipeNode.get(key)!; if (qq == null) return; const A = f.pipeArea.get(key) || 1e-4; const vol = this.hyd[nn] ? qq : qq / ((P[nn] + PATM) / RT); const vel = Math.abs(vol) / A; this.pipeV.set(key, vel);
      if (this.hyd[nn] && vel > lim[this.nodeClass[nn]]) raw.set(key, `Line ${f.labels[nn].slice(0, 2).join(' – ')}: ${vel.toFixed(1)} m/s — above ${lim[this.nodeClass[nn]]} m/s for a ${this.nodeClass[nn]} line (increase the line size)`); });
    f.els.forEach(e => { const pr = e.values?.prated; if (typeof pr === 'number' && pr > 0) { let mx = 0; Object.values(e.ports).forEach(n => { mx = Math.max(mx, P[n]); }); const se: any = this.el(e.key); if (se?.state?.pk) mx = Math.max(mx, se.state.pc || 0); if (mx > pr) raw.set(e.key, `${e.tag}: ${fmtP(mx)} — above its rated ${fmtP(pr)}`); }
      if (e.g.cls === 'pump' && this.hyd[Object.values(e.ports)[0] ?? 0]) { const sn = e.ports['S'] ?? e.ports['S1']; if (sn != null && P[sn] < -0.3 * BAR) raw.set(e.key, `${e.tag}: suction ${fmtP(P[sn])} — cavitation risk (suction line too small or too long)`); }
      if (e.g.cls === 'gauge') { const se: any = this.el(e.key); const r = se?.read?.(this); if (r?.on) raw.set(e.key, `${e.tag}: over its range`); } });
      // warnings must persist 0.1 s before they show and stay away 0.2 s before they clear (no blinking)
    raw.forEach((tx, k) => { if (!this.aSince.has(k)) this.aSince.set(k, this.t); this.aSeen.set(k, this.t); this.aText.set(k, tx); });
    this.alerts.clear(); this.aSince.forEach((t0, k) => { const seen = this.aSeen.get(k) ?? -1; if (!raw.has(k) && this.t - seen > 0.2) { this.aSince.delete(k); this.aSeen.delete(k); return; } if (this.t - t0 >= 0.1) this.alerts.set(k, this.aText.get(k)!); });
  }
  /** 0.8 speed: what measure() needs of the circuit's structure, built once per run: the line graph (line ends and the
   *  zero-length assembly links), its tree walk from the leaves (the same order the walk took every frame before), each
   *  part's port ends, and the line ends of every net (balance) */
  private mPlan: { adj: Map<string, [string, string, number][]>; walk: [string, string, string, number][]; deg0: Map<string, number>; portEnds: [string, number, string][]; enKey: (e: SimEl) => string[]; verts: string[]; loops: { verts: string[]; edges: [string, number, number, number][]; inv: Float64Array[] }[] } | null = null;
  private plan() {
    const f = this.f; const adj = new Map<string, [string, string, number][]>(); const addE = (key: string, a: string, b: string) => { if (!adj.has(a)) adj.set(a, []); if (!adj.has(b)) adj.set(b, []); adj.get(a)!.push([key, b, 1]); adj.get(b)!.push([key, a, -1]); };
    f.pipeEnds.forEach(([a, b], key) => addE(key, a, b)); f.links.forEach(([a, b], i) => addE('L' + i, a, b));
    const deg = new Map<string, number>(); adj.forEach((l, v) => deg.set(v, l.length)); const deg0 = new Map(deg); const done = new Set<string>(); const q: string[] = []; deg.forEach((d, v) => { if (d === 1) q.push(v); });
    const walk: [string, string, string, number][] = [];
    while (q.length) { const v = q.pop()!; if ((deg.get(v) || 0) !== 1) continue; const ed = adj.get(v)!.find(x => !done.has(x[0])); if (!ed) continue; const [key, u, sg] = ed; done.add(key); walk.push([v, key, u, sg]);
      deg.set(v, 0); deg.set(u, (deg.get(u) || 1) - 1); if (deg.get(u) === 1) q.push(u); }
    // what the walk could not reach lies in closed loops: per loop, its points, lines (key, ends, laminar conductance) and the
    // inverse of its balance matrix (the last point is the reference), built once
    const loops: { verts: string[]; edges: [string, number, number, number][]; inv: Float64Array[] }[] = [];
    { const rest: [string, string, string][] = []; f.pipeEnds.forEach(([a, b], key) => { if (!done.has(key)) rest.push([key, a, b]); }); f.links.forEach(([a, b], i) => { if (!done.has('L' + i)) rest.push(['L' + i, a, b]); });
      if (rest.length) {
        const par = new Map<string, string>(); const find = (x: string): string => { while (par.get(x) !== x) { const y = par.get(par.get(x)!)!; par.set(x, y); x = y; } return x; };
        rest.forEach(([, a, b]) => { if (!par.has(a)) par.set(a, a); if (!par.has(b)) par.set(b, b); const ra = find(a), rb = find(b); if (ra !== rb) par.set(ra, rb); });
        const w = (key: string) => { const A = f.pipeArea.get(key) || 1e-4, V = f.pipeVol?.get(key) || A * 0.3; return A * A * A / Math.max(V, 1e-12); };
        let wmax = 0; rest.forEach(([key]) => { if (!key.startsWith('L')) wmax = Math.max(wmax, w(key)); });
        const groups = new Map<string, [string, string, string][]>(); rest.forEach(e => { const r = find(e[1]); (groups.get(r) || groups.set(r, []).get(r)!).push(e); });
        groups.forEach(es => { const verts = [...new Set(es.flatMap(e => [e[1], e[2]]))]; const ix = new Map(verts.map((v, i) => [v, i] as [string, number])); const n = verts.length - 1;
          const edges = es.map(([key, a, b]) => [key, ix.get(a)!, ix.get(b)!, key.startsWith('L') ? (wmax || 1) * 1e3 : w(key)] as [string, number, number, number]);
          const M = Array.from({ length: n }, () => new Float64Array(n)); const inv = Array.from({ length: n }, (_, i) => { const r = new Float64Array(n); r[i] = 1; return r; });
          for (const [, i, j, ww] of edges) { if (i === j) continue; if (i < n) M[i][i] += ww; if (j < n) M[j][j] += ww; if (i < n && j < n) { M[i][j] -= ww; M[j][i] -= ww; } }
          for (let c = 0; c < n; c++) { let pr = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[pr][c])) pr = r; [M[c], M[pr]] = [M[pr], M[c]]; [inv[c], inv[pr]] = [inv[pr], inv[c]];
            const dd = M[c][c] || 1e-300; for (let k = 0; k < n; k++) { M[c][k] /= dd; inv[c][k] /= dd; }
            for (let r = 0; r < n; r++) { if (r === c) continue; const m = M[r][c]; if (!m) continue; for (let k = 0; k < n; k++) { M[r][k] -= m * M[c][k]; inv[r][k] -= m * inv[c][k]; } } }
          loops.push({ verts, edges, inv }); });
      } }
    const portEnds: [string, number, string][] = [];
    f.els.forEach(e => { const cnt = new Map<number, number>(); Object.values(e.ports).forEach(n => cnt.set(n, (cnt.get(n) || 0) + 1)); Object.entries(e.ports).forEach(([k, n]) => { const raw = f.portRaw.get(e.key + ':' + k); if (raw) portEnds.push([e.key + '|' + n, cnt.get(n)!, raw]); }); });
    const ek = new Map<SimEl, string[]>(); const enKey = (e: SimEl) => { let r = ek.get(e); if (!r) { r = e.nodes.map(x => e.el!.key + '|' + x); ek.set(e, r); } return r; };
    return { adj, walk, deg0, portEnds, enKey, verts: [...adj.keys()], loops };
  }
  /** 0.8 flow-direction fix. The parts' port flows of one net only add up to zero in steady state: while pressure
   *  rises or falls, the oil being compressed or released in the net's lines and chambers (C·dp/dt) makes up the rest.
   *  The line-flow walk used to push that whole remainder onto the last line it reached, usually a dead-end line
   *  (relief, gauge, pilot, tank or a second pump line), which then drew a flow arrow the wrong way, toward the pump
   *  or out of a tank. Here each net's remainder is spread over its line ends by the oil volume each end holds (half of
   *  every line; chambers and accumulators at their own part's port), so every line shows only its own flow. */
  private vNode = new Map<string, number>(); private vW = new Map<string, number>();
  balance(inj: Map<string, number>, adj: Map<string, [string, string, number][]>, real?: Map<string, number>) {
    const f = this.f;
    if (!this.vNode.size) {
      const vol = f.pipeVol; f.pipeEnds.forEach(([a, b], key) => { const nn = f.pipeNode.get(key)!; this.vNode.set(a, nn); this.vNode.set(b, nn); const h = (vol?.get(key) ?? 0) / 2; this.vW.set(a, (this.vW.get(a) || 0) + h); this.vW.set(b, (this.vW.get(b) || 0) + h); });
      f.portRaw.forEach((raw, k) => { const nn = f.portNode.get(k); if (nn != null) this.vNode.set(raw, nn); });
    }
    // chambers, accumulators and receivers: the oil (air) they store is at their own port (hydra-core's part capacities)
    const own = new Map<string, number>(); const tmp = new Map<number, number>();
    for (const e of this.els) { const ca = e.el ? this.caps.get(e.key) : null; if (!ca) continue; const el = e.el!; tmp.clear(); ca.forEach(([nn, c]) => tmp.set(nn, (tmp.get(nn) || 0) + c));
      Object.entries(el.ports).forEach(([k, nn]) => { const c = tmp.get(nn); if (!c) return; const raw = f.portRaw.get(el.key + ':' + k); if (raw) own.set(raw, (own.get(raw) || 0) + c * (this.hyd[nn] ? this.beta : KAP * RT)); tmp.set(nn, 0); }); }
    const sto = this.sto;
    // volume of each net that is not in its lines (part chambers, accumulator gas, the engine's base volume) goes to its part ports
    const lineV = new Float64Array(this.n), ports = new Map<number, string[]>(), verts = new Map<number, string[]>();
    adj.forEach((_, v) => { const nn = this.vNode.get(v); if (nn == null) return; lineV[nn] += (this.vW.get(v) || 0) + (own.get(v) || 0); (verts.get(nn) || verts.set(nn, []).get(nn)!).push(v); if (v.includes('|c:')) (ports.get(nn) || ports.set(nn, []).get(nn)!).push(v); });
    verts.forEach((vs, nn) => {
      let R = 0; vs.forEach(v => { R += inj.get(v) || 0; }); if (R === 0) return;
      // part 1: oil really being compressed or released (C·dp/dt) sits where the oil is: spread by volume
      const S = sto[nn] || 0; const Rs = S * R > 0 ? (Math.abs(S) < Math.abs(R) ? S : R) : 0; const Rx = R - Rs;
      const Vtot = Math.max((this.C[nn] || 0) * (this.hyd[nn] ? this.beta : KAP * RT), lineV[nn]); const pv = ports.get(nn) || []; const rest = Math.max(0, Vtot - lineV[nn]);
      const w = (v: string) => (this.vW.get(v) || 0) + (own.get(v) || 0) + (pv.length ? (v.includes('|c:') ? rest / pv.length : 0) : rest / vs.length);
      const spread = (Rp: number, wf: (v: string) => number) => { if (!Rp) return false; let W = 0; vs.forEach(v => { W += wf(v); }); if (W <= 0) return false; vs.forEach(v => inj.set(v, (inj.get(v) || 0) - Rp * wf(v) / W)); return true; };
      // part 2: the rest is not stored oil (suction drawn below vapour pressure): it belongs to the parts that move oil,
      // so it goes to the ports in proportion to their own flow, never to a dead-end line
      const q0 = new Map(vs.map(v => [v, Math.abs(inj.get(v) || 0)] as [string, number]));
      if (!spread(Rx, v => q0.get(v) || 0)) spread(Rx, w);
      if (!spread(Rs, w)) vs.forEach(v => inj.set(v, (inj.get(v) || 0) - Rs / vs.length));
      // the share that goes into a part's own chamber is real flow into that part (an accumulator charging, a chamber filling)
      else if (real) { let W = 0; vs.forEach(v => { W += w(v); }); if (W > 0) vs.forEach(v => { const o = own.get(v); if (o) real.set(v, (real.get(v) || 0) - Rs * o / W); }); }
    });
  }
}
/** thresholds of the line-flow display: a line starts showing flow above FLOW_ON and stops below FLOW_OFF
 *  (L/min oil, Nl/min air) */
export const FLOW_ON = 0.25, FLOW_OFF = 0.15;
/** Dec 28 (evening): the line display decides on flows averaged over LINE_AVG s (LINE_AVG2 for a small flow swinging both
 *  ways); a line with no real flow through it turns off at once after QUIET_FAST s, or QUIET_OFF s when its flow pulses
 *  (it came back after a gap within the last second); any other change waits until the line has kept its state DWELL s */
export const LINE_AVG = 0.12, LINE_AVG2 = 0.4, QUIET_OFF = 0.2, QUIET_FAST = 0.04, DWELL = 0.15;
/** time constant of the pressures the line colours show (s) */
export const P_SHOW_TAU = 0.25;
/** what the canvas draws on a line: +1 arrows from its first end to its second, −1 the other way, 0 nothing */
export function arrowOf(s: Sim, key: string): number { const q = s.pipeQ.get(key); return q ? Math.sign(q) : 0; }
/** the same class under the name it had while a second solver existed (tests and older code import it so) */
export const CoreSim = Sim;
export type CoreSim = Sim;
