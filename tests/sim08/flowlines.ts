// 0.8 (Dec 28 17:45, "simulation flow arrowa goes into wrong lines and still minour amount of jitter"): every drawn line's
// flow arrow against the truth, over the sample circuits, the golden circuits, the 400 kN press machine (its machine sheet,
// assemblies expanded and collapsed) and built rigs (mirrored / rotated parts, tees with 3 and 4 lines, parallel branches,
// a closed loop, a valve with two ports on one net).
//
// Truth (computed here, not by Sim.measure()): hydra-core's port flows (flows().q, per part and node) give what each
// part sends into each line end; the oil a part stores in its own chamber (flows().c × dp/dt) is taken off at its port.
// Path flow only: the oil compressed in the lines themselves is no path flow, so the side of a net that sends more than
// the other takes is scaled down to match (a dead-end line then carries nothing). The line flows of each net are the
// exact solution of the flow balance at every line end over the net's line graph (weighted Laplacian, conductance of a
// line ∝ d⁴/L, a zero-length assembly link stiff): unique on a tree, the laminar split in a loop. The truth is low-passed
// with the display's own 50 ms filter so it lags as the screen does.
//
// Per frame and line (frames of 8 … 33 ms, an occasional 50 ms pause; flows in L/min oil, Nl/min air):
//   ghost  : arrow shown where the true path flow is below 0.05 (now and over 50 ms)
//   wrong  : arrow points against the true flow (≥ 0.05, now and over 50 ms)
//   missed : no arrow where the true flow is above 0.6 (the display's on threshold is 0.25), now, over 50 ms and over 0.4 s
//            (a small flow that swings both ways shows by its 0.4 s average)
// each counted once it has lasted 0.15 s (a short lag at a switch-over is not a wrong line). A circuit passes with 0 of each.
// Also counted (reported, not pass / fail): toggles = arrow on / off changes, reversals = arrow turning round, blips =
// disagreements shorter than 0.15 s. Built rigs with mirrored / rotated parts also check that each drawn line starts at
// its a end (geo).
//
// Jitter (J rows): 4 s runs (steady samples, and the press machine's automatic cycle from step S4), the canvas's own arrow
// code driven frame by frame (Canvas.tsx flowArrowStep when the build has it, else the old code): arrow-speed change frame
// to frame (rms of Δspeed/speed), arrow steps that are not speed × frame time, part readout changes per part and second
// (20 Hz redraw), line colour steps (5° hue / 3 % lightness) per line and second.
// ONLY=<regex> runs some rows; NN=off runs with the line networks off; SHOW=1 prints the offending lines; SHOW_TOG=<regex>
// prints every on / off change of the lines named.
import * as S from '@app/store';
import * as SimMod from '@app/designer/sim';
import * as PS from '@app/plc/state';
import { CoreSim, useCore } from '@app/engine/coresim';
import * as CS from '@app/engine/coresim';
import '@app/elec/esim';
import * as E from '@app/designer/elec';
import { geomOf, portWorld } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { livePts, endPos } from '@app/designer/model';
import { sampleProject } from '@app/project';
import { SAMPLES } from '@app/symbols';
import { buildMachine } from '@app/machines';
import { signals } from '@app/plc/signals';
import { GOLDEN } from '../engine/golden_cases';
import { buildProject } from '../engine/golden_lib';
import { primeValves } from '../node/compare';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;
const RHO0 = 1.185;

