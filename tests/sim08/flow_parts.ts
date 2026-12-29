// 0.8 flow-direction and physics audit over every fluid part (stock + built-in library) and every fluid sample sheet,
// on hydra-core (the only engine; the classic solver was checked the same way until 0.8). For every line with a shown flow it checks:
//  - the arrow at each end that touches a part agrees with the flow the part itself sends or takes there
//  - passive parts (valves, checks, flow / pressure controls, logic, couplings) only take energy out of the oil
//    (Σ flow out × pressure ≤ 0): a passive part that pushes oil uphill would draw arrows the wrong way
//  - pump outlets send, pump suctions take, tanks take on return lines
//  - in a valve + cylinder rig the A and B lines point the way the valve box says
// node tests/node/run.mjs app tests/sim08/flow_parts.ts out.json
import * as S from '@app/store';
import { STD, STD_VALVES } from '@app/symbols';
import { geomOf, portWorld, simId } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { SAMPLES } from '@app/symbols';
import { packItems, initPacks } from '@app/library/packs';
import { kvSet } from '@app/db';
import { primeValves } from '../node/compare';
import { audit } from './flowdir_diag';
import { GOLDEN } from '../engine/golden_cases';
import { buildProject } from '../engine/golden_lib';
import { buildMachine } from '@app/machines';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');

const BAR = 1e5; let nid = 0; const id = (p: string) => p + 'F' + (nid++);
const PASSIVE = new Set(['shutoff', 'pass', 'valve', 'pressure', 'check', 'flow', 'logic', 'cartridge', 'compensator', 'thermal', 'regulator']);
function rig(sid = 's_basic_cyl', type = 'hydraulic') { const p: any = sampleProject(sid); const sh: any = Object.values(p.circuits).find((s: any) => s.type === type); return { p, sh }; }
const byRef = (sh: any, ref: string) => sh.components.find((c: any) => c.ref === ref);
const endPt = (sh: any, e: any) => { if (e.j) { const j = sh.junctions.find((q: any) => q.id === e.j); return [j.x, j.y]; } const c = sh.components.find((q: any) => q.id === e.c); const pt = geomOf(c.ref).ports.find((q: any) => q.key === e.p)!; const w = portWorld(c, pt); return [w.x, w.y]; };
const pipe = (sh: any, a: any, b: any) => { const pp = { id: id('p'), kind: 'work', a, b, pts: [endPt(sh, a), endPt(sh, b)] }; sh.pipes.push(pp); return pp; };
const addComp = (sh: any, ref: string, x: number, y: number, tag: string) => { const c = { id: id('c'), ref, tag, x, y, rot: 0, mirror: false, values: { ...defaults(geomOf(ref)) } }; sh.components.push(c); return c; };
const unpipe = (sh: any, cid: string) => { sh.pipes = sh.pipes.filter((pp: any) => pp.a?.c !== cid && pp.b?.c !== cid); };
const drop = (sh: any, cid: string) => { unpipe(sh, cid); sh.components = sh.components.filter((c: any) => c.id !== cid); };
let tk = 0; const toTank = (sh: any, c: any, key: string, type = 'hydraulic') => { const t = addComp(sh, type === 'hydraulic' ? 'std:h_tank' : 'std:p_silencer', 400 + (tk++ % 20) * 12, 300, 'TK' + tk); return pipe(sh, { c: c.id, p: key }, { c: t.id, p: type === 'hydraulic' ? 'T' : '3' }); };
function supply() { const { p, sh } = rig(); const v = byRef(sh, 'std:v_43_closed'), cyl = byRef(sh, 'std:h_cyl_double');
  const j1 = sh.pipes.find((pp: any) => (pp.a?.c === v.id && pp.a.p === 'P') || (pp.b?.c === v.id && pp.b.p === 'P')); const J = j1.a?.j ? j1.a : j1.b; drop(sh, v.id); drop(sh, cyl.id); return { p, sh, J }; }

let ENG = 'core';
const mk = (p: any, sh: any, pilotAuto = false) => new CoreSim(p, sh.id, { beta: 1.4e9, rho: 870, pilotAuto }, S.settings.value.solver as any);
// port flows of every element at the present state, as hydra-core reports them
function portFlows(s: any) { const rows: { e: any; q: number[] }[] = [];
  for (const e of s.els) { const q = s.qOf(e.key); if (!q) continue; rows.push({ e, q: [...q] }); } return rows; }
