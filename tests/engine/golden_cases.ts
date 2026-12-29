// The fluid golden circuits (1–26) of the engine spec. Each runs on v0.8.0 (sim.ts) and on hydra-core, and is checked
// against a hand calculation; the runner (golden_run.ts) then compares the two engines and writes the difference report.
import { Golden, Series, Info, PartDef, LineDef, last, at, within, slope, cross, BAR } from './golden_lib';

const PATM = 101325, RT = 287.05 * 293.15, KAP = 1.2, RHO0 = 1.185, G = 9.81, B_CRIT = 0.3;
const PHI_N = Math.sqrt(1 - Math.pow((6.013 / 7.013 - B_CRIT) / (1 - B_CRIT), 2));
const phi = (r: number) => r <= B_CRIT ? 1 : Math.sqrt(1 - Math.pow((r - B_CRIT) / (1 - B_CRIT), 2));
const cOfQn = (qn: number) => qn / (7.013e5 * PHI_N);
const num = (v: any, d: number) => typeof v === 'number' && isFinite(v) ? v : d;
const ok = (b: boolean, msg: string) => ({ ok: b, msg });
const f = (x: number, d = 2) => Number.isFinite(x) ? x.toFixed(d) : String(x);
const mean = (s: Series, nm: string, t1: number, t2: number) => { let a = 0, n = 0; s.t.forEach((t, i) => { if (t >= t1 && t <= t2) { a += s.v[nm][i]; n++; } }); return n ? a / n : NaN; };
const maxOf = (s: Series, nm: string, t1 = 0, t2 = 1e9) => { let m = -Infinity; s.t.forEach((t, i) => { if (t >= t1 && t <= t2 && s.v[nm][i] > m) m = s.v[nm][i]; }); return m; };
const minOf = (s: Series, nm: string, t1 = 0, t2 = 1e9) => { let m = Infinity; s.t.forEach((t, i) => { if (t >= t1 && t <= t2 && s.v[nm][i] < m) m = s.v[nm][i]; }); return m; };
// pump law of the part (v0.8.0 and hydra-core use the same one): delivery at outlet pressure p (Pa), oil at 40 °C
const pumpQ = (vals: any, p: number, vgKey = 'vg') => { const vg = num(vals[vgKey], 16e-6), n = num(vals.n, 1450), ev = num(vals.ev, 95) / 100, disp = num(vals.disp, 100) / 100; return vg * n / 60 * disp * Math.max(0, 1 - (1 - ev) * Math.max(0, p) / (200 * BAR)); };
const area = (vals: any) => { const D = num(vals.bore, 0.063), d = num(vals.rod, 0); return { Ac: Math.PI * D * D / 4, Ar: Math.PI * (D * D - d * d) / 4, Arod: Math.PI * d * d / 4 }; };

// power unit: fixed pump with its own tank, relief valve to tank; supply at P1.P
const hpu = (set = 160, pump: any = {}): { parts: PartDef[]; lines: LineDef[] } => ({
  parts: [['P1', 'std:h_pump_fixed', 'P1', pump], ['R1', 'std:h_relief', 'R1', { set: set * BAR }], ['T1', 'std:h_tank', 'T1'], ['T2', 'std:h_tank', 'T2']],
  lines: [['P1.S', 'T1.T'], ['P1.P', 'R1.P'], ['R1.T', 'T2.T']] });
const join = (...xs: { parts: PartDef[]; lines: LineDef[] }[]) => ({ parts: xs.flatMap(x => x.parts), lines: xs.flatMap(x => x.lines) });

// 4/3 valve + double cylinder on a power unit (circuits 2, 3, 15)
const cylRig = (cyl: any = {}, ref = 'std:h_cyl_double', set = 160) => join(hpu(set), { parts: [['V1', 'std:v_43_closed', 'V1'], ['C1', ref, 'C1', cyl], ['T3', 'std:h_tank', 'T3']],
  lines: [['P1.P', 'V1.P'], ['V1.T', 'T3.T'], ['V1.A', 'C1.A'], ['V1.B', 'C1.B']] });
const EXT = 'a', RET = 'b'; // v_43_closed: box a joins P → A (extend), box b P → B (retract)

const speedCheck = (s: Series, info: Info, t1: number, t2: number, side: 'Ac' | 'Ar' | 'Arod', tol: number) => {
  const v = Math.abs(slope(s, 'x', t1, t2)) / 1000; const p = mean(s, 'pP', t1, t2) * BAR; const q = pumpQ(info.values('P1'), p); const A = area(info.values('C1'))[side];
  const want = q / A; return ok(within(v, want, tol), `speed ${f(v * 1000, 1)} mm/s, pump flow / ${side === 'Ac' ? 'piston' : side === 'Ar' ? 'annulus' : 'rod'} area ${f(want * 1000, 1)} mm/s (±${tol * 100} %)`); };