// ---------- truth ----------
type Comp = { verts: string[]; edges: [string, number, number, number][]; inv: Float64Array[]; hyd: boolean };
function truthPlan(s: any) {
  const f = s.f; const rep = new Map<string, string>(); const portsAt = new Map<string, string[]>();
  for (const e of f.els) for (const [k, nn] of Object.entries(e.ports) as [string, number][]) { const raw = f.portRaw.get(e.key + ':' + k); if (!raw) continue; const kk = e.key + '|' + nn; (portsAt.get(kk) || portsAt.set(kk, []).get(kk)!).push(raw); }
  // ports of one part on the same net are one point of the line graph (the part joins them inside at one pressure)
  portsAt.forEach(l => l.forEach(r => rep.set(r, l[0])));
  const V = (k: string) => rep.get(k) ?? k;
  const E: [string, string, string, number][] = [];
  f.pipeEnds.forEach(([a, b]: [string, string], key: string) => { const A = f.pipeArea.get(key) || 1e-4, vol = f.pipeVol?.get(key) || A * 0.3; E.push([key, V(a), V(b), A * A * A / Math.max(vol, 1e-12)]); });
  let wmax = 0; E.forEach(e => { wmax = Math.max(wmax, e[3]); });
  f.links.forEach(([a, b]: [string, string], i: number) => E.push(['L' + i, V(a), V(b), wmax * 1e3 || 1]));
  // components
  const par = new Map<string, string>(); const find = (x: string): string => { while (par.get(x) !== x) { const p = par.get(par.get(x)!)!; par.set(x, p); x = p; } return x; };
  E.forEach(([, a, b]) => { if (!par.has(a)) par.set(a, a); if (!par.has(b)) par.set(b, b); const ra = find(a), rb = find(b); if (ra !== rb) par.set(ra, rb); });
  const byRoot = new Map<string, { verts: string[]; edges: [string, string, string, number][] }>();
  par.forEach((_, v) => { const r = find(v); (byRoot.get(r) || byRoot.set(r, { verts: [], edges: [] }).get(r)!).verts.push(v); });
  E.forEach(e => byRoot.get(find(e[1]))!.edges.push(e));
  const comps: Comp[] = [];
  byRoot.forEach(({ verts, edges }) => {
    const ix = new Map(verts.map((v, i) => [v, i] as [string, number])); const n = verts.length - 1; // last vertex grounded
    const L = Array.from({ length: n }, () => new Float64Array(n));
    for (const [, a, b, w] of edges) { const i = ix.get(a)!, j = ix.get(b)!; if (i === j) continue; if (i < n) L[i][i] += w; if (j < n) L[j][j] += w; if (i < n && j < n) { L[i][j] -= w; L[j][i] -= w; } }
    // inverse by Gauss–Jordan (once per run; the net's topology does not change)
    const inv = Array.from({ length: n }, (_, i) => { const r = new Float64Array(n); r[i] = 1; return r; });
    for (let c = 0; c < n; c++) { let pr = c; for (let r = c + 1; r < n; r++) if (Math.abs(L[r][c]) > Math.abs(L[pr][c])) pr = r; [L[c], L[pr]] = [L[pr], L[c]]; [inv[c], inv[pr]] = [inv[pr], inv[c]];
      const d = L[c][c] || 1e-30; for (let k = 0; k < n; k++) { L[c][k] /= d; inv[c][k] /= d; }
      for (let r = 0; r < n; r++) { if (r === c) continue; const m = L[r][c]; if (!m) continue; for (let k = 0; k < n; k++) { L[r][k] -= m * L[c][k]; inv[r][k] -= m * inv[c][k]; } } }
    const nn = f.pipeNode.get(edges.find(e => !e[0].startsWith('L'))?.[0] ?? '') ?? 0;
    comps.push({ verts, edges: edges.map(([k, a, b, w]) => [k, ix.get(a)!, ix.get(b)!, w]), inv, hyd: !!s.hyd[nn] });
  });
  const byKey = new Map<string, any>(f.els.map((e: any) => [e.key, e]));
  return { comps, portsAt, byKey };
}
/** true path flow in every line (m³/s oil, kg/s air; + = from its a end to its b end) */
function truthFlows(s: any, T: ReturnType<typeof truthPlan>) {
  const f = s.f; s.qOf(''); const lay: any[] = s.lay; const sto: Float64Array = s.storageRate(); const C: Float64Array = s.C;
  const d = new Map<string, number>(); const add = (k: string, v: number) => d.set(k, (d.get(k) || 0) + v);
  for (const c of lay) { const q = s.qOf(c.key); if (!q) continue; let fe = T.byKey.get(c.key); if (!fe && c.key.includes(':') && !/^(gnd|vent):/.test(c.key)) fe = T.byKey.get(c.key.slice(0, c.key.lastIndexOf(':'))); if (!fe) continue;
    c.nodes.forEach((nn: number, a: number) => { if (nn < 0 || nn >= f.n) return; const l = T.portsAt.get(fe.key + '|' + nn); if (l) add(l[0], q[a] || 0); });
    const ca = s.capOf(c.key); if (ca) for (const [nn, cc] of ca) { if (nn < 0 || nn >= f.n || !(C[nn] > 0)) continue; const l = T.portsAt.get(fe.key + '|' + nn); if (l) add(l[0], -cc * (sto[nn] || 0) / C[nn]); } }
  const out = new Map<string, number>();
  for (const cp of T.comps) {
    const dv = cp.verts.map(v => d.get(v) || 0); let P = 0, N = 0; dv.forEach(x => { if (x > 0) P += x; else N -= x; });
    if (P > N && P > 0) { const k = N / P; dv.forEach((x, i) => { if (x > 0) dv[i] = x * k; }); } else if (N > P && N > 0) { const k = P / N; dv.forEach((x, i) => { if (x < 0) dv[i] = x * k; }); }
    const n = cp.verts.length - 1; const phi = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) { let a = 0; const r = cp.inv[i]; for (let j = 0; j < n; j++) a += r[j] * dv[j]; phi[i] = a; }
    // dv = what the parts send in; L·φ = dv; flow a → b = w·(φ_a − φ_b)
    for (const [k, i, j, w] of cp.edges) if (!k.startsWith('L')) out.set(k, w * (phi[i] - phi[j]));
  }
  return out;
}

// ---------- line names ----------
function namer(s: any) {
  const f = s.f; const byRaw = new Map<string, string>();
  f.els.forEach((e: any) => Object.keys(e.ports).forEach(k => { const raw = f.portRaw.get(e.key + ':' + k); if (raw) byRaw.set(raw, e.tag + '.' + (e.g.ports.find((q: any) => q.key === k)?.name || k)); }));
  const nm = (r: string) => byRaw.get(r) || (/\|j:/.test(r) ? 'J' : /\|c:/.test(r) ? 'X(' + r.split(':').pop() + ')' : '?');
  return (key: string) => { const [a, b] = f.pipeEnds.get(key) || ['', '']; return nm(a) + '-' + nm(b); };
}

