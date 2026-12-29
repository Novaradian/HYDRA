// 0.8 technical preferences and sizing (Automation Studio style component data): for each parameter group a small
// circuit where changing the parameter changes hydra-core's result in the expected direction and by the expected amount
// (from the same law written out here), plus: defaults keep the 0.8 results bit for bit, the sizing sheets answer with
// the engine's laws, and the prime-mover model in designer/drives.ts agrees with hydra-core's (props/electric.rs).
// node tests/node/run.mjs app tests/engine/sizing.ts <out.json>    (env WASM = path of the hydra-core .wasm)
import { useCore } from '@app/engine/coresim';
import { sizeWith, sizingKind } from '@app/designer/sizing';
import { DriveSet, motorCurve, mSlip, mCurrent, mTn, protOf, tripTime } from '@app/designer/drives';
import { SizingSheet } from '@app/designer/sizing';
import { sampleProject } from '@app/project';
import { geomOf } from '@app/designer/geom';
import * as E from '@app/designer/elec';
import { h, render } from 'preact';

const env = (globalThis as any).process.env;
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const BAR = 1e5, PATM = 101325, LM = 1 / 60000;

type El = { key: string; tag: string; cls: string; id: string; name: string; values: any; ports: Record<string, number>; pdefs: any[]; valve?: any };
const el = (key: string, cls: string, id: string, ports: Record<string, number>, values: any = {}, extra: any = {}): El =>
  ({ key, tag: key, cls, id, name: id, values, ports, pdefs: Object.keys(ports).map(k => ({ key: k, name: k, role: '', x: 0 })), ...extra });
function circ(n: number, els: El[], settings: any = {}, vol?: number[], medium?: string[]) {
  const deg = Array(n).fill(0); els.forEach(e => Object.values(e.ports).forEach(nn => { if (nn >= 0) deg[nn]++; }));
  return { n, medium: medium || Array(n).fill('hydraulic'), vol: vol || Array(n).fill(0), deg, els, settings };
}
const tank = (nn = 0, v: any = {}) => el('T1', 'tank', 'h_tank', { '1': nn }, { vol: 0.06, temp: 313.15, ...v });
const pump = (s: number, p: number, v: any = {}, id = 'h_pump') => el('P1', 'pump', id, { S: s, P: p }, { vg: 16e-6, n: 1450, ev: 100, pstall: 1000 * BAR, ...v });
const relief = (p: number, t: number, set: number, v: any = {}) => el('V1', 'pressure', 'h_relief', { P: p, T: t }, { set, q: 120 * LM, dpr: 5 * BAR, ...v });