function physics(s: any, bad: string[]) {
  let pmax = 1; for (const x of s.p) pmax = Math.max(pmax, Math.abs(x));
  for (const { e, q } of portFlows(s)) {
    const hyd = e.nodes.some((n: number) => n >= 0 && s.hyd[n]); const thr = hyd ? 2e-6 : 4e-5;
    if (PASSIVE.has(e.kind)) { let pw = 0, mag = 0; e.nodes.forEach((n: number, i: number) => { if (n < 0) return; pw += q[i] * s.p[n]; mag += Math.abs(q[i]); });
      if (mag > thr && pw > 1e-3 * mag * pmax + 1e-3) bad.push(`${e.tag} (${e.kind}): passive part pushes oil uphill, ${pw.toFixed(1)} W`); }
    if (e.kind === 'pump' && e.nodes[1] >= 0 && q[1] < -thr) bad.push(`${e.tag}: pump outlet takes oil (${(q[1] * 6e4).toFixed(2)} L/min)`);
  }
}
// dead-end lines: a line ending at a port whose part neither sends nor takes oil must show no arrow once the net's
// pressure is steady (no oil being compressed) — the wrong-way arrows seen on relief, gauge and pilot lines
// dead-end lines (relief, gauge, pilot, closed port): with the part passing no oil the line may only carry the oil being
// compressed into it while pressure rises (arrow into the part) or released while it falls (arrow out of it); at steady
// pressure it must show nothing
function deadEnds(s: any, bad: string[]) { const f = s.f;
  const rows = portFlows(s); const byEN = new Map<string, number>(); const qmax = new Float64Array(s.n);
  for (const { e, q } of rows) { if (!e.el) continue; e.nodes.forEach((x: number, a: number) => { if (x < 0) return; const k = e.el.key + '|' + x; byEN.set(k, (byEN.get(k) || 0) + q[a]); qmax[x] = Math.max(qmax[x], Math.abs(q[a])); }); }
  const pipesAt = new Map<string, number>(); f.pipeEnds.forEach(([a, b]: [string, string]) => { pipesAt.set(a, (pipesAt.get(a) || 0) + 1); pipesAt.set(b, (pipesAt.get(b) || 0) + 1); });
  const portOf = new Map<string, [any, string]>(); f.els.forEach((e: any) => Object.keys(e.ports).forEach(k => portOf.set(f.portRaw.get(e.key + ':' + k), [e, k])));
  const sto = s.storageRate();
  f.pipeEnds.forEach(([a, b]: [string, string], key: string) => { const pq = s.pipeQ.get(key); if (!pq) return; const nn = f.pipeNode.get(key); const H = s.hyd[nn];
    const moving = Math.abs(sto[nn]) > 0.002 * Math.max(qmax[nn], H ? 1e-5 : 1e-4);
    for (const [raw, isA] of [[a, true], [b, false]] as [string, boolean][]) { if ((pipesAt.get(raw) || 0) !== 1) continue; const pe = portOf.get(raw); if (!pe) continue; const [e, k] = pe; const n2 = e.ports[k]; const se = s.els.find((x: any) => x.el === e || x.key === e.key); if (!se || s.capOf(se.key) || /accumulator|actuator|receiver|motor/.test(se.kind)) continue; /* parts that store oil or air (a capacity in hydra-core) pass it through their chamber */
      const cnt = Object.values(e.ports).filter(x => x === n2).length;
      const q = (byEN.get(e.key + '|' + n2) || 0) / cnt; const leaves = isA ? pq > 0 : pq < 0;
      if (Math.abs(q) >= (H ? 1e-6 : 2e-5) || Math.abs(pq) <= (H ? 0.1 / 6e4 : 2 * 1.185 / 6e4)) continue;
      if (!moving) bad.push(`${e.tag}.${k}: part passes no oil, line arrow ${leaves ? 'leaves' : 'enters'} it with ${(Math.abs(pq) * 6e4).toFixed(2)} at steady pressure`);
      else if (leaves !== sto[nn] < 0) bad.push(`${e.tag}.${k}: part passes no oil, pressure ${sto[nn] > 0 ? 'rising' : 'falling'} but line arrow ${leaves ? 'leaves' : 'enters'} it with ${(Math.abs(pq) * 6e4).toFixed(2)}`); } }); }