type Stat = { frames: number; lines: number; ghost: number; wrong: number; missed: number; blips: number; toggles: number; reversals: number; bad: Record<string, string> };
function tracker(s: any) {
  const T = truthPlan(s); const name = namer(s); const sm = new Map<string, number>(), slow = new Map<string, number>(); const since = new Map<string, number>(); let tPrev = s.t;
  const st: Stat = { frames: 0, lines: s.f.pipeEnds.size, ghost: 0, wrong: 0, missed: 0, blips: 0, toggles: 0, reversals: 0, bad: {}, perLine: {} } as any; const onPrev = new Map<string, number>();
  const arrowOf = (CS as any).arrowOf;
  const look = () => {
    const tr = truthFlows(s, T); const dt = Math.max(0, s.t - tPrev); tPrev = s.t; const al = dt > 0 ? 1 - Math.exp(-dt / 0.05) : 1; st.frames++;
    const a2 = dt > 0 ? 1 - Math.exp(-dt / 0.4) : 1;
    tr.forEach((q, key) => { const p0 = sm.get(key); const v = p0 == null ? q : p0 + al * (q - p0); sm.set(key, v); const s0 = slow.get(key); const vs = s0 == null ? q : s0 + a2 * (q - s0); slow.set(key, vs);
      const nn = s.f.pipeNode.get(key); const sc = s.hyd[nn] ? 60000 : 60000 / RHO0; const tq = v * sc, ti = q * sc; const sd = arrowOf(s, key);
      // the instantaneous and the 50 ms truth must agree (a flow that has just stopped or started is no wrong line while the average lags)
      const kind = sd !== 0 && Math.abs(tq) < 0.05 && Math.abs(ti) < 0.05 ? 'ghost' : sd !== 0 && Math.sign(tq) !== sd && Math.sign(ti) !== sd && Math.abs(ti) >= 0.05 ? 'wrong' : sd === 0 && Math.abs(tq) > 0.6 && Math.abs(ti) > 0.6 && Math.abs(vs * sc) > 0.6 ? 'missed' : '';
      const k2 = key + '#' + kind;
      // on / off changes of the arrow (each one a blink on the screen) and short disagreements (blips under 0.15 s)
      { const o = onPrev.get(key) ?? 0; if (sd !== o) { st.toggles++; if (o && sd && o !== sd) st.reversals++; const nk = name(key); (st as any).perLine[nk] = ((st as any).perLine[nk] || 0) + 1; if (env.SHOW_TOG && new RegExp(env.SHOW_TOG).test(nk)) console.log('tog', nk, s.t.toFixed(3), o, '->', sd, 'true', tq.toFixed(3), 'now', ti.toFixed(3)); } onPrev.set(key, sd); }
      if (kind) { st.blips++; if (env.SHOW_BLIPS && kind !== 'missed') console.log('blip', name(key), kind, s.t.toFixed(3), 'true', tq.toFixed(3), 'now', ti.toFixed(3), 'shown', ((s.pipeQ.get(key) || 0) * sc).toFixed(3)); }
      if (!kind) { for (const x of ['ghost', 'wrong', 'missed']) since.delete(key + '#' + x); return; }
      if (!since.has(k2)) since.set(k2, s.t);
      if (s.t - since.get(k2)! >= 0.15) { (st as any)[kind]++; const nmk = name(key) + ' ' + kind; if (!st.bad[nmk]) st.bad[nmk] = `t ${s.t.toFixed(2)} true ${tq.toFixed(2)} now ${ti.toFixed(2)} shown ${((s.pipeQ.get(key) || 0) * sc).toFixed(2)} tree ${s.qShow.has(key) ? (s.qShow.get(key) * sc).toFixed(2) : 'none'} [${key}]`; }
    });
  };
  return { look, st, T };
}

// ---------- frames ----------
let seed = 11; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
const frameDt = () => { const r = rnd(); return r < 0.02 ? 0.05 : (8 + 25 * rnd()) / 1000; };