export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(env.WASM || appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const R: any[] = []; const check = (name: string, ok: boolean, info: any) => R.push({ name, ok: !!ok, info: JSON.stringify(info).slice(0, 900) });
  const near = (a: number, b: number, rel: number) => Math.abs(a - b) <= rel * Math.abs(b);
  const r3 = (x: any) => typeof x === "number" && Number.isFinite(x) ? +x.toPrecision(5) : x;
  // run a circuit and sample (t, state) every dt
  function sim(c: any, T: number, dt = 0.005, act?: (s: any, t: number) => void) {
    const s = core.create(c); const out: any[] = []; let t = 0;
    while (t < T - 1e-12) { act?.(s, t); const st = s.run(dt); t = st.t; out.push(st); }
    s.destroy(); return out;
  }
  const elst = (st: any, key: string) => st.els.find((x: any) => x.key === key)?.state;
  const firstT = (ss: any[], f: (st: any) => boolean) => { const x = ss.find(f); return x ? x.t : NaN; };

  // ---------- 0. defaults keep the 0.8 results bit for bit (every new field at its default value) ----------
  {
    const D: any = { effm: 'Constant (0.8)', evtab: [[0, 100], [300e5, 90]], emtab: [[0, 80], [300e5, 90]], nrate: 1450, kleak: 0, pctau: 0 };
    const base = () => circ(4, [tank(0), pump(0, 1, { ev: 95 }), relief(1, 0, 100 * BAR), el('H1', 'connection', 'h_hose', { '1': 1, '2': 2 }, { q: 150 * LM, dpr: 0.5 * BAR }),
      el('C1', 'cylinder', 'h_cyl_cush', { A: 2, B: 3 }, { bore: 0.063, rod: 0.036, stroke: 0.2, load: 50, friction: 400, cushion: 'Both ends' }), el('T2', 'tank', 'h_tank', { '1': 3 })], {}, [0, 1e-4, 1e-4, 1e-4]);
    const withDefs = () => { const c = base(); const P = c.els.find(e => e.key === 'P1')!; Object.assign(P.values, D);
      Object.assign(c.els.find(e => e.key === 'V1')!.values, { presp: 0, hyst: 0, ovm: 'Linear (rise at rated flow)', ovtab: [[0, 0], [1e-3, 3e5]] });
      Object.assign(c.els.find(e => e.key === 'H1')!.values, { lmodel: 'Rated flow (0.8)', lmat: 'Hose 1SN', llen: 2, lid: 0.0127, rough: 1.5e-6, lbw: 3.5e8 });
      Object.assign(c.els.find(e => e.key === 'C1')!.values, { fmodel: 'Constant (0.8)', fs: 500, fc: 350, vs: 0.01, fsp: 2, cushd: 0, cushcd: 0.7, kstop: 0, cstop: 0, mcase: '2 · pinned – pinned', lmount: 0.1, vtarget: 0.1 });
      Object.assign(c.els.find(e => e.key === 'T1')!.values, { area: 0, htc: 10 }); return c; };
    const a = sim(base(), 0.6, 0.01), b = sim(withDefs(), 0.6, 0.01);
    const same = JSON.stringify(a) === JSON.stringify(b);
    check('defaults: a circuit with every new field at its default value runs bit-identical to 0.8 (pump, relief, hose, cushioned cylinder, tank)', same, { steps: a.length, x: elst(a[a.length - 1], 'C1')?.x });
    const ps = (st: any) => st.p.map((x: number) => x.toFixed(6)).join(',');
    const c2 = base(); c2.settings = { fluid: 'Classic (0.8: constant bulk modulus)', air: 0 } as any; const b2 = sim(c2, 0.6, 0.01);
    check('defaults: Settings fluid "Classic" and 0 % air are the 0.8 fluid model', a.every((st, i) => ps(st) === ps(b2[i])), {});
  }

  // ---------- 1. fluid: presets, entrained air (effective bulk modulus), viscosity follows temperature ----------
  {
    // a pump fills 1 L of line: dp/dt = Q / (V / Be(p)) → time to 50 bar = (V/Q) ∫ dp / Be(p)
    const V = 1e-3, Q = 16e-6 * 1450 / 60;
    const mk = (st: any) => circ(2, [tank(0), pump(0, 1), relief(1, 0, 200 * BAR)], st, [0, V - 2e-5]);
    const t50 = (st: any) => firstT(sim(mk(st), 0.5, 0.0005), x => x.p[1] >= 50 * BAR);
    const be = (k: number, a: number, p: number) => { const pa = p + PATM; const eps = a / (1 - a) * PATM / pa; return (1 + eps) / (1 / k + eps / pa); };
    const tIdeal = (k: (p: number) => number, a: number) => { let s = 0; const N = 2000; for (let i = 0; i < N; i++) { const p = (i + 0.5) / N * 50 * BAR; s += 50 * BAR / N / be(k(p), a, p); } return V / Q * s; };
    const t0 = t50({}), tA = t50({ air: 1 }), tP = t50({ fluid: 'ISO VG 46 mineral oil (HLP)' });
    const e0 = tIdeal(() => 1.4e9, 0), eA = tIdeal(() => 1.4e9, 0.01), eP = tIdeal(p => 1.6e9 + 10 * p, 0);
    check('fluid: 1 % entrained air slows the pressure rise (effective bulk modulus), by the amount ∫dp/Be predicts (±3 %)', tA > 1.5 * t0 && near(tA / t0, eA / e0, 0.03), { t0: r3(t0), tAir: r3(tA), ratio: r3(tA / t0), expected: r3(eA / e0) });
    check('fluid: ISO VG 46 preset (K 1.6 GPa + 10 p) rises faster than the classic 1.4 GPa, as predicted (±3 %)', tP < t0 && near(tP / t0, eP / e0, 0.03), { tPreset: r3(tP), ratio: r3(tP / t0), expected: r3(eP / e0) });
    // viscosity follows the grade and the temperature: a pump with ηv 90 % (0.8 law: leak ∝ Δp / vf) delivers less with thinner oil
    const qAt = (st: any, temp = 313.15) => { const c = circ(2, [tank(0, { temp }), pump(0, 1, { ev: 90 }), relief(1, 0, 200 * BAR)], st, [0, 1e-4]); const ss = sim(c, 0.4, 0.01); return elst(ss[ss.length - 1], 'P1').q; };
    const q22 = qAt({ fluid: 'ISO VG 22 mineral oil (HLP)' }), q68 = qAt({ fluid: 'ISO VG 68 mineral oil (HLP)' }), q46cold = qAt({ fluid: 'ISO VG 46 mineral oil (HLP)' }, 293.15), q46 = qAt({ fluid: 'ISO VG 46 mineral oil (HLP)' });
    check('fluid: thinner oil leaks more (VG 22 < VG 46 < VG 68 delivery), cold oil leaks less', q22 < q46 && q46 < q68 && q46cold > q46, { q22: r3(q22 / LM), q46: r3(q46 / LM), q68: r3(q68 / LM), q46at20C: r3(q46cold / LM) });
  }

  // ---------- 2. pumps: efficiency curves, speed, leakage coefficient, torque, compensator response ----------
  {
    const mk = (pv: any, n = 1450) => circ(2, [tank(0), pump(0, 1, { n, ...pv }), relief(1, 0, 200 * BAR, { dpr: 1 * BAR, q: 200 * LM })], {}, [0, 1e-4]);
    const last = (c: any) => { const ss = sim(c, 0.4, 0.01); return { st: elst(ss[ss.length - 1], 'P1'), p: ss[ss.length - 1].p[1] }; };
    const geo = 16e-6 * 1450 / 60;
    const base = last(mk({})).st.q;
    const cur = { effm: 'Curves versus pressure', evtab: [[0, 90], [400e5, 90]], emtab: [[0, 90], [400e5, 90]], nrate: 1450, kleak: 0 };
    const c90 = last(mk(cur)); const half = last(mk(cur, 725));
    check('pump: ηv 90 % curve → delivery 10 % lower than ηv 100 % (±0.2 %: the oil warms a little, vf)', near(base, geo, 1e-9) && near(c90.st.q, 0.9 * geo, 2e-3), { geo: r3(geo / LM), base: r3(base / LM), curve90: r3(c90.st.q / LM) });
    check('pump: leakage does not scale with speed: at half speed ηv falls to 80 % (leak = (1 − ηv) Vg n_r)', near(half.st.q, (725 - 145) / 60 * 16e-6, 3e-3), { q: r3(half.st.q / LM), ev: r3(half.st.ev) });
    const T = 16e-6 * (c90.p - 0) / (2 * Math.PI * 0.9);
    check('pump: shaft torque T = Vg Δp / (2π ηhm), input power T ω', near(c90.st.T, T, 1e-6) && near(c90.st.Pin, T * 2 * Math.PI * 1450 / 60, 1e-6), { T: r3(c90.st.T), expected: r3(T), Pin: r3(c90.st.Pin) });
    const kl = last(mk({ ...cur, kleak: 0.01 })).st.q;
    check('pump: leakage coefficient 0.01 L/min/bar → 2 L/min less at 200 bar', near(geo - kl, 0.01 * (200 + 1) * LM, 0.02), { leak: r3((geo - kl) / LM) });
    // pressure compensator with a response time overshoots when the flow is dead-headed
    const pc = (tau: number) => { const c = circ(2, [tank(0), pump(0, 1, { pc: 150 * BAR, pcb: 6 * BAR, pctau: tau }, 'h_pump_pc')], {}, [0, 5e-4]); const ss = sim(c, 0.4, 0.0005); return Math.max(...ss.map(x => x.p[1])); };
    const p0 = pc(0), p50 = pc(0.05);
    check('pump: compensator response time 50 ms → pressure overshoots its setting (static: settles at the setting)', p0 < 151 * BAR && p50 > p0 + 20 * BAR, { peakStatic: r3(p0 / BAR), peak50ms: r3(p50 / BAR) });
  }

  // ---------- 3. valves: rated / orifice / curve sizing, spool overlap, spool dynamics; pressure valves ----------
  {
    const v22 = { n: 2, rest: 1, letters: ['a', 'b'], boxes: [{ paths: [{ a: 'P', b: 'A', thr: 1 }] }, { paths: [] }], opsL: ['manual'], opsR: ['spring'], seat: false };
    const mk = (vv: any, supply: number) => circ(3, [tank(0), pump(0, 1, { vg: 100e-6 }), relief(1, 0, supply, { q: 200 * LM, dpr: 0.5 * BAR }),
      el('Y1', 'valve', 'h_dcv22', { P: 1, A: 2 }, { q: 40 * LM, dp: 5 * BAR, leak: 0, start: 'a', ...vv }, { valve: v22 }), tank(2, {})].map((e, i) => i === 4 ? { ...e, key: 'T2', tag: 'T2' } : e), {}, [0, 1e-4, 1e-4]);
    const qv = (vv: any, supply: number) => { const ss = sim(mk(vv, supply), 0.3, 0.01); const st = ss[ss.length - 1]; return { q: elst(st, 'Y1').q, dp: st.p[1] - st.p[2] }; };
    const rated = qv({}, 50 * BAR); const k = 40 * LM / Math.sqrt(5 * BAR);
    const orf = qv({ sizing: 'Orifice Ø and Cd', dor: 0.004, cd: 0.7 }, 50 * BAR); const kO = 0.7 * Math.PI * 0.004 ** 2 / 4 * Math.sqrt(2 / 870);
    const cur = qv({ sizing: 'Δp versus flow curve', dpq: [[0, 0], [20 * LM, 1.5e5], [40 * LM, 5e5], [60 * LM, 11e5]] }, 8 * BAR);
    const qc = 40 + 20 * (cur.dp - 5e5) / 6e5;
    check('valve: rated flow at Δp (0.8): Q = Qr √(Δp / Δpr)', near(rated.q, k * Math.sqrt(rated.dp), 1e-3), { q: r3(rated.q / LM), dp: r3(rated.dp / BAR) });
    check('valve: orifice Ø 4 mm, Cd 0.7 → Q = Cd A √(2 Δp / ρ)', near(orf.q, kO * Math.sqrt(orf.dp), 1e-3) && Math.abs(orf.q - rated.q) > 0.1 * rated.q, { q: r3(orf.q / LM), expected: r3(kO * Math.sqrt(orf.dp) / LM), dp: r3(orf.dp / BAR) });
    check('valve: Δp-versus-flow curve → Q interpolated in the curve', near(cur.q / LM, qc, 1e-3), { q: r3(cur.q / LM), expected: r3(qc), dp: r3(cur.dp / BAR) });
    // proportional 4/3 (closed centre): underlap opens P → A at centre; spool dynamics delay the opening
    const v43 = { n: 3, rest: 1, letters: ['a', '0', 'b'], boxes: [{ paths: [{ a: 'P', b: 'A' }] }, { paths: [] }, { paths: [{ a: 'P', b: 'B' }] }], opsL: ['proportional'], opsR: ['proportional', 'spring'], seat: false };
    const mkP = (vv: any) => circ(4, [tank(0), pump(0, 1, { vg: 100e-6 }), relief(1, 0, 50 * BAR, { q: 200 * LM, dpr: 0.5 * BAR }),
      el('Y2', 'valve', 'h_prop43', { P: 1, A: 2, B: 3 }, { q: 40 * LM, dp: 5 * BAR, leak: 0, ...vv }, { valve: v43 }), { ...tank(2), key: 'T2', tag: 'T2' }, { ...tank(3), key: 'T3', tag: 'T3' }], {}, [0, 1e-4, 1e-4, 1e-4]);
    const centre = (lap: number) => { const ss = sim(mkP({ lap }), 0.2, 0.01); return elst(ss[ss.length - 1], 'Y2').q; };
    const qz = centre(0), qu = centre(-10);
    check('valve: spool underlap −10 % → flow P → A at the centre position (zero lap: none)', qz < 1e-9 && qu > 1 * LM, { zeroLap: qz, underlap: r3(qu / LM) });
    // the 4/3 shifts to a first (switching response 30 ms); the proportional command steps 0 → 100 % at the same time
    const step = (vv: any) => { const out: number[] = []; const s = core.create(mkP({ resp: 0, ...vv })); s.run(0.1); s.command('Y2', 0); s.setLive('Y2', 'cmd', 1); for (let i = 0; i < 60; i++) out.push(s.run(0.005).els.find((x: any) => x.key === 'Y2').state.q); s.destroy(); return out; };
    const qi = step({}), qd = step({ wn: 5, zeta: 0.7 });
    check('valve: spool natural frequency 5 Hz → flow builds up over ~0.1 s (instant without)', qi[1] > 0.95 * qi[59] && qd[5] < 0.6 * qi[5] && qd[59] > 0.9 * qi[59], { instant10ms: r3(qi[1] / LM), dyn30ms: r3(qd[5] / LM), instant30ms: r3(qi[5] / LM), dyn300ms: r3(qd[59] / LM) });
    // relief: response time overshoot, hysteresis re-seat, override curve
    const rel = (rv: any, T = 0.5, act?: any, vol = 3e-4) => sim(circ(2, [tank(0), pump(0, 1, { vg: 20e-6 }), relief(1, 0, 100 * BAR, rv)], {}, [0, vol]), T, 0.0005, act);
    const pk = (ss: any[]) => Math.max(...ss.map(x => x.p[1]));
    const s0 = rel({}), s20 = rel({ presp: 0.02 });
    check('relief: response time 20 ms → pressure overshoots the setting (instant: no overshoot)', pk(s0) < 106 * BAR && pk(s20) > pk(s0) + 10 * BAR, { peak0: r3(pk(s0) / BAR), peak20ms: r3(pk(s20) / BAR) });
    // 50 L of line so the pressure falls slowly enough for the valve (5 ms) to follow; the pump stops at 1 s
    const stop = (s: any, t: number) => { if (t >= 1 && t < 1 + 1e-6 + 0.0005) s.setLive('P1', 'n', 0); };
    const h0 = rel({ presp: 0.005 }, 2.5, stop, 0.05), h10 = rel({ presp: 0.005, hyst: 10 }, 2.5, stop, 0.05);
    const pEnd = (ss: any[]) => ss[ss.length - 1].p[1];
    check('relief: hysteresis 10 % → after the pump stops it re-seats near 90 % of the setting (none: near the setting)', pEnd(h0) > 97 * BAR && pEnd(h10) < 93 * BAR && pEnd(h10) > 85 * BAR, { held0: r3(pEnd(h0) / BAR), held10: r3(pEnd(h10) / BAR) });
    const ov = rel({ ovm: 'Curve', ovtab: [[0, 0], [60 * LM, 10e5]] }); const qP = 20e-6 * 1450 / 60;
    check('relief: override curve (10 bar rise at 60 L/min) → pressure = setting + rise at the pump flow', near(pEnd(ov), 100 * BAR + 10e5 * qP / (60 * LM), 0.005), { p: r3(pEnd(ov) / BAR), expected: r3((100 * BAR + 10e5 * qP / (60 * LM)) / BAR) });
  }

  // ---------- 4. actuators: Stribeck / seal friction, cushion orifice, elastic end stop, readouts ----------
  {
    const A = Math.PI * 0.063 ** 2 / 4;
    const mk = (cv: any, id = 'h_cyl_double', q = 16e-6, setp = 100 * BAR) => circ(3, [tank(0), pump(0, 1, { vg: q }), relief(1, 0, setp), el('C1', 'cylinder', id, { A: 1, B: 2 }, { bore: 0.063, rod: 0.036, stroke: 0.2, load: 20, mpist: 2, friction: 400, ...cv }), { ...tank(2), key: 'T2', tag: 'T2' }], {}, [0, 2e-4, 1e-4]);
    // a slow pressure ramp (≈ 9 bar/s) so the breakaway pressure is read to a few hundredths of a bar
    const startP = (cv: any) => { const ss = sim(mk(cv, 'h_cyl_double', 1.5e-8), 1.5, 0.002); const i = ss.findIndex(x => elst(x, 'C1').x > 1e-5); return i > 0 ? ss[i - 1].p[1] : NaN; };
    const pc = startP({}), ps = startP({ fmodel: 'Stribeck (breakaway, Coulomb, viscous)', fs: 2000, fc: 300, vs: 0.01, fsp: 0 }), pss = startP({ fmodel: 'Stribeck (breakaway, Coulomb, viscous)', fs: 2000, fc: 300, vs: 0.01, fsp: 20 });
    check('cylinder: breakaway friction 2000 N → it starts at Fs / A (constant 400 N: 400 / A)', near(pc, 400 / A, 0.05) && near(ps, 2000 / A, 0.05), { start400: r3(pc / BAR), expected400: r3(400 / A / BAR), startStribeck: r3(ps / BAR), expected: r3(2000 / A / BAR) });
    check('cylinder: seal friction 20 N/bar raises the breakaway pressure to (Fs) / (A − 20 N/bar)', near(pss, 2000 / (A - 20 / BAR), 0.05), { start: r3(pss / BAR), expected: r3(2000 / (A - 20 / BAR) / BAR) });
    // cushion orifice: lower end velocity than without a cushion
    const endV = (cv: any) => { const ss = sim(mk({ cushion: 'Rod end', cushL: 0.025, ...cv }, 'h_cyl_cush', 40e-6), 1.2, 0.005); return elst(ss[ss.length - 1], 'C1'); };
    const vNone = endV({ cushion: 'None' }), vOrf = endV({ cushd: 0.0012 });
    check('cylinder: cushion orifice Ø 1.2 mm → much lower end-stop impact speed than with no cushion', vNone.impV > 0.1 && vOrf.impV < 0.5 * vNone.impV, { impNone: r3(vNone.impV), impCushion: r3(vOrf.impV), cushionPeak: r3(vOrf.pc / BAR) });
    // elastic end stop: it bounces, the peak force is about v √(k m)
    // low supply pressure (5 bar) so the rod rebounds visibly; the readout keeps the hardest impact's peak force
    const bounce = (cv: any) => { const ss = sim(mk(cv, 'h_cyl_double', 60e-6, 5 * BAR), 0.8, 0.0005); const iL = ss.findIndex(x => elst(x, 'C1').x >= 0.2 - 1e-3); const back = iL >= 0 && ss.slice(iL).some(x => elst(x, 'C1').v < -0.01); return { back, st: elst(ss[ss.length - 1], 'C1') }; };
    const rigid = bounce({}), el2 = bounce({ kstop: 50, cstop: 200 });
    const m = 22, vmax = Math.sqrt(2 * el2.st.impMax / m);
    check('cylinder: elastic end stop (50 kN/mm) → it bounces back and reports the peak force v (√(k m) + c) of the hardest impact', !rigid.back && el2.back && near(el2.st.Fimp, vmax * (Math.sqrt(50e6 * m) + 200), 1e-6), { bounces: el2.back, vmax: r3(vmax), Fimp: r3(el2.st.Fimp), rigidBounces: rigid.back });
    const ac = (() => { const ss = sim(mk({ fmodel: 'Stribeck (breakaway, Coulomb, viscous)', fs: 450, fc: 400 }, 'h_cyl_double', 40e-6), 0.3, 0.002); const st = elst(ss[ss.length - 1], 'C1'); return st; })();
    check('cylinder: acceleration and friction readouts come from hydra-core', Number.isFinite(ac.a) && Number.isFinite(ac.Ffr) && ac.Ffr >= 400 && ac.Ffr < 451, { a: ac.a, Ffr: ac.Ffr });
  }

  // ---------- 5. lines: pipe / hose model (Darcy–Weisbach, wall elasticity) ----------
  {
    const mk = (hv: any, closed: boolean) => circ(3, [tank(0), pump(0, 1, { vg: 13.8e-6 }), relief(1, 0, 150 * BAR), el('H1', 'connection', 'h_hose', { '1': 1, '2': 2 }, { q: 150 * LM, dpr: 0.5 * BAR, lmodel: 'Pipe / hose (length, Ø, material)', llen: 5, lid: 0.0127, rough: 1.5e-6, ...hv }), ...(closed ? [] : [{ ...tank(2), key: 'T2', tag: 'T2' }])], {}, [0, 1e-5, 0]);
    const ss = sim(mk({ lmat: 'Steel tube' }, false), 0.3, 0.01); const st = ss[ss.length - 1]; const h = elst(st, 'H1');
    const mu = 46e-6 * 870, D = 0.0127; const hp = 128 * mu * 5 * h.q / (Math.PI * D ** 4);
    check('line: laminar Δp = 128 μ L Q / (π D⁴) at 46 cSt (Re < 2000)', h.Re < 2000 && near(h.dp, hp, 0.01), { q: r3(h.q / LM), dp: r3(h.dp / BAR), expected: r3(hp / BAR), Re: r3(h.Re) });
    const t50 = (mat: string) => firstT(sim(mk({ lmat: mat, llen: 20 }, true), 1.0, 0.0005), x => x.p[2] >= 50 * BAR);
    const ts = t50('Steel tube'), th = t50('Hose 1SN');
    check('line: a 1SN hose (wall 0.35 GPa) is much softer than a steel tube: slower pressure rise in a closed line', th > 3 * ts, { steel: r3(ts), hose1SN: r3(th) });
    // drawn lines: Settings › drawn lines material adds the wall's elasticity to the line volumes
    const dl = (st: any) => firstT(sim(circ(2, [tank(0), pump(0, 1), relief(1, 0, 200 * BAR)], st, [0, 1e-3]), 0.5, 0.0005), x => x.p[1] >= 50 * BAR);
    const d0 = dl({}), d1 = dl({ lmat: 'Hose 2SN' });
    check('line: drawn lines as 2SN hose → slower pressure rise than rigid lines (1/1.4 GPa + 1/0.6 GPa)', near(d1 / d0, (1e-3 / 1.4e9 + 1e-3 / 6e8 + 2e-5 / 1.4e9) / ((1e-3 + 2e-5) / 1.4e9), 0.03), { rigid: r3(d0), hose2SN: r3(d1) });
  }

  // ---------- 6. temperature: reservoir surface, cooler capacity curve ----------
  {
    // the relief turns the whole pump power into heat: 23.2 L/min × 150 bar ≈ 5.8 kW
    const heat = (tv: any, cv?: any) => { const ss = sim(circ(2, [tank(0, { vol: 0.05, ...tv }), pump(0, 1), relief(1, 0, 150 * BAR), ...(cv ? [el('K1', 'cooler', 'h_cooler', { '1': -1, '2': -1 }, { p: 3000, tset: 313.15, q: 60 * LM, dpr: BAR, ...cv })] : [])], {}, [0, 1e-4]), 120, 0.5); return ss[ss.length - 1].T - 40; };
    const d0 = heat({}), dA = heat({ area: 4, htc: 25 });
    check('thermal: reservoir 4 m² × 25 W/(m²K) → lower oil temperature rise than the 0.8 default loss', dA < d0 - 0.5, { riseDefault: r3(d0), riseSurface: r3(dA) });
    const c0 = heat({}, {}), cC = heat({}, { cmode: 'Capacity curve', ctab: [[0, 0], [10, 6000], [40, 24000]], tcin: 298.15 });
    check('thermal: a bigger cooler capacity curve → lower oil temperature', cC < c0 - 0.3, { rise08cooler: r3(c0), riseCurveCooler: r3(cC) });
  }

  // ---------- 7. pneumatics: gas law, air temperature, ISO 6358 C and b ----------
  {
    const P = ['pneumatic', 'pneumatic'];
    const mk = (rv: any, st: any = {}, sv: any = {}) => circ(3, [el('S1', 'source', 'p_source', { '1': 0 }, { p: 6 * BAR, q: 5000 * LM }), el('Q1', 'shutoff', 'p_ball', { '1': 0, '2': 1 }, { q: 300 * LM, state: 'Open', ...sv }), el('R1', 'receiver', 'p_receiver', { '1': 1, '2': 2 }, { vol: 0.02, pmax: 11 * BAR, ...rv })], st, [0, 0, 0], [...P, 'pneumatic']);
    const t4 = (rv: any, st: any = {}, sv: any = {}) => firstT(sim(mk(rv, st, sv), 20, 0.005), x => x.p[1] >= 4 * BAR);
    const tc = t4({}), ti = t4({}, { gas: 'Isothermal' }), ta = t4({}, { gas: 'Adiabatic' }), tp = t4({ gasm: 'Isothermal (n = 1)' });
    check('pneumatic: isothermal chambers fill 1.4 × slower than adiabatic (capacity V / (n R T)); per-part gas law the same as the run setting', near(ti / ta, 1.4, 0.03) && near(tp, ti, 0.01) && tc > ta && tc < ti, { classic: r3(tc), iso: r3(ti), adia: r3(ta), partIso: r3(tp) });
    const thot = t4({}, { gas: 'Isothermal', tair: 80 });
    check('pneumatic: hotter air (80 °C) holds less mass per bar: fills faster (T 293 → 353 K)', near(ti / thot, 353.15 / 293.15, 0.03), { t20: r3(ti), t80: r3(thot) });
    // ISO 6358: choked mass flow = ρ0 C p1 while p2/p1 < b
    const qm = (sv: any) => { const s = core.create(mk({}, {}, sv)); const st = s.run(0.02); const fl = s.flows(); const lay = s.layout(); s.destroy(); const i = lay.els.findIndex((x: any) => x.key === 'Q1'); return { q: fl.q[i][1], p1: st.p[0], p2: st.p[1] }; };
    const cb = qm({ cson: 2, bcrit: 0.3 }), cbb = qm({ cson: 2, bcrit: 0.5 });
    check('pneumatic: C = 2 dm³/(s·bar) → choked mass flow ρ0 C p1 (b 0.3 and 0.5 the same while choked)', near(cb.q, 1.185 * 2e-8 * (cb.p1 + PATM), 1e-6) && near(cbb.q, 1.185 * 2e-8 * (cbb.p1 + PATM), 1e-6), { q: cb.q, expected: 1.185 * 2e-8 * (cb.p1 + PATM), p2: r3(cb.p2 / BAR) });
    const sub = (b: number) => { const s = core.create(circ(2, [el('S1', 'source', 'p_source', { '1': 0 }, { p: 6 * BAR, q: 5000 * LM }), el('Q1', 'shutoff', 'p_ball', { '1': 0, '2': 1 }, { q: 300 * LM, state: 'Open', cson: 2, bcrit: b }), el('S2', 'source', 'p_source', { '1': 1 }, { p: 5 * BAR, q: 50000 * LM })], {}, [0, 0], P));
      s.run(0.05); const fl = s.flows(); const lay = s.layout(); s.destroy(); return fl.q[lay.els.findIndex((x: any) => x.key === 'Q1')][1]; };
    const b3 = sub(0.3), b5 = sub(0.5);
    check('pneumatic: critical ratio b changes the subsonic flow (6 → 5 bar: b 0.5 gives more flow than b 0.3)', b5 > b3 * 1.05, { b03: b3, b05: b5 });
  }

  // ---------- 8. electric prime mover: torque–speed curve, current, protection trip (designer/drives.ts) ----------
  {
    const m = motorCurve(5500, 1450, { kbd: 2.5, inr: 11 });
    const rs = sizeWith({ kind: 'emotor', values: { p: 5500, n: 1450, kbd: 2.5, inr: 11, brk: 'Overload class 10', ibr: 11 }, T: 1.5 * mTn(m) });
    const sTs = mSlip(m, 1.5 * mTn(m))!; const nTs = m.ns * (1 - sTs), iTs = mCurrent(m, sTs);
    check('motor: drives.ts torque–speed curve and current agree with hydra-core (props/electric.rs)', !!rs && near(nTs, rs.nload, 1e-9) && near(iTs, rs.Iload, 1e-9) && near(tripTime(protOf('Overload class 10'), iTs, 11), rs.ttrip, 1e-9), { ts: [nTs, iTs], core: rs && [rs.nload, rs.Iload, rs.ttrip] });
    // a fake run: one pump at 200 bar, its motor model and protection from the drive symbol's values
    const run = (vals: any, dp = 200 * BAR, secs = 6) => {
      const L = { n: 1450 }; const se: any = { key: 'P1', kind: 'pump', nodes: [0, 1], state: { T: NaN } };
      const simm: any = { els: [se], live: new Map([['P1', { n: { get: () => L.n, set: (x: number) => { L.n = x; } } }]]), p: [0, dp], warn: new Set<string>() };
      const map = new Map([['P1', { el: { key: 'P1', tag: '1P1', values: { vg: 40e-6, n: 1450, em: 90 }, g: { item: { id: 'h_pump' } } }, drive: { kind: 'emotor', tag: '1M1', label: '1M1 electric motor', p: 5500, n: 1450, vals } }]]);
      const ds = new DriveSet(map as any).attach(simm, false); for (let i = 0; i < secs / 0.02; i++) ds.update(simm, () => null, 0.02);
      return { n: L.n, I: se.drive?.I, warn: [...simm.warn], tripped: se.drive?.tripped, T: ds.rows[0].T };
    };
    const simple = run({}), curve = run({ mmodel: 'Torque–speed curve (induction)', kbd: 2.5, inr: 11 });
    // pump torque 40 cm³ × 200 bar / (2π · 0.9) = 141 N·m > Tn 36 N·m × 2.5 → the 0.8 check stalls it; ok case at 70 bar
    const ok = run({ mmodel: 'Torque–speed curve (induction)', kbd: 2.5, inr: 11 }, 70 * BAR);
    const tOk = 40e-6 * 70 * BAR / (2 * Math.PI * 0.9); const sOk = mSlip(m, tOk)!;
    check('motor: torque–speed curve → pump speed follows the motor slip at the pump torque (Kloss)', near(ok.n, m.ns * (1 - sOk), 1e-6) && ok.n < 1450, { n: r3(ok.n), expected: r3(m.ns * (1 - sOk)), T: r3(ok.T) });
    check('motor: above the breakdown torque it stalls, as in 0.8', simple.n === 0 && curve.n === 0 && curve.warn.some(w => /stalled|cannot start/.test(w)), { simple: simple.n, curve: curve.n, warn: curve.warn });
    const brk = run({ brk: 'MCB C', ibr: 4 }, 70 * BAR), big = run({ brk: 'MCB C', ibr: 16 }, 70 * BAR), ovl = run({ mmodel: 'Torque–speed curve (induction)', inr: 11, brk: 'Overload class 10', ibr: 3 }, 70 * BAR, 30);
    check('motor: undersized breaker (MCB C 4 A for an 11 A motor) trips and stops the pump; 16 A holds', brk.n === 0 && brk.tripped && brk.warn.some(w => /tripped/.test(w)) && big.n > 1000 && !big.tripped, { small: brk, big: { n: big.n, I: big.I } });
    check('motor: overload relay class 10 set below the running current trips after its I²t', ovl.tripped && ovl.n === 0, { ovl });
  }

  // a motor on the electric sheet: drives.ts passes the pump's load as current ÷ rated current; the electric simulation's
  // overload relay then sees it (hydra-elec "load"), and trips where the rated current alone would not
  {
    const calls: [string, number][] = []; const L = { n: 1450 }; const se: any = { key: 'P1', kind: 'pump', nodes: [0, 1], state: { T: NaN } };
    const simm: any = { els: [se], live: new Map([['P1', { n: { get: () => L.n, set: (x: number) => { L.n = x; } } }]]), p: [0, 160 * BAR], warn: new Set<string>() };
    const map = new Map([['P1', { el: { key: 'P1', tag: '1P1', values: { vg: 16e-6, n: 1450, em: 90 }, g: { item: { id: 'h_pump' } } }, drive: { kind: 'elec', tag: '1M1', label: '1M1 electric motor', p: 3000, n: 1450, elecTag: '1M1' } }]]);
    const ds = new DriveSet(map as any).attach(simm, true); for (let i = 0; i < 10; i++) ds.update(simm, () => 1, 0.02, (tg, f) => calls.push([tg, f]));
    const T = 16e-6 * 160 * BAR / (2 * Math.PI * 0.9), tn = 3000 / (1450 * 2 * Math.PI / 60), f = Math.sqrt(0.16 + 0.84 * (T / tn) ** 2);
    const net = (load: number | null) => { const e = core.elec({ nodes: 3, gnd: 0, parts: [{ id: 'G1', k: 'src', pins: [1, 0], p: { v: 400 } }, { id: 'F1', k: 'ovl', tag: 'F1', pins: [1, 2], p: { in: 12, class: 2 } }, { id: 'M1', k: 'motor', tag: '1M1', pins: [2, 0], p: { v: 400, i: 11, trun: 0.5 } }] });
      if (load != null) e.set('M1', 'load', load); const st = e.run(60); return { trip: !!st.parts?.F1?.trip, i: st.parts?.M1?.i ?? e.state().parts?.M1?.i }; };
    const off = net(null), on = net(calls[calls.length - 1]?.[1] ?? 1);
    check('motor (electric sheet): the pump load sets the motor current; the overload relay trips on it (rated current alone: no trip)', calls.length >= 1 && near(calls[calls.length - 1][1], f, 1e-9) && !off.trip && on.trip, { f: r3(f), sent: calls.length && r3(calls[calls.length - 1][1]), off, on });
  }

  // ---------- 9. sizing sheets answer with the engine's laws ----------
  {
    const cyl = sizeWith({ kind: 'cylinder', values: { bore: 0.063, rod: 0.036, stroke: 0.5, friction: 400, mcase: '1 · fixed – free', lmount: 0.1 }, p: 160 * BAR, q: 40 * LM });
    const A = Math.PI * 0.063 ** 2 / 4, I = Math.PI * 0.036 ** 4 / 64, Fk = Math.PI ** 2 * 2.1e11 * I / (2 * 0.6) ** 2;
    check('sizing: cylinder force, speed and Euler buckling (case 1, 2 × length) from hydra-core', !!cyl && near(cyl.Fext, 160 * BAR * A - 400, 1e-9) && near(cyl.vext, 40 * LM / A, 1e-9) && near(cyl.Fk, Fk, 1e-9) && cyl.FadmOk === (160 * BAR * A <= Fk / 3.5), { Fext: cyl?.Fext, Fk: cyl?.Fk, ok: cyl?.FadmOk });
    const pm = sizeWith({ kind: 'pump', values: { vg: 16e-6, n: 1450, effm: 'Curves versus pressure', evtab: [[0, 90], [400e5, 90]], emtab: [[0, 90], [400e5, 90]] }, p: 200 * BAR });
    check('sizing: pump delivery and torque from the same curves as the run (2)', !!pm && near(pm.q, 0.9 * 16e-6 * 1450 / 60, 1e-9) && near(pm.T, 16e-6 * 200 * BAR / (2 * Math.PI * 0.9), 1e-9) && pm.Pmotor >= pm.Pin, { q: pm?.q, T: pm?.T, motor: pm?.Pmotor });
    check('sizing: a sheet for every sized part kind', ['cylinder', 'pump', 'motor', 'line', 'accumulator', 'valve', 'emotor', 'fluid'].every(k => (sizeWith({ kind: k, values: {}, p: 100 * BAR, q: 20 * LM, T: 10 })?.rows || []).length > 0)
      && sizingKind({ cls: 'cylinder', domain: 'hydraulic' } as any) === 'cylinder' && sizingKind({ cls: 'connection', domain: 'hydraulic', item: { id: 'h_hose' } } as any, { lmodel: 'Pipe / hose' }) === 'line', {});
  }
  // ---------- 10. the sizing panel in Properties renders the engine's rows (cylinder of the basic sample) ----------
  {
    const p = sampleProject('s_basic_cyl'); const sh: any = E.fluidSheets(p)[0]; const c = sh.components.find((x: any) => { try { return geomOf(x.ref).cls === 'cylinder'; } catch { return false; } });
    const div = (globalThis as any).document.createElement('div'); render(h(SizingSheet as any, { sh, c, g: geomOf(c.ref) }), div); await new Promise(r => setTimeout(r, 20));
    const txt = div.textContent || ''; render(null, div);
    check('sizing panel: Properties › Sizing shows the cylinder sheet (forces, speeds, buckling) from hydra-core', /Euler buckling load/.test(txt) && /Speed extending/.test(txt) && /Working pressure/.test(txt), { text: txt.slice(0, 400) });
  }
  const failed = R.filter(x => !x.ok).length;
  return { summary: { passed: R.length - failed, failed, total: R.length }, failed, checks: R };
}