function check(s: any, sh: any, bad: string[]) { const n = audit(s, sh, bad); physics(s, bad); deadEnds(s, bad); return n; }
// arrow direction on one line: +1 = from end a to b, -1 = b to a, 0 = none
const dirOf = (s: any, pp: any) => { const q = s.pipeQ.get(pp.id) ?? s.pipeQ.get(Array.from(s.f.pipeEnds.keys()).find((k: any) => String(k).endsWith(pp.id)) as any); return q == null || Math.abs(q) < 2e-6 ? 0 : Math.sign(q); };

const out: any = { rows: [], failures: [] as string[] };
function rec(group: string, ref: string, bad: string[], n: number, extra?: any) { const u = [...new Set(bad)]; out.rows.push({ eng: ENG, group, ref, checked: n, bad: u.length, ex: u.slice(0, 6), ...(extra || {}) }); if (u.length) out.failures.push(`${ENG} ${group} ${ref}: ${u.slice(0, 3).join(' | ')}`); }

function valveOnSupply(ref: string) { const g: any = geomOf(ref); if (!g.valve || !g.ports.some((q: any) => q.key === 'P')) return;
  const { p, sh, J } = supply(); const v = addComp(sh, ref, 150, 130, 'UUT'); pipe(sh, J, { c: v.id, p: 'P' }); g.ports.filter((q: any) => q.key !== 'P' && q.role !== 'pilot').forEach((q: any) => toTank(sh, v, q.key)); g.ports.filter((q: any) => q.role === 'pilot').forEach((q: any) => toTank(sh, v, q.key));
  let s: any; try { s = mk(p, sh); } catch (e: any) { rec('valve', ref, ['build: ' + e.message], 0); return; } const el = s.els.find((e: any) => e.tag === 'UUT' && e.kind === 'valve'); if (!el) { rec('valve', ref, ['not a valve'], 0); s.destroy?.(); return; }
  const bad: string[] = []; let n = 0; for (let b = 0; b < g.valve.boxes.length; b++) { el.command(b, s); s.run(0.3, 1e9); n += check(s, sh, bad); } rec('valve', ref, bad, n); s.destroy?.(); }
const has = (box: any, a: string, b: string) => (box?.paths || []).some((x: any) => (x.a === a && x.b === b && !x.chk) || (x.a === b && x.b === a && !x.chk) || (x.chk && x.a === a && x.b === b));
function valveCylinder(ref: string) { const g: any = geomOf(ref); if (!g.valve) return; const keys = g.ports.map((q: any) => q.key); if (!['A', 'B', 'P', 'T'].every(k => keys.includes(k))) return;
  const bad: string[] = []; let n = 0;
  for (let b = 0; b < g.valve.boxes.length; b++) { const bx = g.valve.boxes[b]; const ext = has(bx, 'P', 'A') && has(bx, 'B', 'T') && !has(bx, 'P', 'B'), ret = has(bx, 'P', 'B') && has(bx, 'A', 'T') && !has(bx, 'P', 'A'); if (!ext && !ret) continue;
    const { p, sh } = rig(); const v = byRef(sh, 'std:v_43_closed'); v.ref = ref; v.values = { ...defaults(g) }; v.tag = 'UUT'; const cyl = byRef(sh, 'std:h_cyl_double'); keys.filter((k: string) => !['A', 'B', 'P', 'T'].includes(k)).forEach((k: string) => toTank(sh, v, k));
    const lineAt = (cid: string, port: string) => sh.pipes.find((pp: any) => (pp.a?.c === cid && pp.a.p === port) || (pp.b?.c === cid && pp.b.p === port));
    let s: any; try { s = mk(p, sh); } catch (e: any) { bad.push('build ' + e.message); continue; } const el = s.els.find((e: any) => e.tag === 'UUT'); const act = s.els.find((e: any) => e.kind === 'actuator');
    { const eb = g.valve.boxes.findIndex((bb: any) => has(bb, 'P', 'A') && has(bb, 'B', 'T') && !has(bb, 'P', 'B')); if (eb >= 0 && !ext) { el.command(eb, s); for (let i = 0; i < 80 && act.state.x < act.state.L / 2; i++) s.run(0.05, 1e9); } }
    el.command(b, s); s.run(0.25, 1e9); n += check(s, sh, bad); s.measure();
    // A line: in an extend box oil goes valve A → cylinder A; B line: cylinder B → valve B (reverse when retracting)
    if (Math.abs(act.state.v) < 1e-3) { bad.length; s.destroy?.(); continue; } // cylinder at its end stop: nothing to check
    for (const [port, toCyl] of [['A', ext], ['B', !ext]] as [string, boolean][]) { const pp = lineAt(cyl.id, port); if (!pp) continue; const d = dirOf(s, pp); if (!d) { bad.push(`box ${b}: ${port} line shows no flow while the cylinder moves`); continue; }
      const intoCyl = (pp.b?.c === cyl.id) ? d > 0 : d < 0; if (intoCyl !== toCyl) bad.push(`box ${b} (${ext ? 'extend' : 'retract'}): ${port} line arrow points ${intoCyl ? 'into' : 'out of'} the cylinder`); }
    s.destroy?.(); }
  rec('valve+cylinder', ref, bad, n); }