export async function run(api: any, { appDir }: any) {
  primeValves(api); const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {};
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(env.WASM || appDir + '/assets/engine/hydra_core.wasm')));
  const base = S.settings.value; S.settings.value = { ...base, elecSolver: false, ...(env.NN === 'off' ? { solver: { ...base.solver, nn: { flow: false, smooth: false } } } : {}) } as any;
  const R: any[] = []; const only = env.ONLY ? new RegExp(env.ONLY) : null;
  const so = S.settings.value.solver as any;
  const mk = (p: any, shId: string) => { const s: any = new CoreSim(p, shId, { beta: 1.4e9, rho: so.density || 870, pilotAuto: so.pilotAuto !== false }, so); try { (SimMod as any).ENGINE && attach(s, p, shId); } catch { } return s; };
  const attach = (s: any, p: any, shId: string) => { const { attachNets } = NNS; attachNets(s, so, false, p, shId); };
  const frame = (s: any) => { const w = frameDt(); s.run(w, 1e9); s.measure(); return w; };
  const runFor = (s: any, sec: number, tk: any) => { const t0 = s.t; while (s.t - t0 < sec && !s.coreError) { frame(s); tk.look(); } };
  const record = (name: string, tk: any, extra: any = {}) => { const st = tk.st as Stat; const n = st.ghost + st.wrong + st.missed;
    if (env.SHOW && n) console.log(name, JSON.stringify(st.bad, null, 1));
    R.push({ name, ok: n === 0, frames: st.frames, lines: st.lines, ghost: st.ghost, wrong: st.wrong, missed: st.missed, blips: st.blips, toggles: st.toggles, reversals: st.reversals, perLine: Object.fromEntries(Object.entries((st as any).perLine).sort((a: any, b: any) => b[1] - a[1]).slice(0, 15)), bad: st.bad, ...extra }); };
  const valvesOf = (s: any) => s.els.filter((e: any) => e.kind === 'valve' && typeof e.command === 'function' && e.n >= 2);
  // drive every valve: rest, one side, rest, the other side, rest (each long enough for the actuators to move and stop)
  const cycle = (s: any, tk: any, hold = 1.2) => { runFor(s, 0.8, tk); const vs = valvesOf(s);
    for (const side of [0, -1]) { vs.forEach((v: any) => { try { v.command(side === 0 ? (v.rest === 0 ? v.n - 1 : 0) : (v.rest === v.n - 1 ? 0 : v.n - 1)); } catch { } }); runFor(s, hold, tk);
      vs.forEach((v: any) => { try { v.command(v.rest); } catch { } }); runFor(s, 0.5, tk); } };
  const noElec = (p: any) => { E.elecSheets(p).forEach(sh => { delete p.circuits[sh.id]; Object.values(p.nodes).forEach((x: any) => { x.children = (x.children || []).filter((c: string) => c !== sh.id); }); delete p.nodes[sh.id]; }); return p; };

  // ---- 1. sample circuits ----
  for (const sm of SAMPLES) { let p: any; try { p = noElec(sampleProject(sm.id)); } catch { continue; }
    for (const sh of E.fluidSheets(p)) { const name = `sample ${sm.id} / ${sh.name}`; if (only && !only.test(name)) continue;
      let s: any; try { s = mk(p, sh.id); } catch (e: any) { R.push({ name, ok: false, err: String(e?.message || e) }); continue; }
      const tk = tracker(s); cycle(s, tk); record(name, tk); s.destroy(); } }
  // ---- 2. golden circuits (their own steps) ----
  const posOf = (n: number, rest: number, pos: any) => pos === 'a' ? 0 : pos === 'b' ? n - 1 : pos === 'rest' ? rest : pos === 'on' ? (n === 2 ? 1 - rest : pos) : pos;
  for (const gc of GOLDEN as any[]) { if (gc.plc) continue; const name = `golden ${gc.id} ${gc.name}`; if (only && !only.test(name)) continue;
    let s: any; try { const { p, shId } = buildProject(gc); s = mk(p, shId); } catch (e: any) { R.push({ name, ok: false, err: String(e?.message || e) }); continue; }
    const tk = tracker(s); const byTag = (t: string) => s.els.find((e: any) => e.tag === t);
    try { for (const stp of gc.steps) {
      if ('t' in stp) runFor(s, Math.min(stp.t, 6), tk);
      else if ('wait' in stp) { const el = byTag(stp.wait); const t0 = s.t; const ok = () => { const x = el.state.x * 1000; return stp.ge != null ? x >= stp.ge : x <= stp.le; }; while (!ok() && s.t - t0 < Math.min(stp.max, 8) && !s.coreError) { frame(s); tk.look(); } }
      else if ('cmd' in stp) { const v = byTag(stp.cmd); v.command(posOf(v.n, v.rest, stp.pos)); }
      else if ('live' in stp) { const [tag, nm, v] = stp.live; const L = s.live.get(byTag(tag).key)?.[nm]; if (L) L.set(v); }
      else if ('toggle' in stp) s.toggle(byTag(stp.toggle).key);
    } } catch (e: any) { R.push({ name, ok: false, err: String(e?.message || e) }); s.destroy(); continue; }
    record(name, tk); s.destroy(); }
  // ---- 3. built rigs ----
  for (const rig of RIGS()) { const name = 'rig ' + rig.name; if (only && !only.test(name)) continue;
    let s: any, b: { p: any; shId: string }; try { b = rig.build(); s = mk(b.p, b.shId); } catch (e: any) { R.push({ name, ok: false, err: String(e?.message || e) }); continue; }
    const tk = tracker(s); cycle(s, tk, rig.hold || 1.2); const geo = rig.geo ? geoCheck(b.p.circuits[b.shId]) : undefined; record(name, tk, geo ? { geo } : {}); if (geo && geo !== 'ok') R[R.length - 1].ok = false; s.destroy(); }
  // ---- 4. the 400 kN press machine (PLC cycle: homing, then one automatic cycle), assemblies expanded and collapsed ----
  for (const mode of ['expanded', 'collapsed']) { const name = `machine m01 press, ${mode}`; if (only && !only.test(name)) continue;
    try { const p: any = buildMachine('m01_press');
      if (mode === 'collapsed') Object.values(p.circuits).forEach((c: any) => (c.components || []).forEach((x: any) => { if (/^asmx:/.test(x.ref)) x.ref = 'asm:' + x.ref.slice(5); }));
      S.project.value = p; const progId = PS.activeProgId(p)!; const T = signals(p); const startId = ([...T.byId.values()].find((x: any) => x.tag === '0S2') as any).id;
      PS.run(progId); const rt = (PS.RT.value as any).rt; const s: any = SimMod.SIM; const tk = tracker(s);
      const until = (cond: () => boolean, tMax: number) => { const t0 = s.t; while (!cond() && s.t - t0 < tMax && !s.coreError) { const w = frameDt(); SimMod.drivesTick(w); s.run(w, 1e9); s.measure(); tk.look(); } };
      const press = (on: boolean) => PS.setInput(progId, startId, on);
      until(() => false, 0.5); rt.v.v_mode = 2; press(true); until(() => false, 0.2); press(false); until(() => !!rt.v.v_homed, 60);
      rt.v.v_mode = 0; until(() => false, 0.2); press(true); until(() => false, 0.2); press(false);
      until(() => rt.seqs['AUTO']?.cur === 'S6', 40); until(() => false, 1.5);
      record(name, tk, { sheet: p.nodes[s.sheet]?.name, nets: s.n, t: +s.t.toFixed(2), err: s.coreError || undefined }); try { PS.stop?.(progId); } catch { } SimMod.simStop(); }
    catch (e: any) { R.push({ name, ok: false, err: String(e?.stack || e).slice(0, 400) }); try { SimMod.simStop(); } catch { } } }

  // ---- 5. jitter on steady runs ----
  const J = await jitter(mk, noElec, only);
  S.settings.value = base;
  const fl = R.filter(r => !r.ok);
  const tot = (k: string) => R.reduce((a, r) => a + (r[k] || 0), 0);
  return { summary: { circuits: R.length, failed: fl.length, ghost: tot('ghost'), wrong: tot('wrong'), missed: tot('missed'), frames: tot('frames'), blips: tot('blips'), toggles: tot('toggles'), reversals: tot('reversals'),
    fails: fl.map(r => r.name + ' :: ' + (r.err || JSON.stringify(r.bad)).slice(0, 500)), jitter: J.summary }, rows: R, jitter: J.rows, failed: fl.length + J.failed };
}