export const GOLDEN: Golden[] = [
  { id: 1, name: 'Pump into relief valve, dead-headed', ...hpu(100), steps: [{ t: 1 }], probes: [['pP', 'p', 'P1.P']],
    check: (s, g, info) => { const r = info.values('R1'); const set = num(r.set, 100 * BAR), qr = num(r.q, 0.002), dpr = num(r.dpr, 5 * BAR); const G = qr / Math.max(0.2 * BAR, dpr);
      let p = set; for (let i = 0; i < 50; i++) p = set + pumpQ(info.values('P1'), p) / G; const got = last(s.v.pP) * BAR;
      return ok(within(got, p, 0.01), `pressure ${f(got / BAR)} bar, setting + override ${f(p / BAR)} bar (±1 %)`); } },
  { id: 2, name: 'Pump, 4/3 valve, cylinder: extend', ...cylRig(), steps: [{ t: 0.2 }, { cmd: 'V1', pos: EXT }, { t: 1.8 }], probes: [['x', 'x', 'C1'], ['pP', 'p', 'P1.P'], ['pA', 'p', 'C1.A']],
    check: (s, g, info) => speedCheck(s, info, 0.6, 1.6, 'Ac', 0.02) },
  { id: 3, name: 'Pump, 4/3 valve, cylinder: retract', ...cylRig({ start: 'Extended' }), steps: [{ t: 0.2 }, { cmd: 'V1', pos: RET }, { t: 1.5 }], probes: [['x', 'x', 'C1'], ['pP', 'p', 'P1.P'], ['pB', 'p', 'C1.B']],
    check: (s, g, info) => speedCheck(s, info, 0.5, 1.2, 'Ar', 0.02) },
  { id: 4, name: 'Meter-out flow control (s_meter_out)', sample: 's_meter_out', dt: 0.01,
    steps: [{ t: 0.2 }, { cmd: '1V1', pos: 'a' }, { t: 0.8 }, { live: ['1A1', 'load', 3000] }, { t: 0.8 }, { cmd: '1V1', pos: 'b' }, { t: 1.5 }],
    probes: [['x', 'x', '1A1'], ['pA', 'p', '1A1.A'], ['pB', 'p', '1A1.B'], ['pP', 'p', '1P1.P']],
    check: (s) => { const v1 = slope(s, 'x', 0.6, 0.95), v2 = slope(s, 'x', 1.4, 1.75); if (Math.abs(v1) < 1) return ok(false, `cylinder did not move on box a (${f(v1, 1)} mm/s)`);
      const d = Math.abs(v2 - v1) / Math.abs(v1); return ok(d <= 0.05, `speed ${f(v1, 1)} mm/s, with +3 kN load ${f(v2, 1)} mm/s (change ${f(d * 100, 1)} %, limit 5 %)`); },
    explain: 'Hand check: the load step must not change the metered speed by more than 5 %.' },
  { id: 5, name: 'Regenerative circuit (s_regen)', sample: 's_regen', steps: [{ t: 0.2 }, { cmd: '1V1', pos: 'rest' }, { t: 1.0 }], probes: [['x', 'x', '1A1'], ['pP', 'p', '1P1.P']],
    check: (s, g, info) => { const v = Math.abs(slope(s, 'x', 0.3, 0.6)) / 1000; const q = pumpQ(info.values('1P1'), mean(s, 'pP', 0.3, 0.6) * BAR); const want = q / area(info.values('1A1')).Arod;
      return ok(within(v, want, 0.03), `speed ${f(v * 1000, 1)} mm/s, pump flow / rod area ${f(want * 1000, 1)} mm/s (±3 %)`); } },
  { id: 6, name: 'Pressure reducing valve', ...join(hpu(160), { parts: [['RV', 'std:h_reducing', 'RV', { set: 50 * BAR }], ['TH', 'std:h_throttle', 'TH', { open: 5 }], ['T3', 'std:h_tank', 'T3']],
    lines: [['P1.P', 'RV.P'], ['RV.A', 'TH.1'], ['TH.2', 'T3.T']] }), steps: [{ t: 1 }], probes: [['pA', 'p', 'RV.A'], ['pP', 'p', 'P1.P']],
    check: (s, g, info) => { const set = num(info.values('RV').set, 50 * BAR) / BAR; const got = last(s.v.pA); return ok(within(got, set, 0.02), `outlet ${f(got)} bar, setting ${f(set)} bar (±2 %)`); } },
  { id: 7, name: 'Sequence valve, two cylinders', ...join(hpu(160), { parts: [['V1', 'std:v_43_closed', 'V1'], ['C1', 'std:h_cyl_double', 'C1', { stroke: 0.15 }], ['C2', 'std:h_cyl_double', 'C2', { stroke: 0.15 }], ['SQ', 'std:h_sequence', 'SQ', { set: 50 * BAR }], ['T3', 'std:h_tank', 'T3'], ['T4', 'std:h_tank', 'T4']],
    lines: [['P1.P', 'V1.P'], ['V1.T', 'T3.T'], ['V1.A', 'C1.A'], ['V1.A', 'SQ.P'], ['SQ.A', 'C2.A'], ['SQ.Y', 'T4.T'], ['V1.B', 'C1.B'], ['V1.B', 'C2.B']] }),
    steps: [{ t: 0.1 }, { cmd: 'V1', pos: EXT }, { t: 3 }], probes: [['x1', 'x', 'C1'], ['x2', 'x', 'C2'], ['pA', 'p', 'C1.A']],
    check: (s, g, info) => { const end1 = cross(s, 'x1', 149), start2 = cross(s, 'x2', 10); const set = num(info.values('SQ').set, 50 * BAR) / BAR; const pAt = at(s, 'pA', start2);
      const good = Number.isFinite(end1) && Number.isFinite(start2) && start2 >= end1 - 1e-6 && pAt >= set * 0.98;
      return ok(good, `cylinder 1 at its end ${f(end1, 3)} s, cylinder 2 starts ${f(start2, 3)} s at ${f(pAt)} bar (sequence setting ${f(set)} bar)`); } },
  { id: 8, refDt: 2e-5, explain: "Rechecked 0.8. While lowering, the cap pressure rings at about 33 Hz and dies away in about 0.4 s: the 500 kg load bouncing on the oil column held by the counterbalance valve, which is real physics, not chatter. hydra-core gives the same ring (11.6 to 15.3 bar) at a 1000 times tighter tolerance and a 0.02 ms step limit, so its curve is converged. v0.8.0 smooths the ring with its 0.5 ms implicit step; run with smaller steps it shows the ring too (flat 13.6 bar at 1 ms, 12.8 to 14.2 at 0.1 ms, 12.1 to 15.4 at 0.02 ms), and the average is 13.6 bar in both. The only other difference is the first 0.1 s after the pump starts, when the trapped load settles: v0.8.0's result there depends on its step size (1.1 to 10.8 mm of drop), hydra-core's does not (1.15 mm). The hand checks pass in both engines.", name: 'Counterbalance valve with hanging load', ...join(hpu(160), { parts: [['V1', 'std:v_43_closed', 'V1'], ['C1', 'std:h_cyl_double', 'C1', { angle: -90, load: 500 }], ['CB', 'std:h_counterbal', 'CB', { set: 40 * BAR }], ['T3', 'std:h_tank', 'T3']],
    lines: [['P1.P', 'V1.P'], ['V1.T', 'T3.T'], ['V1.A', 'C1.A'], ['V1.B', 'CB.1'], ['CB.2', 'C1.B']] }),
    steps: [{ t: 2 }, { cmd: 'V1', pos: EXT }, { t: 1.2 }], probes: [['x', 'x', 'C1'], ['pA', 'p', 'C1.A'], ['pB', 'p', 'C1.B'], ['pP', 'p', 'P1.P']],
    check: (s, g, info) => { const drift = Math.abs(at(s, 'x', 2) - at(s, 'x', 0.5)); const v = Math.abs(slope(s, 'x', 2.6, 3.0)) / 1000; const vmax = pumpQ(info.values('P1'), 0) / area(info.values('C1')).Ac; const pmin = minOf(s, 'pA', 2.1);
      return ok(drift < 1 && v <= vmax * 1.03 && pmin > -0.5, `held: drift ${f(drift, 3)} mm in 1.5 s; lowering ${f(v * 1000, 1)} mm/s (pump allows ${f(vmax * 1000, 1)}), lowest cap pressure after the first 0.1 s ${f(pmin)} bar`); } },
  { id: 9, refDt: 2e-5, explain: "Rechecked 0.8. The 1000 kg lift start rings harder in hydra-core (peak 44 bar against 37 bar). This is the load bouncing on the oil column behind the pilot-operated check, real physics. hydra-core's curve does not change with a 100 times tighter tolerance and a 0.2 ms step limit. v0.8.0 run with a 0.02 ms step instead of its default 0.5 ms gives a 43.5 bar peak and agrees with hydra-core within tolerance, so the old smooth curve came from v0.8.0's step damping. Holding (drift under 0.1 mm over 60 s) passes in both engines.", name: 'Pilot-operated check holding a load', ...join(hpu(160), { parts: [['V1', 'std:v_43_float', 'V1'], ['C1', 'std:h_cyl_double', 'C1', { angle: 90, load: 1000 }], ['PO', 'std:h_poc', 'PO'], ['T3', 'std:h_tank', 'T3']],
    lines: [['P1.P', 'V1.P'], ['V1.T', 'T3.T'], ['V1.A', 'PO.1'], ['PO.2', 'C1.A'], ['PO.X', 'V1.B'], ['V1.B', 'C1.B']] }),
    steps: [{ t: 0.1 }, { cmd: 'V1', pos: EXT }, { t: 0.8 }, { cmd: 'V1', pos: 'rest' }, { t: 61 }], dt: 0.05, probes: [['x', 'x', 'C1'], ['pA', 'p', 'C1.A']],
    check: (s) => { const x0 = at(s, 'x', 1.0 + 0.5), x1 = last(s.v.x); const d = Math.abs(x1 - x0); return ok(at(s, 'x', 0.9) > 5 && d < 0.1, `lifted to ${f(x0, 1)} mm; drift ${f(d, 4)} mm over 60 s (limit 0.1 mm)`); } },
  { id: 10, explain: "v0.8.0 reaches 140 bar with about 20 % less oil than the gas law needs; hydra-core matches the gas law. I did not trace the exact cause inside v0.8.0's fixed-step solver.", name: 'Accumulator charge', ...join(hpu(160), { parts: [['AC', 'std:h_accu', 'AC', { vol: 0.004, pre: 50 * BAR }]], lines: [['P1.P', 'AC.P']] }),
    steps: [{ t: 8 }], probes: [['pP', 'p', 'P1.P']],
    check: (s, g, info) => { const a = info.values('AC'); const V0 = num(a.vol, 0.004), p0 = num(a.pre, 90 * BAR) + PATM, n = String(a.poly || '').startsWith('Iso') ? 1 : 1.4; const pv = info.values('P1');
      // oil pumped in since the gas pressure passed the precharge, against the gas law
      const t0 = cross(s, 'pP', (p0 - PATM) / BAR + 0.5); let oil = 0; let res = ''; let good = Number.isFinite(t0);
      for (let i = 1; i < s.t.length && good; i++) { if (s.t[i] <= t0) continue; const pm = (s.v.pP[i] + s.v.pP[i - 1]) / 2 * BAR; oil += pumpQ(pv, pm) * (s.t[i] - s.t[i - 1]);
        if (s.v.pP[i] > 140) { const pa = s.v.pP[i] * BAR + PATM; const oilGas = V0 * (1 - Math.pow(p0 / pa, 1 / n)); const oil0 = V0 * (1 - Math.pow(p0 / ((p0 - PATM) + 0.5 * BAR + PATM), 1 / n));
          good = within(oil + oil0, oilGas, 0.02); res = `at ${f(s.v.pP[i])} bar the gas law gives ${f(oilGas * 1000, 3)} L oil, pumped in ${f((oil + oil0) * 1000, 3)} L (±2 %)`; break; } }
      return ok(good && !!res, res || 'gas pressure never reached 140 bar'); } },
  { id: 11, name: 'Hydraulic motor', ...join(hpu(160), { parts: [['M1', 'std:h_motor_fixed', 'M1', { ev: 100, em: 100 }], ['T3', 'std:h_tank', 'T3']], lines: [['P1.P', 'M1.A'], ['M1.B', 'T3.T']] }),
    steps: [{ t: 2 }], probes: [['w', 'st', 'M1', 'w'], ['pA', 'p', 'M1.A'], ['pB', 'p', 'M1.B']],
    check: (s, g, info) => { const m = info.values('M1'); const vg = num(m.vg, 25e-6), Tl = num(m.torque, 50); const w = last(s.v.w), dp = (last(s.v.pA) - last(s.v.pB)) * BAR; const q = pumpQ(info.values('P1'), last(s.v.pA) * BAR);
      const wq = q / (vg / (2 * Math.PI)); const T = dp * vg / (2 * Math.PI), Twant = Tl + 0.02 * w;
      return ok(within(w, wq, 0.02) && within(T, Twant, 0.02), `speed ${f(w * 30 / Math.PI, 0)} rpm vs flow / displacement ${f(wq * 30 / Math.PI, 0)} rpm; torque Δp × Vg / 2π ${f(T, 1)} N·m vs load ${f(Twant, 1)} N·m (±2 %)`); } },
  { id: 12, name: 'Pressure-compensated pump', parts: [['P1', 'std:h_pump_pc', 'P1'], ['R1', 'std:h_relief', 'R1', { set: 250 * BAR }], ['TH', 'std:h_throttle', 'TH', { open: 5 }], ['T1', 'std:h_tank', 'T1'], ['T2', 'std:h_tank', 'T2'], ['T3', 'std:h_tank', 'T3'], ['T4', 'std:h_tank', 'T4']],
    lines: [['P1.S', 'T1.T'], ['P1.L', 'T4.T'], ['P1.P', 'R1.P'], ['R1.T', 'T2.T'], ['P1.P', 'TH.1'], ['TH.2', 'T3.T']], steps: [{ t: 1 }], probes: [['pP', 'p', 'P1.P']],
    check: (s, g, info) => { const v = info.values('P1'); const pc = num(v.pc, 180 * BAR) / BAR, pcb = num(v.pcb, 6 * BAR) / BAR; const p = last(s.v.pP); const q = pumpQ(v, p * BAR) * Math.min(1, Math.max(0, (pc - p) / pcb)); const qfull = pumpQ(v, 0);
      return ok(p >= pc - pcb - 0.5 && p <= pc + 0.5 && q < 0.2 * qfull, `pressure ${f(p)} bar (compensator ${f(pc)} bar, band ${f(pcb)} bar); delivery ${f(q * 60000)} of ${f(qfull * 60000)} L/min`); } },
  { id: 13, name: 'Double pump with unloading valve', parts: [['P1', 'std:h_double_pump', 'P1'], ['UL', 'std:h_unloading', 'UL', { set: 50 * BAR }], ['CK', 'std:h_check', 'CK'], ['R1', 'std:h_relief', 'R1', { set: 160 * BAR }], ['AC', 'std:h_accu', 'AC', { vol: 0.001, pre: 20 * BAR }],
    ['T1', 'std:h_tank', 'T1'], ['T2', 'std:h_tank', 'T2'], ['T3', 'std:h_tank', 'T3'], ['T4', 'std:h_tank', 'T4']],
    lines: [['P1.S1', 'T1.T'], ['P1.S2', 'T2.T'], ['P1.P1', 'UL.P'], ['UL.T', 'T3.T'], ['P1.P1', 'CK.1'], ['CK.2', 'P1.P2'], ['P1.P2', 'R1.P'], ['R1.T', 'T4.T'], ['UL.X', 'P1.P2'], ['P1.P2', 'AC.P']],
    steps: [{ t: 3 }], probes: [['pLow', 'p', 'P1.P1'], ['pSys', 'p', 'P1.P2']],
    check: (s, g, info) => { const set = num(info.values('UL').set, 50 * BAR) / BAR; const tU = cross(s, 'pLow', 5, false); const pAt = Number.isFinite(tU) ? at(s, 'pSys', tU) : NaN; const lowEnd = last(s.v.pLow), sysEnd = last(s.v.pSys);
      return ok(Number.isFinite(tU) && pAt >= set * 0.97 && lowEnd < 5 && sysEnd > set, `low pump unloads at ${f(tU, 3)} s with system ${f(pAt)} bar (set ${f(set)} bar); at the end low pump ${f(lowEnd)} bar, system ${f(sysEnd)} bar`); } },
  { id: 14, name: 'Intensifier', ...join(hpu(40), { parts: [['IN', 'std:h_intensifier', 'IN'], ['T3', 'std:h_tank', 'T3'], ['GA', 'std:h_gauge', 'GA']], lines: [['P1.P', 'IN.IN'], ['IN.R', 'T3.T'], ['IN.OUT', 'GA.1']] }),
    steps: [{ t: 1 }], probes: [['pIn', 'p', 'IN.IN'], ['pOut', 'p', 'IN.OUT']],
    check: (s, g, info) => { const rr = num(info.values('IN').ratio, 400); const ratio = rr > 10 ? rr / 100 : rr; const want = last(s.v.pIn) * ratio, got = last(s.v.pOut);
      return ok(within(got, want, 0.02), `outlet ${f(got)} bar, inlet ${f(last(s.v.pIn))} bar × ${f(ratio)} = ${f(want)} bar (±2 %)`); } },
  { id: 15, name: 'Cylinder hitting its end stop', ...cylRig({ load: 200 }), steps: [{ t: 0.2 }, { cmd: 'V1', pos: EXT }, { t: 2.8 }], probes: [['x', 'x', 'C1'], ['v', 'v', 'C1'], ['pA', 'p', 'C1.A'], ['pP', 'p', 'P1.P'], ['E', 'st', 'C1', 'impE']],
    check: (s, g, info) => { const c = info.values('C1'); const L = num(c.stroke, 0.3) * 1000; const m = num(c.load, 0) + num(c.mpist, 2); const tc = cross(s, 'x', L - 0.05); if (!Number.isFinite(tc)) return ok(false, 'never reached the end stop');
      const i = s.t.findIndex(t => t >= tc); const vi = Math.abs(s.v.v[Math.max(0, i - 1)]); const want = 0.5 * m * vi * vi; const E = maxOf(s, 'E'); const r = info.values('R1'); const lim = num(r.set, 160 * BAR) / BAR + 5; const pk = maxOf(s, 'pA', tc - 0.05);
      return ok(within(E, want, 0.05, 0.01) && pk <= lim, `impact energy ${f(E, 3)} J, ½ m v² ${f(want, 3)} J at ${f(vi * 1000, 0)} mm/s (±5 %); peak cap pressure ${f(pk)} bar (relief + override limit ${f(lim)} bar)`); } },
  { id: 16, name: 'Cushioned cylinder', ...cylRig({ cushion: 'Both ends', load: 200 }, 'std:h_cyl_cush'), steps: [{ t: 0.2 }, { cmd: 'V1', pos: EXT }, { t: 2.8 }], probes: [['x', 'x', 'C1'], ['v', 'v', 'C1'], ['pc', 'st', 'C1', 'pc']],
    check: (s, g, info) => { const c = info.values('C1'); const L = num(c.stroke, 0.3), cl = num(c.cushL, 0.025), cb = num(c.cushB, 2e5); const Ar = area(c).Ar;
      let want = 0; s.t.forEach((t, i) => { if (s.v.x[i] / 1000 > L - cl && s.v.v[i] > 0) want = Math.max(want, cb * s.v.v[i] / Ar); }); const pk = maxOf(s, 'pc');
      return ok(want > 0 && within(pk, want, 0.05), `cushion peak ${f(pk / BAR)} bar, law cushB × v / annulus ${f(want / BAR)} bar (±5 %)`); } },
  { id: 17, name: 'Warm-up with heater (tank only)', parts: [['T1', 'std:h_tank', 'T1', { vol: 0.006, temp: 293.15, tamb: 293.15 }], ['HT', 'std:h_heater', 'HT', { p: 5000, tset: 308.15 }], ['CO', 'std:h_cooler', 'CO', { tset: 318.15 }]], lines: [],
    steps: [{ t: 150 }], dt: 1, probes: [['T', 'T']],
    check: (s, g, info) => { const t = info.values('T1'); const vol = num(t.vol, 0.06); const C = Math.max(0.02, vol) * 870 * 1880, k = num(t.kth, 15) * Math.max(0.3, vol / 0.1); const P = num(info.values('HT').p, 2000), ts = num(info.values('HT').tset, 308.15) - 273.15;
      const T0 = num(t.temp, 293.15) - 273.15, Ta = num(t.tamb, 298.15) - 273.15; const tau = C / k; const Tof = (tt: number) => Ta + (T0 - Ta) * Math.exp(-tt / tau) + P / k * (1 - Math.exp(-tt / tau));
      // time to reach the heater setting from the heat balance, against the simulated crossing
      let lo = 0, hi = 1e5; for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (Tof(m) < ts) lo = m; else hi = m; } const tw = lo; const tg = cross(s, 'T', ts); const T60 = at(s, 'T', 60);
      return ok(within(tg, tw, 0.02) && within(T60 - T0, Tof(60) - T0, 0.02), `reaches ${f(ts, 1)} °C at ${f(tg, 1)} s, heat balance ${f(tw, 1)} s; at 60 s ${f(T60, 2)} °C vs ${f(Tof(60), 2)} °C (±2 % of the rise)`); },
    explain: 'The cooler is placed but has no oil flow, so it does not cool in either engine (its cooling scales with its flow).' },
  { id: 18, name: 'Filter clogging with bypass', ...join(hpu(160, { n: 2900 }), { parts: [['F1', 'std:h_filter_bypass', 'F1', { clog: 99 }], ['T3', 'std:h_tank', 'T3']], lines: [['P1.P', 'F1.1'], ['F1.2', 'T3.T']] }),
    steps: [{ t: 1 }], probes: [['p1', 'p', 'F1.1'], ['p2', 'p', 'F1.2']],
    check: (s, g, info) => { const dpb = num(info.values('F1').dp, 3 * BAR) / BAR; const dp = last(s.v.p1) - last(s.v.p2); return ok(dp >= dpb - 0.05 && dp <= dpb + 0.6, `filter Δp ${f(dp)} bar with the element 99 % clogged; bypass setting ${f(dpb)} bar (opens fully over 0.5 bar)`); } },
  { id: 19, name: 'Basic cylinder sample (s_basic_cyl)', sample: 's_basic_cyl', steps: [{ t: 0.3 }, { cmd: '1V1', pos: 'a' }, { t: 3 }, { cmd: '1V1', pos: 'b' }, { t: 3 }],
    probes: [['x', 'x', '1A1'], ['pA', 'p', '1A1.A'], ['pB', 'p', '1A1.B'], ['pP', 'p', '1P1.P']], check: () => ok(true, 'compared with v0.8.0 only') },
  { id: 20, name: 'Press sample (s_press)', sample: 's_press', steps: [{ t: 0.5 }, { cmd: '1V1', pos: 'a' }, { t: 3 }, { cmd: '1V1', pos: 'b' }, { t: 3 }],
    probes: [['x', 'x', '1A1'], ['pA', 'p', '1A1.A'], ['pB', 'p', '1A1.B'], ['pP', 'p', '1P1.P'], ['pAcc', 'p', '1Z1.P']], check: () => ok(true, 'compared with v0.8.0 only') },
  { id: 21, name: 'Pneumatic cylinder with one-way flow controls', type: 'pneumatic',
    parts: [['S1', 'std:p_source', 'S1'], ['V1', 'std:v_p52', 'V1'], ['FA', 'std:p_oneway', 'FA', { open: 30 }], ['FB', 'std:p_oneway', 'FB', { open: 30 }], ['C1', 'std:p_cyl_magnet', 'C1', { stroke: 0.2 }], ['X1', 'std:p_silencer', 'X1'], ['X2', 'std:p_silencer', 'X2']],
    lines: [['S1.1', 'V1.P'], ['V1.A', 'FA.1'], ['FA.2', 'C1.A'], ['V1.B', 'FB.1'], ['FB.2', 'C1.B'], ['V1.R', 'X1.3'], ['V1.S', 'X2.3']],
    steps: [{ t: 0.2 }, { cmd: 'V1', pos: 'a' }, { t: 1.5 }, { cmd: 'V1', pos: 'b' }, { t: 1.5 }], probes: [['x', 'x', 'C1'], ['v', 'v', 'C1'], ['pB', 'p', 'C1.B'], ['pVB', 'p', 'FB.1'], ['pA', 'p', 'C1.A']],
    check: (s, g, info) => { // steady extension: air leaving the rod chamber through FB's throttle (2 → 1) sets the speed
      const L = num(info.values('C1').stroke, 0.2) * 1000; const t1 = cross(s, 'x', 0.3 * L), t2 = cross(s, 'x', 0.7 * L); if (!Number.isFinite(t1) || !Number.isFinite(t2)) return ok(false, 'cylinder did not extend');
      const tm = (t1 + t2) / 2; const v = (0.4 * L / 1000) / (t2 - t1); const fb = info.values('FB'); const C = cOfQn(num(fb.q, 100 / 60000)) * num(fb.open, 50) / 100;
      const pB = at(s, 'pB', tm) * BAR + PATM, pV = at(s, 'pVB', tm) * BAR + PATM; const qm = RHO0 * C * pB * phi(pV / pB); const want = qm / (pB / RT * area(info.values('C1')).Ar);
      return ok(within(v, want, 0.05), `speed ${f(v * 1000, 0)} mm/s; meter-out flow / (air density × annulus) ${f(want * 1000, 0)} mm/s (±5 %)`); },
    explain: 'Hand law: steady chamber, mass out = ρ·A·v with ρ = p/(R·T).' },
  { id: 22, name: 'Sonic flow through a restriction (ISO 6358)', type: 'pneumatic',
    parts: [['S1', 'std:p_source', 'S1'], ['FT', 'std:p_oneway', 'FT', { open: 50 }], ['RC', 'std:p_receiver', 'RC', { vol: 0.005 }]], lines: [['S1.1', 'FT.2'], ['FT.1', 'RC.1']],
    steps: [{ t: 30 }], dt: 0.02, probes: [['pR', 'p', 'RC.1'], ['pS', 'p', 'FT.2']],
    check: (s, g, info) => { const ft = info.values('FT'); const C = cOfQn(num(ft.q, 100 / 60000)) * num(ft.open, 50) / 100; const Cap = num(info.values('RC').vol, 0.05) / (KAP * RT);
      const one = (lvl: number) => { const t = cross(s, 'pR', lvl); if (!Number.isFinite(t)) return { good: false, txt: `receiver never reached ${lvl} bar` }; const dpdt = slope(s, 'pR', t - 0.2, t + 0.2) * BAR; const qm = Cap * dpdt;
        const p1 = at(s, 'pS', t) * BAR + PATM, p2 = lvl * BAR + PATM; const want = RHO0 * C * p1 * phi(p2 / p1); return { good: within(qm, want, 0.03), txt: `at ${lvl} bar ${p2 / p1 <= B_CRIT ? 'choked' : 'subsonic'}: ${f(qm * 1000, 3)} g/s vs ISO 6358 ${f(want * 1000, 3)} g/s` }; };
      const a = one(1), b = one(4.5); return ok(a.good && b.good, `${a.txt}; ${b.txt} (±3 %)`); },
    explain: 'Flow is read from the receiver: mass flow = (V / κRT) × dp/dt, the same capacity both engines use.' },
  { id: 23, name: 'Receiver filling from a compressor', type: 'pneumatic', parts: [['K1', 'std:p_compressor', 'K1'], ['RC', 'std:p_receiver', 'RC', { vol: 0.01 }], ['TH', 'std:p_oneway', 'TH', { open: 20 }], ['X1', 'std:p_silencer', 'X1']],
    lines: [['K1.1', 'RC.1'], ['RC.1', 'TH.2'], ['TH.1', 'X1.3']], steps: [{ t: 40 }], dt: 0.02, probes: [['pR', 'p', 'RC.1'], ['on', 'st', 'K1', 'on']],
    check: (s, g, info) => { const k = info.values('K1'); const pmax = num(k.pmax, 8 * BAR) / BAR, band = num(k.band, BAR) / BAR; const qm = RHO0 * num(k.q, 300 / 60000); const Cap = num(info.values('RC').vol, 0.05) / (KAP * RT);
      const t4 = cross(s, 'pR', 4), t2 = cross(s, 'pR', 2); const tc = cross(s, 'on', 0.5, false); const pOff = Number.isFinite(tc) ? at(s, 'pR', tc) : NaN; const tOn = Number.isFinite(tc) ? s.t.find((t, i) => t > tc && s.v.on[i] > 0.5) : undefined; const pOn = tOn != null ? at(s, 'pR', tOn) : NaN;
      // fill rate between 2 and 4 bar with the bleed through TH subtracted (bleed from the ISO law at the receiver pressure)
      const th = info.values('TH'); const C = cOfQn(num(th.q, 100 / 60000)) * num(th.open, 50) / 100; const bleed = (p: number) => RHO0 * C * (p * BAR + PATM) * phi(PATM / (p * BAR + PATM));
      let tw = 0; for (let p = 2; p < 4; p += 0.001) tw += 0.001 * BAR * Cap / (qm - bleed(p + 0.0005));
      return ok(within(t4 - t2, tw, 0.03) && Math.abs(pOff - pmax) < 0.15 && Math.abs(pOn - (pmax - band)) < 0.15, `2 → 4 bar in ${f(t4 - t2, 2)} s, ideal gas ${f(tw, 2)} s (±3 %); cut-out at ${f(pOff)} bar (set ${f(pmax)}), cut-in at ${f(pOn)} bar (set ${f(pmax - band)})`); } },
  { id: 24, name: 'Pneumatic reciprocation (s_pneu_recip)', sample: 's_pneu_recip', dt: 0.005,
    steps: [{ t: 0.2 }, { cmd: '1V1', pos: 'a' }, { wait: '1A1', ge: 99, max: 3 }, { cmd: '1V1', pos: 'b' }, { wait: '1A1', le: 1, max: 3 }, { cmd: '1V1', pos: 'a' }, { wait: '1A1', ge: 99, max: 3 }, { cmd: '1V1', pos: 'b' }, { wait: '1A1', le: 1, max: 3 }],
    probes: [['x', 'x', '1A1'], ['pA', 'p', '1A1.A'], ['pB', 'p', '1A1.B']], check: (s) => ok(!s.events.some(e => /timeout/.test(e)), s.events.filter(e => / reached /.test(e) || /timeout/.test(e)).map(e => e.split(' ')[0]).join(', ') + ' s (end of each stroke)') },
  { id: 25, name: 'Pneumatic AND and OR valves', type: 'pneumatic',
    parts: [['S1', 'std:p_source', 'S1'], ['S2', 'std:p_source', 'S2'], ['V1', 'std:v_p32', 'V1'], ['V2', 'std:v_p32', 'V2'], ['AN', 'std:p_and', 'AN'], ['OR', 'std:p_shuttle', 'OR'], ['X1', 'std:p_silencer', 'X1'], ['X2', 'std:p_silencer', 'X2']],
    lines: [['S1.1', 'V1.P'], ['S2.1', 'V2.P'], ['V1.T', 'X1.3'], ['V2.T', 'X2.3'], ['V1.A', 'AN.1'], ['V2.A', 'AN.1·2'], ['V1.A', 'OR.1'], ['V2.A', 'OR.1·2']],
    steps: [{ t: 0.3 }, { cmd: 'V1', pos: 'on' }, { t: 0.3 }, { cmd: 'V1', pos: 'rest' }, { cmd: 'V2', pos: 'on' }, { t: 0.3 }, { cmd: 'V1', pos: 'on' }, { t: 0.3 }], dt: 0.005,
    probes: [['and', 'p', 'AN.2'], ['or', 'p', 'OR.2'], ['a', 'p', 'V1.A'], ['b', 'p', 'V2.A']],
    check: (s) => { const rows = [[0.28, 0, 0], [0.58, 1, 0], [0.88, 0, 1], [1.18, 1, 1]]; const bad: string[] = []; const hi = (x: number) => x > 4, lo = (x: number) => x < 1;
      const tbl = rows.map(([t, a, b]) => { const A = at(s, 'and', t), O = at(s, 'or', t); const okA = a && b ? hi(A) : lo(A), okO = a || b ? hi(O) : lo(O); if (!okA || !okO) bad.push(`${a}${b}`); return `${a}${b}: AND ${f(A, 1)} OR ${f(O, 1)}`; });
      return ok(!bad.length, tbl.join('; ') + ' bar'); } },
  { id: 26, name: 'Sequence A+ B+ B− A− (s_sequence)', sample: 's_sequence', dt: 0.005,
    steps: [{ t: 0.2 }, { cmd: '1V1', pos: 'a' }, { wait: '1A1', ge: 199, max: 5 }, { cmd: '2V1', pos: 'a' }, { wait: '2A1', ge: 199, max: 5 }, { cmd: '2V1', pos: 'b' }, { wait: '2A1', le: 1, max: 5 }, { cmd: '1V1', pos: 'b' }, { wait: '1A1', le: 1, max: 5 }],
    probes: [['x1', 'x', '1A1'], ['x2', 'x', '2A1'], ['pP', 'p', '0P1.P']], check: (s) => ok(!s.events.some(e => /timeout/.test(e)), 'moves end at ' + s.events.filter(e => / reached /.test(e) || /timeout/.test(e)).map(e => e.split(' ')[0]).join(', ') + ' s') },
  { id: 27, name: 'PLC on-delay timer driving a solenoid', ...cylRig(), dt: 0.001,
    plc: { scan: 0.01, st: `PROGRAM Main
  VAR start : BOOL; t1 : TON; y1 : BOOL; END_VAR
  t1(IN := start, PT := T#500ms);
  y1 := t1.Q;
END_PROGRAM`, io: [{ var: 'y1', out: { tag: 'V1', sol: 'a' } }],
      // the same program on v0.8.0's scan: a TON on program time
      js: (v, now, m) => { if (v.start) { if (!m.run) { m.run = true; m.t0 = now; } v.y1 = now - m.t0 >= 0.5 - 1e-12; } else { m.run = false; v.y1 = false; } } },
    steps: [{ t: 0.2 }, { plc: ['start', true] }, { t: 0.8 }], probes: [['pos', 'st', 'V1', 'pos'], ['tsw', 'st', 'V1', 'tSwitch'], ['x', 'x', 'C1']],
    check: (s, g, info) => { const resp = num(info.values('V1').resp, 0.03), scan = g.plc!.scan; const tSet = parseFloat(s.events.find(e => / set start/.test(e)) || 'NaN');
      // the scan at the set time already ran when the solver reached it; the next scan sees start = TRUE
      const tScan = (Math.floor(tSet / scan + 1e-6) + 1) * scan; const T = tScan + 0.5 + resp;
      const iS = s.v.pos.findIndex((x, i) => i > 0 && x !== s.v.pos[0]); const tGot = iS > 0 ? s.t[iS] : NaN; const before = iS > 0 ? s.t[iS - 1] : NaN; const tsw = at(s, 'tsw', T + 0.001);
      const good = before < T - 1e-9 && tGot >= T - 1e-9 && tGot <= T + 0.0011 && Math.abs(tsw - T) < 1e-6;
      return ok(good, `start set at ${f(tSet, 4)} s, first scan that sees it ${f(tScan, 4)} s; preset 500 ms + response ${f(resp * 1000, 0)} ms → valve due at ${f(T, 4)} s; seen shifted at ${f(tGot, 4)} s (last sample before ${f(before, 4)} s), switching time recorded ${f(tsw, 6)} s`); },
    explain: 'v0.8.0 runs a scan after the solver step that passes the scan time, so its timer and its valve can land up to one step late; hydra-core runs the scan exactly at its time.' },
];
