// Golden-circuit harness: builds a sheet from a compact definition, runs a scenario on hydra-core (WebAssembly), samples
// the probes, and hands the series to the circuit's own check. (Until 0.8 the same scenario also ran on the v0.8.0 classic
// solver for comparison; its curves are kept in golden/core_expected.json's notes only as history.)
import { geomOf, portWorld } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { simplify } from '@app/designer/model';
import { exportSheet } from '@app/engine/export';
import { newProjectData, sampleProject } from '@app/project';
import { uid } from '@app/util';

export type PartDef = [key: string, ref: string, tag: string, values?: Record<string, any>];
export type LineDef = [a: string, b: string, kind?: string];
export type Step = { t: number } | { wait: string; ge?: number; le?: number; max: number } | { cmd: string; pos: 'a' | 'b' | 'rest' | 'on' | number } | { live: [string, string, number] } | { toggle: string } | { plc: [string, any] };
/** a PLC program for a golden circuit: Structured Text for hydra-core (`js`: the same logic, once used for v0.8.0's lock-step scan) */
export type GoldenPlc = { st: string; scan: number; io: { var: string; out?: { tag: string; sol: 'a' | 'b' }; in?: { tag: string; field: string } }[]; js: (v: Record<string, any>, now: number, mem: Record<string, any>) => void };
export type Probe = [name: string, kind: 'p' | 'x' | 'v' | 'st' | 'T', ref?: string, field?: string];
export type Series = { t: number[]; v: Record<string, number[]>; events: string[]; error?: string; ms: number };
export type Golden = { id: number; name: string; type?: 'hydraulic' | 'pneumatic'; parts?: PartDef[]; lines?: LineDef[]; sample?: string; sheet?: string;
  steps: Step[]; probes: Probe[]; dt?: number; check: (s: Series, g: Golden, info: Info) => { ok: boolean; msg: string }; explain?: string; settings?: any; refDt?: number; plc?: GoldenPlc };
export type Info = { flat: any; values: (tag: string) => Record<string, any> };

const enc = new TextEncoder(), dec = new TextDecoder();
export async function loadCore(wasmPath: string) {
  const fs = (globalThis as any).process.getBuiltinModule('node:fs');
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), {}); const x: any = instance.exports;
  const mem = () => new Uint8Array(x.memory.buffer);
  const put = (s: string) => { const b = enc.encode(s); const p = x.hc_alloc(b.length); mem().set(b, p); return [p, b.length]; };
  const res = () => dec.decode(mem().slice(x.hc_result_ptr(), x.hc_result_ptr() + x.hc_result_len()));
  const call = (rc: number) => { const r = res(); if (rc !== 0) throw new Error(r); return r; };
  const ws = (s: string, f: (p: number, n: number) => any) => { const [p, n] = put(s); try { return f(p, n); } finally { x.hc_free(p, n); } };
  return { create(json: any) { const h = +ws(JSON.stringify(json), (p, n) => call(x.hc_create(p, n)));
    return { run: (dt: number) => JSON.parse(call(x.hc_run(h, dt))), state: () => JSON.parse(call(x.hc_state(h))), command: (k: string, pos: number) => ws(k, (p, n) => call(x.hc_command(h, p, n, pos))),
      toggle: (k: string) => ws(k, (p, n) => call(x.hc_toggle(h, p, n))),
      plcLoad: (spec: any) => ws(JSON.stringify(spec), (p, n) => call(x.hc_plc_load(h, p, n))), plcSet: (k: string, v: any) => ws(k, (p, n) => ws(JSON.stringify(v), (q, m) => call(x.hc_plc_set(h, p, n, q, m)))),
      plcState: () => JSON.parse(call(x.hc_plc_state(h))), plcBreak: (lines: number[]) => ws(JSON.stringify(lines), (p, n) => call(x.hc_plc_break(h, p, n))), plcResume: () => call(x.hc_plc_resume(h)), live: (k: string, nm: string, v: number) => ws(k, (p, n) => ws(nm, (q, m) => call(x.hc_set_live(h, p, n, q, m, v)))), destroy: () => x.hc_destroy(h) }; } };
}