function dump(s: any, sh: any) { const f = s.f; s.measure(); const D: any = { t: s.t, els: s.els.map((e: any) => ({ tag: e.tag, kind: e.kind, nodes: e.nodes, ports: e.el?.ports })), p: Array.from(s.p).map((x: any) => +(x / 1e5).toFixed(3)),
  pipes: Array.from(f.pipeEnds.entries()).map(([k, [a, b]]: any) => ({ k, a, b, n: f.pipeNode.get(k), q: +((s.pipeQ.get(k) || 0) * 6e4).toFixed(3), vol: f.pipeVol?.get(k) })), flows: portFlows(s).map(({ e, q }: any) => ({ tag: e.tag, q: q.map((x: number) => +(x * 6e4).toFixed(3)) })) };
  (globalThis as any).__dump = ((globalThis as any).__dump || []).concat([D]); out.dump = (globalThis as any).__dump; }
function other(ref: string) { const g: any = geomOf(ref); const work = g.ports.filter((q: any) => q.role !== 'pilot'); if (!g.ports.length) return; const bad: string[] = []; let n = 0;
  for (const order of work.length >= 2 ? [[work[0], work[1]], [work[1], work[0]]] : [[work[0] || g.ports[0]]]) {
    const { p, sh, J } = supply(); const c = addComp(sh, ref, 150, 130, 'UUT'); pipe(sh, J, { c: c.id, p: order[0].key }); order.slice(1).forEach((q: any) => toTank(sh, c, q.key)); g.ports.filter((q: any) => !order.includes(q)).forEach((q: any) => toTank(sh, c, q.key));
    let s: any; try { s = mk(p, sh); } catch (e: any) { bad.push('build ' + e.message); continue; } s.run(0.3, 1e9); n += check(s, sh, bad); s.run(0.4, 1e9); n += check(s, sh, bad); if ((globalThis as any).process.env.FLOW_DEBUG) dump(s, sh); s.destroy?.(); }
  rec('other', ref, bad, n); }
function samples() { for (const smp of SAMPLES as any[]) { const p: any = sampleProject(smp.id); for (const sh of Object.values(p.circuits) as any[]) { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') continue;
  let s: any; try { s = mk(p, sh, true); } catch (e: any) { rec('sample', smp.id, ['build ' + e.message], 0); continue; } const bad: string[] = []; let n = 0; const valves = s.els.filter((e: any) => e.kind === 'valve');
  for (const box of [-1, 0, 1]) { valves.forEach((v: any) => { const np = v.el?.g?.valve?.boxes?.length || 2; try { v.command(box < 0 ? v.state.pos : box === 0 ? 0 : np - 1, s); } catch { } }); for (const st of [0.3, 0.5, 1]) { s.run(st, 1e9); n += check(s, sh, bad); } }
  rec('sample', smp.id + '/' + sh.name, bad, n); s.destroy?.(); } } }