// ---------- built rigs ----------
type Rig = { name: string; build: () => { p: any; shId: string }; hold?: number; geo?: boolean };
type PD = [key: string, ref: string, values?: any, x?: number, y?: number, rot?: number, mirror?: boolean];
function sheetOf(parts: PD[], lines: [string, string][], juncs: Record<string, [number, number]> = {}, type = 'hydraulic') {
  const g: any = { id: 900, name: 'rig', type, parts: [], lines: [], steps: [], probes: [], check: () => ({ ok: true, msg: '' }) };
  const { p, shId } = buildProject(g); const sh = p.circuits[shId]; const ids: Record<string, string> = {};
  parts.forEach(([k, ref, values, x, y, rot, mirror], i) => { const id = 'c' + k; ids[k] = id; sh.components.push({ id, ref, tag: k, x: x ?? 40 + (i % 6) * 45, y: y ?? 40 + Math.floor(i / 6) * 60, rot: rot || 0, mirror: !!mirror, values: { ...defaults(geomOf(ref)), ...(values || {}) } }); });
  Object.entries(juncs).forEach(([k, [x, y]]) => sh.junctions.push({ id: 'j' + k, x, y }));
  const end = (s: string) => { if (juncs[s]) return { e: { j: 'j' + s }, pt: juncs[s] }; const [k, port] = s.split('.'); const c = sh.components.find((q: any) => q.id === ids[k]); const gg: any = geomOf(c.ref); const pp = gg.ports.find((q: any) => q.key === port || q.name === port); if (!pp) throw new Error('no port ' + s); const w = portWorld(c, pp); return { e: { c: c.id, p: pp.key }, pt: [w.x, w.y] }; };
  lines.forEach(([a, b], i) => { const A = end(a), B = end(b); sh.pipes.push({ id: 'p' + i, kind: 'work', a: A.e, b: B.e, pts: [A.pt, B.pt], size: '16 mm' }); });
  return { p, shId };
}
const HPU: PD[] = [['P1', 'std:h_pump_fixed'], ['R1', 'std:h_relief', { set: 100e5 }], ['T1', 'std:h_tank'], ['T2', 'std:h_tank'], ['T3', 'std:h_tank']];
function RIGS(): Rig[] {
  return [
    // a cross (4 lines) at the pump: relief, valve, gauge
    { name: 'cross junction (4 lines): pump, relief, valve, gauge', build: () => sheetOf([...HPU, ['V1', 'std:v_43_closed'], ['C1', 'std:h_cyl_double', { stroke: 0.4 }], ['G1', 'std:h_gauge']],
      [['P1.S', 'T1.T'], ['P1.P', 'J1'], ['J1', 'R1.P'], ['J1', 'V1.P'], ['J1', 'G1.1'], ['R1.T', 'T2.T'], ['V1.T', 'T3.T'], ['V1.A', 'C1.A'], ['V1.B', 'C1.B']], { J1: [120, 20] }) },
    // tees in series: P line tees to the relief, then to a second valve; return lines tee into one tank line
    { name: 'tees in series, two valves, shared return', build: () => sheetOf([...HPU, ['V1', 'std:v_43_closed'], ['V2', 'std:v_43_closed'], ['C1', 'std:h_cyl_double', { stroke: 0.4 }], ['C2', 'std:h_cyl_double', { stroke: 0.6 }]],
      [['P1.S', 'T1.T'], ['P1.P', 'J1'], ['J1', 'R1.P'], ['J1', 'J2'], ['J2', 'V1.P'], ['J2', 'V2.P'], ['R1.T', 'T2.T'], ['V1.T', 'J3'], ['V2.T', 'J3'], ['J3', 'T3.T'], ['V1.A', 'C1.A'], ['V1.B', 'C1.B'], ['V2.A', 'C2.A'], ['V2.B', 'C2.B']], { J1: [100, 20], J2: [140, 20], J3: [140, 120] }) },
    // parallel branches: one valve drives two cylinders through tees
    { name: 'parallel cylinders on one valve (tees on A and B)', build: () => sheetOf([...HPU, ['V1', 'std:v_43_closed'], ['C1', 'std:h_cyl_double', { stroke: 0.4 }], ['C2', 'std:h_cyl_double', { stroke: 0.4, bore: 0.05 }]],
      [['P1.S', 'T1.T'], ['P1.P', 'R1.P'], ['P1.P', 'V1.P'], ['R1.T', 'T2.T'], ['V1.T', 'T3.T'], ['V1.A', 'JA'], ['JA', 'C1.A'], ['JA', 'C2.A'], ['V1.B', 'JB'], ['JB', 'C1.B'], ['JB', 'C2.B']], { JA: [150, 30], JB: [170, 30] }) },
    // a closed loop: the P line runs as a ring (two lines between J1 and J2)
    { name: 'closed loop (ring main J1 = J2 twice, then a triangle J2-J3-J4)', build: () => sheetOf([...HPU, ['V1', 'std:v_43_closed'], ['C1', 'std:h_cyl_double', { stroke: 0.4 }]],
      [['P1.S', 'T1.T'], ['P1.P', 'J1'], ['J1', 'R1.P'], ['J1', 'J2'], ['J1', 'J2'], ['J2', 'J3'], ['J3', 'J4'], ['J4', 'J2'], ['J4', 'V1.P'], ['R1.T', 'T2.T'], ['V1.T', 'T3.T'], ['V1.A', 'C1.A'], ['V1.B', 'C1.B']], { J1: [100, 20], J2: [130, 20], J3: [150, 10], J4: [150, 30] }) },
    // mirrored and rotated parts (valve rotated 90° and mirrored, cylinder rotated 180°, pump mirrored)
    { name: 'mirrored / rotated valve, cylinder and pump', geo: true, build: () => sheetOf([['P1', 'std:h_pump_fixed', {}, 40, 120, 90, true], ['R1', 'std:h_relief', { set: 100e5 }, 90, 100, 270, false], ['T1', 'std:h_tank', {}, 40, 160], ['T2', 'std:h_tank', {}, 90, 160], ['T3', 'std:h_tank', {}, 150, 160],
      ['V1', 'std:v_43_closed', {}, 150, 100, 90, true], ['C1', 'std:h_cyl_double', { stroke: 0.4 }, 160, 30, 180, true]],
      [['P1.S', 'T1.T'], ['P1.P', 'J1'], ['J1', 'R1.P'], ['J1', 'V1.P'], ['R1.T', 'T2.T'], ['V1.T', 'T3.T'], ['V1.A', 'C1.A'], ['V1.B', 'C1.B']], { J1: [110, 80] }) },
    // lines drawn the other way round (b end at the pump): direction must still follow the flow
    { name: 'lines drawn backwards (b end at the source)', build: () => sheetOf([...HPU, ['V1', 'std:v_43_closed'], ['C1', 'std:h_cyl_double', { stroke: 0.4 }]],
      [['T1.T', 'P1.S'], ['J1', 'P1.P'], ['R1.P', 'J1'], ['V1.P', 'J1'], ['T2.T', 'R1.T'], ['T3.T', 'V1.T'], ['C1.A', 'V1.A'], ['C1.B', 'V1.B']], { J1: [120, 20] }) },
    // two lines on one port (no junction), and a junction with only two lines
    { name: 'two lines on one port, two-line junction', build: () => sheetOf([...HPU, ['V1', 'std:v_43_closed'], ['C1', 'std:h_cyl_double', { stroke: 0.4 }]],
      [['P1.S', 'T1.T'], ['P1.P', 'R1.P'], ['P1.P', 'J1'], ['J1', 'V1.P'], ['R1.T', 'T2.T'], ['V1.T', 'T3.T'], ['V1.A', 'C1.A'], ['V1.B', 'C1.B']], { J1: [120, 20] }) },
    // pneumatic: 5/2 valve, two exhausts piped to one silencer through a tee, a cylinder
    { name: 'pneumatic 5/2, exhausts teed to one silencer', build: () => sheetOf([['S1', 'std:p_compressor'], ['V1', 'std:v_p52'], ['C1', 'std:h_cyl_double', { stroke: 0.2 }], ['X1', 'std:p_silencer']],
      [['S1.1', 'V1.1'], ['V1.2', 'C1.A'], ['V1.4', 'C1.B'], ['V1.3', 'J1'], ['V1.5', 'J1'], ['J1', 'X1.3']], { J1: [150, 120] }, 'pneumatic') },
  ];
}
// the drawn line starts at its a end and ends at its b end (else the arrows would point the wrong way on the screen)
function geoCheck(sh: any): string | string[] {
  if (!sh) return ['no sheet']; const out: string[] = [];
  sh.pipes.forEach((pp: any) => { const pts = livePts(sh, pp); const a = endPos(sh, pp.a), b = endPos(sh, pp.b);
    if (a && Math.hypot(pts[0][0] - a.x, pts[0][1] - a.y) > 0.01) out.push(pp.id + ' start not at a'); if (b && Math.hypot(pts[pts.length - 1][0] - b.x, pts[pts.length - 1][1] - b.y) > 0.01) out.push(pp.id + ' end not at b'); });
  return out.length ? out : 'ok';
}