export function buildProject(g: Golden) {
  if (g.sample) { const p: any = sampleProject(g.sample); const sh: any = Object.values(p.circuits).find((c: any) => (c.type === 'hydraulic' || c.type === 'pneumatic') && (!g.sheet || c.name === g.sheet)); return { p, shId: sh.id }; }
  const p: any = newProjectData({ name: 'golden ' + g.id, template: 'blank', unitSystem: 'SI' as any });
  const asmId = Object.values(p.nodes).find((n: any) => n.type === 'assembly') as any; const shId = uid('n');
  p.nodes[shId] = { id: shId, type: 'sheet', name: g.name, parent: asmId.id, children: [], sheetType: g.type || 'hydraulic', size: 'A3' }; p.nodes[asmId.id].children.push(shId);
  const comps: any[] = []; const ids: Record<string, string> = {};
  (g.parts || []).forEach(([k, ref, tag, values], i) => { const id = uid('c'); ids[k] = id; comps.push({ id, ref, tag, x: 40 + (i % 6) * 45, y: 40 + Math.floor(i / 6) * 60, rot: 0, values: { ...defaults(geomOf(ref)), ...(values || {}) } }); });
  const at = (s: string) => { const [k, port] = s.split('.'); const c = comps.find(q => q.id === ids[k]); if (!c) throw new Error('no part ' + k); const gg: any = geomOf(c.ref); const pp = gg.ports.find((q: any) => q.key === port || q.name === port); if (!pp) throw new Error(`no port ${s}`);
    const w = portWorld(c, pp); return { e: { c: c.id, p: pp.key }, pt: [w.x, w.y] }; };
  const hyd = (g.type || 'hydraulic') === 'hydraulic';
  const pipes = (g.lines || []).map(([a, b, kind = 'work']) => { const A = at(a), B = at(b); return { id: uid('p'), kind, a: A.e, b: B.e, pts: simplify([A.pt, B.pt]), ...(hyd ? { size: '16 mm' } : {}) }; });
  p.circuits[shId] = { id: shId, type: g.type || 'hydraulic', name: g.name, size: 'A3', components: comps, pipes, junctions: [], texts: [], enclosures: [], connections: [], scale: 1, circuitNo: 1, designerVersion: 1 };
  return { p, shId };
}

const posOf = (n: number, rest: number, pos: any) => pos === 'a' ? 0 : pos === 'b' ? n - 1 : pos === 'rest' ? rest : pos === 'on' ? (n === 2 ? 1 - rest : pos) : pos;