// the golden circuits: every step of each case, checked every 0.1 s
function goldens() { for (const g of GOLDEN as any[]) { if (g.plc || !g.steps) continue; let b: any; try { b = buildProject(g); } catch { continue; } const { p, shId } = b; const sh = p.circuits[shId];
  let s: any; try { s = mk(p, shId === sh.id ? sh : sh, true); } catch (e: any) { rec('golden', '#' + g.id, ['build ' + e.message], 0); continue; }
  const bad: string[] = []; let n = 0; const el = (tag: string) => s.els.find((e: any) => e.tag === tag);
  const go = (t: number) => { const end = s.t + t; while (s.t < end - 1e-9) { s.run(Math.min(0.1, end - s.t), 1e9); n += check(s, sh, bad); } };
  try { for (const st of g.steps) { if ('t' in st) go(st.t); else if ('wait' in st) go(Math.min(st.max, 3)); else if ('cmd' in st) { const e = el(st.cmd); const nn = e.n ?? e.el?.g?.valve?.boxes?.length ?? 2; e.command(st.pos === 'a' ? 0 : st.pos === 'b' ? nn - 1 : st.pos === 'rest' ? (e.rest ?? 0) : st.pos === 'on' ? (nn === 2 ? 1 - (e.rest ?? 0) : 0) : st.pos, s); }
    else if ('toggle' in st) { s.toggle(el(st.toggle).key); } else if ('live' in st) { const [tag, nm, v] = st.live; s.live.get(el(tag).key)?.[nm]?.set(v); } } }
  catch (e: any) { bad.push('step ' + e.message); }
  rec('golden', '#' + g.id + ' ' + g.name, bad, n); s.destroy?.(); } }
// the press machine (assemblies, several sheets)
function machine() { const p: any = buildMachine('m01_press'); for (const sh of Object.values(p.circuits) as any[]) { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') continue;
  let s: any; try { s = mk(p, sh, true); } catch (e: any) { rec('machine', sh.name, ['build ' + e.message], 0); continue; } const bad: string[] = []; let n = 0; const valves = s.els.filter((e: any) => e.kind === 'valve');
  for (const box of [-1, 0, 1, 0]) { valves.forEach((v: any) => { const np = v.el?.g?.valve?.boxes?.length || 2; try { v.command(box < 0 ? v.state.pos : box === 0 ? 0 : np - 1, s); } catch { } }); for (const st of [0.3, 0.5, 1]) { s.run(st, 1e9); n += check(s, null, bad); } }
  rec('machine', 'm01/' + sh.name, bad, n); s.destroy?.(); } }

export async function run(api: any, { appDir }: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks(); const t0 = Date.now();
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined); useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const fluid = (ref: string) => { const g: any = geomOf(ref); return g && g.ports?.length && ['hydraulic', 'pneumatic', undefined].includes(g.domain) && !/^e_/.test(simId(g)); };
  const lib = packItems.value.filter((x: any) => x.pack === 'hydra.hydraulic').map((x: any) => 'std:' + x.id);
  const stock = [...STD, ...STD_VALVES].map((x: any) => 'std:' + x.id).filter(r => { const g: any = geomOf(r); return g && g.domain !== 'pneumatic' && (g.domain === 'hydraulic' || /^h_|^v_(?!p)/.test(simId(g))); });
  const refs = [...new Set([...stock, ...lib])];
  const only = (globalThis as any).process.env.FLOW_ONLY; const engs = ['core'];
  for (ENG of engs) { samples(); goldens(); machine();
    for (const ref of refs) { if (only && !ref.includes(only)) continue; const g: any = geomOf(ref); try { if (g.valve) { valveOnSupply(ref); valveCylinder(ref); } else if (!/cyl/.test(simId(g) + (g.item?.cls || ''))) other(ref); } catch (e: any) { rec('crash', ref, [String(e.message)], 0); } } }
  const byEng: any = {}; for (const r of out.rows) { const k = r.eng + ' ' + r.group; byEng[k] = byEng[k] || { cases: 0, bad: 0, checked: 0 }; byEng[k].cases++; byEng[k].checked += r.checked; if (r.bad) byEng[k].bad++; }
  out.summary = { parts: refs.length, byEng, failures: out.failures.length, seconds: Math.round((Date.now() - t0) / 1000) }; out.failed = out.failures.length > 0; return out; }