// ---------- jitter ----------
import * as NNS from '@app/neural/setup';
async function jitter(mk: any, noElec: any, only: RegExp | null) {
  const rows: any[] = []; const CV: any = await import('@app/designer/Canvas');
  const step = CV.flowArrowStep as undefined | ((k: string, q: number, vel: number, now: number, sim: any, gap?: number) => { ph: number; sp: number });
  const fmtRead = (s: any) => { const o: Record<string, string> = {}; s.els.forEach((e: any) => { try { const r = e.read?.(s); if (r?.text) o[e.key] = r.text; } catch { } }); return o; };
  const pColor = SimMod.pColor; const GAP = 25;
  // the old arrow code (Canvas.tsx before this change): phase += speed of this frame × frame time
  const OLD = new Map<string, { ph: number; t: number }>();
  const oldStep = (k: string, q: number, vel: number, now: number) => { const sp = 6 + 14 * Math.min(vel, 6); let A = OLD.get(k); if (!A) { A = { ph: 0, t: now }; OLD.set(k, A); } if (!q) { OLD.delete(k); return { ph: 0, sp }; } A.ph = (A.ph + Math.max(0, now - A.t) * sp) % GAP; A.t = now; return { ph: A.ph, sp }; };
  type Case = [string, () => { s: any; adv: (w: number) => void; done?: () => void }];
  const plain = (build: () => { p: any; shId: string }, act: (s: any) => void) => () => { const { p, shId } = build(); S.project.value = p; const s: any = mk(p, shId);
    const t0 = s.t; while (s.t - t0 < 1.0) { s.run(0.016, 1e9); s.measure(); } act(s); { const t1 = s.t; while (s.t - t1 < 0.6) { s.run(0.016, 1e9); s.measure(); } }
    return { s, adv: (w: number) => { s.run(w, 1e9); s.measure(); }, done: () => s.destroy() }; };
  const cases: Case[] = [
    ['s_basic_cyl idle (pump over relief)', plain(() => { const p = noElec(sampleProject('s_basic_cyl')); return { p, shId: E.fluidSheets(p)[0].id }; }, () => { })],
    ['s_basic_cyl cylinder moving (long stroke)', plain(() => { const p = noElec(sampleProject('s_basic_cyl')); const sh = E.fluidSheets(p)[0]; const c: any = sh.components.find((x: any) => x.tag === '1A1'); c.values = { ...c.values, stroke: 3.0 }; return { p, shId: sh.id }; },
      (s: any) => { const v = s.els.find((e: any) => e.kind === 'valve' && typeof e.command === 'function'); v.command(0); })],
    ['s_meter_out cylinder moving', plain(() => { const p = noElec(sampleProject('s_meter_out')); const sh = E.fluidSheets(p)[0]; sh.components.filter((x: any) => /cyl/.test(x.ref)).forEach((c: any) => { c.values = { ...c.values, stroke: 3.0 }; }); return { p, shId: sh.id }; },
      (s: any) => { const v = s.els.find((e: any) => e.kind === 'valve' && typeof e.command === 'function'); v.command(0); })],
    ['s_pneu_recip idle', plain(() => { const p = noElec(sampleProject('s_pneu_recip')); return { p, shId: E.fluidSheets(p)[0].id }; }, () => { })],
    // the press machine pressing (PLC automatic cycle, from step S4): the descent with the counterbalance pulsing
    ['m01 press machine, automatic cycle from S4', () => { const p: any = buildMachine('m01_press'); S.project.value = p; const progId = PS.activeProgId(p)!; const T = signals(p); const startId = ([...T.byId.values()].find((x: any) => x.tag === '0S2') as any).id;
      PS.run(progId); const rt = (PS.RT.value as any).rt; const s: any = SimMod.SIM; const adv = (w: number) => { SimMod.drivesTick(w); s.run(w, 1e9); s.measure(); };
      const until = (cond: () => boolean, tMax: number) => { const t0 = s.t; while (!cond() && s.t - t0 < tMax && !s.coreError) adv(0.016); };
      const press = (on: boolean) => PS.setInput(progId, startId, on);
      until(() => false, 0.5); rt.v.v_mode = 2; press(true); until(() => false, 0.2); press(false); until(() => !!rt.v.v_homed, 60);
      rt.v.v_mode = 0; until(() => false, 0.2); press(true); until(() => false, 0.2); press(false); until(() => rt.seqs['AUTO']?.cur === 'S4', 30);
      return { s, adv, done: () => SimMod.simStop() }; }],
  ];
  for (const [name, make] of cases) { if (only && !only.test('jitter ' + name)) continue;
    let C: any; try { C = make(); } catch (e: any) { rows.push({ name: 'jitter ' + name, err: String(e?.message || e) }); continue; } const s = C.s; OLD.clear();
    // 4 s of frames at uneven times (8 … 33 ms, now and then a 50 ms pause), wall clock = sim time (speed 1)
    let wall = 0; const per = new Map<string, { sp: number[]; dph: number[]; exp: number[] }>(); let rdCh = 0, colCh = 0; let rdPrev = fmtRead(s); const colPrev = new Map<string, string>(); let frames = 0; const ph0 = new Map<string, number>();
    const tStart = s.t;
    while (s.t - tStart < 4.0 && !s.coreError) { const w = frameDt(); C.adv(w); wall += w; frames++;
      const pp: Float64Array = s.pShow?.length ? s.pShow : s.p;
      s.f.pipeEnds.forEach((_: any, k: string) => { const q = s.pipeQ.get(k) || 0; const vel = s.pipeV.get(k) || 0; let r = per.get(k); if (!r) { r = { sp: [], dph: [], exp: [] }; per.set(k, r); }
        const a = step ? step(k, q, vel, wall, s, GAP) : oldStep(k, q, vel, wall); if (!q) { ph0.delete(k); return; }
        const prev = ph0.get(k); if (prev != null) { r.sp.push(a.sp); let d = a.ph - prev; if (d < -GAP / 2) d += GAP; r.dph.push(d); r.exp.push(a.sp * Math.min(w, 0.1)); } ph0.set(k, a.ph);
        const hs = /hsl\((\d+) (\d+)% (\d+)%\)/.exec(pColor(pp[s.f.pipeNode.get(k)], Math.max(s.maxP, 1e5))); const c = hs ? Math.round(+hs[1] / 5) + ':' + Math.round(+hs[3] / 3) : '';
        if (colPrev.has(k) && colPrev.get(k) !== c) colCh++; colPrev.set(k, c); });
      if (frames % 3 === 0) { const rd = fmtRead(s); for (const k in rd) if (rdPrev[k] != null && rdPrev[k] !== rd[k]) rdCh++; rdPrev = rd; } // readouts redraw at 20 Hz
    }
    // arrow speed: rms of its relative change frame to frame; arrow position: rms of (step − speed × frame time) / (speed × frame time)
    let n = 0, sv = 0, pv = 0, lines = 0; per.forEach(r => { if (r.sp.length < 3) return; lines++; for (let i = 1; i < r.sp.length; i++) { const a = r.sp[i - 1], b = r.sp[i]; sv += ((b - a) / Math.max(a, 1e-9)) ** 2; n++; }
      for (let i = 0; i < r.dph.length; i++) pv += ((r.dph[i] - r.exp[i]) / Math.max(r.exp[i], 1e-9)) ** 2; });
    // line colour changes: steps of 5° in hue or 3 % in lightness (what the eye sees), per line and second
    const secs = s.t - tStart;
    rows.push({ name: 'jitter ' + name, frames, lines, speedRmsPct: +(100 * Math.sqrt(sv / Math.max(1, n))).toFixed(3), posRmsPct: +(100 * Math.sqrt(pv / Math.max(1, n))).toFixed(3), readoutChangesPerPartPerS: +(rdCh / secs / Math.max(1, s.els.filter((e: any) => e.read).length)).toFixed(3), colourChangesPerLinePerS: +(colCh / secs / Math.max(1, s.f.pipeEnds.size)).toFixed(3) });
    try { C.done?.(); } catch { } }
  return { rows, failed: rows.filter(r => r.err).length, summary: rows.map(r => r.err ? r.name + ': ' + r.err : `${r.name}: arrow speed ${r.speedRmsPct} %/frame, arrow step ${r.posRmsPct} %, readouts ${r.readoutChangesPerPartPerS}/part/s, colours ${r.colourChangesPerLinePerS}/line/s`) };
}