export function runCore(g: Golden, core: any, _o: {} = {}) {
  const { p, shId } = buildProject(g);
  const st = { beta: 1.4e9, rho: 870, pilotAuto: true, nu40: 46, temp: 40, tol: 1e-6, hmax: 1e-3, ...(g.settings || {}) };
  const { flat, json } = exportSheet(p, shId, st);
  { const E = (globalThis as any).process?.env || {}; if (E.TOL) json.settings.tol = +E.TOL; if (E.HMAX) json.settings.hmax = +E.HMAX; }
  const byTag = (tag: string) => { const e = flat.els.find((x: any) => x.tag === tag); if (!e) throw new Error('no tag ' + tag); return e; };
  const nodeOf = (ref: string) => { const [tag, port] = ref.split('.'); const e = byTag(tag); const n = e.ports[port]; if (n == null) throw new Error('no port ' + ref); return n; };
  const info: Info = { flat, values: tag => byTag(tag).values };
  const dt = g.dt || 0.01;
  // ---- hydra-core ----
  const neu = (() => { const s: Series = { t: [], v: {}, events: [], ms: 0 }; g.probes.forEach(pr => s.v[pr[0]] = []); const t0 = Date.now(); let sim: any = null;
    try { sim = core.create(json);
      if (g.plc) sim.plcLoad({ src: g.plc.st, scan: g.plc.scan, io: g.plc.io.map(b => ({ var: b.var, ...(b.out ? { out: { key: byTag(b.out.tag).key, sol: b.out.sol } } : {}), ...(b.in ? { in: { key: byTag(b.in.tag).key, field: b.in.field } } : {}) })) });
      let state = sim.state();
      const el = (tag: string) => state.els.find((e: any) => e.tag === tag);
      const sample = () => { s.t.push(state.t); g.probes.forEach(([nm, kind, ref, field]) => { let v = NaN; const e = ref && kind !== 'p' ? el(ref) : null;
        if (kind === 'p') v = state.p[nodeOf(ref!)] / 1e5; else if (kind === 'x') v = e.state.x * 1000; else if (kind === 'v') v = e.state.v; else if (kind === 'T') v = state.T; else if (kind === 'st') { const raw = (e.state || {})[field!]; v = typeof raw === 'boolean' ? +raw : typeof raw === 'number' ? raw : NaN; } s.v[nm].push(v); }); };
      sample();
      for (const stp of g.steps) {
        if ('t' in stp) { const end = state.t + stp.t; while (state.t < end - 1e-9) { state = sim.run(Math.min(dt, end - state.t)); sample(); } }
        else if ('wait' in stp) { const end = state.t + stp.max; const ok = () => { const x = el(stp.wait).state.x * 1000; return stp.ge != null ? x >= stp.ge : x <= stp.le!; }; while (!ok() && state.t < end - 1e-9) { state = sim.run(Math.min(dt, end - state.t)); sample(); } s.events.push(`${state.t.toFixed(4)} ${ok() ? 'reached' : 'timeout'} ${stp.wait}`); }
        else if ('cmd' in stp) { const fe = byTag(stp.cmd); const je = json.els.find((x: any) => x.key === fe.key); sim.command(fe.key, posOf(je.valve.n, je.valve.rest, stp.pos)); state = sim.state(); s.events.push(`${state.t.toFixed(4)} cmd ${stp.cmd}`); }
        else if ('live' in stp) { const [tag, nm, v] = stp.live; sim.live(byTag(tag).key, nm, v); state = sim.state(); s.events.push(`${state.t.toFixed(4)} live ${tag}.${nm}`); }
        else if ('toggle' in stp) { sim.toggle(byTag(stp.toggle).key); state = sim.state(); }
        else if ('plc' in stp) { sim.plcSet(stp.plc[0], stp.plc[1]); s.events.push(`${state.t.toFixed(4)} set ${stp.plc[0]}`); }
      }
      if (g.plc) { const ps = sim.plcState(); (s as any).plc = ps; ps.log.forEach((l: string) => { const [t, ...r] = l.split(' '); s.events.push(`${t} plc ${r.join(' ')}`); }); s.events.sort((a, b) => parseFloat(a) - parseFloat(b)); }
      (s as any).stats = state.stats; (s as any).warns = state.warns;
    } catch (e: any) { s.error = String(e.message || e); }
    try { sim?.destroy(); } catch { }
    s.ms = Date.now() - t0; return s; })();
  return { neu, info, json };
}

// ---- helpers for checks ----
export const last = (a: number[]) => a[a.length - 1];
export const at = (s: Series, nm: string, t: number) => { let i = s.t.findIndex(x => x >= t - 1e-9); if (i < 0) i = s.t.length - 1; return s.v[nm][i]; };
export const within = (got: number, want: number, rel: number, abs = 0) => Math.abs(got - want) <= Math.max(abs, Math.abs(want) * rel);
/** slope of a probe between t1 and t2 (per second) */
export const slope = (s: Series, nm: string, t1: number, t2: number) => (at(s, nm, t2) - at(s, nm, t1)) / (s.t[s.t.findIndex(x => x >= t2 - 1e-9)] - s.t[s.t.findIndex(x => x >= t1 - 1e-9)]);
/** first time a probe crosses a level going up (or down) */
export const cross = (s: Series, nm: string, level: number, up = true) => { const v = s.v[nm]; for (let i = 1; i < v.length; i++) if (up ? v[i - 1] < level && v[i] >= level : v[i - 1] > level && v[i] <= level) return s.t[i]; return NaN; };
export const BAR = 1e5;
