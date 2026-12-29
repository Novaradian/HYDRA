// 0.8: prime movers. A hydraulic pump gives flow only while its shaft is driven: by an electric motor, servo motor or
// engine whose shaft is joined to the pump's shaft (ISO 1219-1 mechanical connection: the motor's shaft end placed on the
// pump's shaft end, the two shafts in line), by the motor built into a motor-pump unit, by hand (hand pump), by the
// drive symbol or electric motor whose tag is set as the pump's "Driven by" tag, or by an electric motor on an electric
// sheet with the same tag as the joined drive symbol (machine tags: its contactor / VFD / servo drive starts it).
// A motor that is only drawn near a pump does not drive it (Dec 28 fix: the nearest pump used to count as driven).
//   pump shaft speed  n = n_set × motor speed (0 … 1)                                [rpm]
//   torque the pump needs  T = Δp × Vg × displacement / (2π × ηm)                     [N·m]
//   torque the motor can give  Tmax = k × P / ω_rated   (k: induction 2.5, servo 3, engine 1.1)
// When T stays above Tmax for 0.2 s the motor stalls: the pump stops and the run says why, until the run is reset or
// the motor is switched off and on again. A pump with nothing driving it gives no flow.
// A pump / motor unit with nothing driving its shaft works as a hydraulic motor (it takes oil and turns its load).
import * as E from './elec';
import { geomOf, isConn, isAsm, simId, xfPoint, xfBB } from './geom';
import type { Flat, FlatEl } from './asm';
import { defaults } from './fields';

/** linear interpolation in a table of [x, y] rows (flat outside), the same as hydra-core's props::lerp_table */
export function lerpTable(tb: number[][] | undefined, x: number): number {
  if (!Array.isArray(tb) || !tb.length) return NaN; const r = tb.filter(q => Array.isArray(q) && Number.isFinite(+q[0]) && Number.isFinite(+q[1])).map(q => [+q[0], +q[1]]).sort((a, b) => a[0] - b[0]);
  if (!r.length) return NaN; if (x <= r[0][0]) return r[0][1];
  for (let i = 1; i < r.length; i++) if (x <= r[i][0]) { const [x0, y0] = r[i - 1], [x1, y1] = r[i]; return x1 === x0 ? y1 : y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
  return r[r.length - 1][1];
}

export type DriveKind = 'emotor' | 'servo' | 'engine' | 'builtin' | 'hand' | 'elec';
export type Drive = { kind: DriveKind; tag: string; label: string; p: number; n: number; elecTag?: string; /** 0.8: the drive symbol's values (motor model, protection) */ vals?: Record<string, any> };
export type PumpDrive = { el: FlatEl; drive: Drive | null };

const TMAX_K: Record<DriveKind, number> = { emotor: 2.5, servo: 3, engine: 1.1, builtin: 2.5, hand: 0, elec: 2.5 };
const ELEC_MOTORS = new Set(['e_motor3', 'e_motor_dc', 'e_vfd', 'e_servo']);
const num = (v: any, d: number) => { const x = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(x) && x > 0 ? x : d; };
const tagOf = (c: any) => String(c?.tag || '').trim();
/** power in W (values above 200 are W already, smaller ones kW, as the electric side reads them) */
const watts = (v: any, dW: number) => { const x = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(x) && x > 0 ? (x > 200 ? x : x * 1000) : dW; };

/** electric motors (and drives) on the electric sheets, by tag: their rated power (kW) and kind */
function elecMotors(p: any) {
  const m = new Map<string, { kw: number; servo: boolean }>();
  E.elecParts(p).forEach(e => { const id = e.g.item?.simAs || e.g.item?.id || ''; if (!ELEC_MOTORS.has(id)) return; const v = e.comp.values || {};
    const kw = watts(v.p, 5500) / 1000; const tg = tagOf(e.comp); const drv = String(v.drive || '').trim();
    [tg, id === 'e_vfd' || id === 'e_servo' ? drv : ''].filter(Boolean).forEach(t => { if (!m.has(t)) m.set(t, { kw, servo: id === 'e_servo' }); }); });
  return m;
}
// ---- shafts (ISO 1219-1 mechanical connection: two parallel lines 1.2 apart) ----
type Seg = [number, number, number, number]; // inner end x, y → outer end x, y (centre line of the shaft)
const shaftCache = new Map<string, Seg | null>();
/** the shaft drawn on a symbol, in its own coordinates: the pair of parallel lines 0.8 … 1.6 apart whose outer end lies
 *  farthest from the symbol's centre (null when the symbol draws none) */
export function shaftOf(ref: string): Seg | null {
  if (shaftCache.has(ref)) return shaftCache.get(ref)!; let best: Seg | null = null, bd = -1;
  try { const ents: any[] = ((geomOf(ref) as any).item?.ents || []).filter((e: any) => e && e.type === 'line' && !e.hidden);
    for (let i = 0; i < ents.length; i++) for (let j = i + 1; j < ents.length; j++) { const a = ents[i], b = ents[j];
      const ax = a.x2 - a.x1, ay = a.y2 - a.y1, la = Math.hypot(ax, ay); if (la < 2) continue; const ux = ax / la, uy = ay / la;
      // b in the same direction (flip it if drawn the other way), same length, offset sideways by the shaft width
      let b1x = b.x1, b1y = b.y1, b2x = b.x2, b2y = b.y2; if ((b2x - b1x) * ux + (b2y - b1y) * uy < 0) [b1x, b1y, b2x, b2y] = [b2x, b2y, b1x, b1y];
      const bx = b2x - b1x, by = b2y - b1y, lb = Math.hypot(bx, by); if (Math.abs(lb - la) > 0.3 || Math.abs(ux * by - uy * bx) / lb > 0.02) continue;
      const off = Math.abs((b1x - a.x1) * -uy + (b1y - a.y1) * ux); const along = (b1x - a.x1) * ux + (b1y - a.y1) * uy; if (off < 0.8 || off > 1.6 || Math.abs(along) > 0.3) continue;
      const m1x = (a.x1 + b1x) / 2, m1y = (a.y1 + b1y) / 2, m2x = (a.x2 + b2x) / 2, m2y = (a.y2 + b2y) / 2;
      const d1 = Math.hypot(m1x, m1y), d2 = Math.hypot(m2x, m2y); const seg: Seg = d2 >= d1 ? [m1x, m1y, m2x, m2y] : [m2x, m2y, m1x, m1y]; const d = Math.max(d1, d2);
      if (d > bd) { bd = d; best = seg; } } } catch { best = null; }
  shaftCache.set(ref, best); return best;
}
/** a symbol's shaft on its sheet (placed, turned, mirrored) */
export function shaftOn(c: any): Seg | null { const s = shaftOf(c.ref); if (!s) return null; const [x1, y1] = xfPoint(c, s[0], s[1]); const [x2, y2] = xfPoint(c, s[2], s[3]); return [x1, y1, x2, y2]; }
/** true when the drive symbol's shaft is joined to the pump's shaft: the two shafts in line (within 1 mm sideways) and
 *  the motor's shaft end on the pump's shaft (touching or overlapping, at most a 2 mm gap). A symbol without a drawn
 *  shaft is joined when the two symbols are drawn onto each other (outlines touching). */
export function shaftsJoined(drive: any, pump: any): boolean {
  const a = shaftOn(drive), b = shaftOn(pump);
  if (!a || !b) { // a symbol that draws no shaft (library multi-port pumps, stepper drive): joined only when drawn onto each other
    try { const A = xfBB(drive, geomOf(drive.ref).bb), B = xfBB(pump, geomOf(pump.ref).bb); return A[0] <= B[2] + 0.5 && B[0] <= A[2] + 0.5 && A[1] <= B[3] + 0.5 && B[1] <= A[3] + 0.5; } catch { return false; } }
  const bx = b[2] - b[0], by = b[3] - b[1], lb = Math.hypot(bx, by) || 1, ux = bx / lb, uy = by / lb;
  const ax = a[2] - a[0], ay = a[3] - a[1], la = Math.hypot(ax, ay) || 1; if (Math.abs(ux * ay - uy * ax) / la > 0.05) return false; // not parallel
  const side = (x: number, y: number) => Math.abs((x - b[0]) * -uy + (y - b[1]) * ux), along = (x: number, y: number) => (x - b[0]) * ux + (y - b[1]) * uy;
  if (side(a[0], a[1]) > 1 || side(a[2], a[3]) > 1) return false; // not in line
  const t1 = along(a[0], a[1]), t2 = along(a[2], a[3]); const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
  return hi >= -2 && lo <= lb + 2; // the shafts touch or overlap along their line
}
/** the pumps (and pump / motors) on a fluid sheet whose shaft the drive symbol `d` turns */
export function coupledPumps(sheet: any, d: any): any[] {
  return (sheet?.components || []).filter((c: any) => { if (c === d || isConn(c.ref) || isAsm(c.ref)) return false; let k = ''; try { k = geomOf(c.ref).cls; } catch { return false; } return (k === 'pump' || k === 'pumpmotor') && shaftsJoined(d, c); });
}
/** the prime mover of every hydraulic pump (and pump / motor) in a flattened run */
export function driveMap(p: any, f: Flat): Map<string, PumpDrive> {
  const out = new Map<string, PumpDrive>(); if (!p) return out; const em = elecMotors(p);
  const sheetOf = (id: string) => p.circuits?.[id];
  const drivesOn = new Map<string, any[]>(); // sheet -> drive symbols on it
  const fluidDrives = new Map<string, { c: any; sheet: string }>(); // tag -> drive symbol
  Object.keys(p.circuits || {}).forEach(id => { const sh = sheetOf(id); if (!sh || E.isElec(sh)) return;
    (sh.components || []).forEach((c: any) => { if (isConn(c.ref) || isAsm(c.ref)) return; let g: any; try { g = geomOf(c.ref); } catch { return; } if (g.cls !== 'drive' || g.domain === 'electrical') return; /* 0.8: a VFD / servo drive on a mixed sheet is electric, not a shaft drive */
      (drivesOn.get(id) || drivesOn.set(id, []).get(id)!).push(c); const tg = tagOf(c); if (tg && !fluidDrives.has(tg)) fluidDrives.set(tg, { c, sheet: id }); }); });
  const fromSymbol = (d: any): Drive => { const g = geomOf(d.ref); const id = simId(g); let dv0: any = {}; try { dv0 = defaults(g); } catch { /* no fields */ } const v = { ...dv0, ...(d.values || {}) }; const tg = tagOf(d);
    const servo = String(v.mkind || '').startsWith('Servo'); const kind: DriveKind = id === 'h_engine' ? 'engine' : servo ? 'servo' : 'emotor';
    const e = tg ? em.get(tg) : undefined;
    return { kind: e ? 'elec' : kind, tag: tg || g.name, label: (tg ? tg + ' ' : '') + (id === 'h_engine' ? 'engine' : servo || e?.servo ? 'servo motor' : 'electric motor'), p: e ? e.kw * 1000 : watts(v.p, 5500), n: num(v.n, 1450), elecTag: e ? tg : undefined, vals: v }; };
  for (const el of f.els) {
    const cls = el.g.cls; if ((cls !== 'pump' && cls !== 'pumpmotor') || el.medium === 'pneumatic') continue; const id = simId(el.g); const v = el.values || {};
    let drive: Drive | null = null; const want = String(v.drive || '').trim();
    if (id === 'h_hand_pump') drive = { kind: 'hand', tag: el.tag, label: 'hand lever', p: 0, n: num(v.n, 40) };
    else if (want && fluidDrives.has(want)) drive = fromSymbol(fluidDrives.get(want)!.c);
    else if (want && em.has(want)) { const e = em.get(want)!; drive = { kind: 'elec', tag: want, label: want + (e.servo ? ' servo motor' : ' electric motor'), p: e.kw * 1000, n: num(v.n, 1450), elecTag: want }; }
    else if (id === 'h_motorpump') { const tg = tagOf(el.comp); const e = em.get(tg); drive = { kind: e ? 'elec' : 'builtin', tag: tg, label: 'built-in motor', p: e ? e.kw * 1000 : watts(v.p, 5500), n: num(v.n, 1450), elecTag: e ? tg : undefined }; }
    else { const d = (drivesOn.get(el.sheet) || []).find(x => shaftsJoined(x, el.comp)); if (d) drive = fromSymbol(d); }
    out.set(el.key, { el, drive });
  }
  return out;
}
/** the equivalent load torque (N·m) and inertia (as kg at 0.1 m) of a hydraulic motor's load: constant torque, screw or winch */
export function motorLoad(v: Record<string, any>): { torque: number; inertia: number } | null {
  const mode = String(v.lmode || 'Constant torque'); const g = 9.81;
  if (mode.startsWith('Screw')) { const F = num(v.thrust, 10000), lead = num(v.lead, 0.01), eta = Math.min(1, num(v.seff, 90) / 100), m = num(v.lmass, 200);
    const torque = F * lead / (2 * Math.PI * eta); const J = m * (lead / (2 * Math.PI)) ** 2 + num(v.jscrew, 0.002); return { torque, inertia: J / 0.01 }; }
  if (mode.startsWith('Winch')) { const m = num(v.lmass, 500), r = num(v.drum, 0.3) / 2; return { torque: m * g * r, inertia: (m * r * r + num(v.jdrum, 0.05)) / 0.01 }; }
  return null;
}

// 0.8 technical preferences of the prime mover (Settings on the drive symbol: Motor model, Motor protection). The same
// laws as hydra-core's crates/hydra-physics/src/props/electric.rs (sizing sheets use those; tests/engine/sizing.ts checks
// that both agree):
//   Kloss  T / Tk = 2 / (s / sk + sk / s),  Tk = kbd · Tn,  sk = sn · (kbd + √(kbd² − 1)),  sn = (ns − n) / ns
//   speed at load T: s = sk · (Tk/T − √((Tk/T)² − 1));  current I = In · √(i0² + (1 − i0²) (s / sn)²), at most klr · In
//   protection: MCB I²t = 40 Ir², magnetic 4 / 7.5 / 15 × Ir;  overload class c: I²t = c · (7.2² − 1) · Ir²
export const syncSpeed = (n: number) => { for (const ns of [3000, 1500, 1000, 750, 600, 500]) if (n < ns && n > 0.85 * ns) return ns; for (const ns of [3600, 1800, 1200, 900]) if (n < ns && n > 0.85 * ns) return ns; return n * 1.04; };
export type MotorCurve = { p: number; n: number; ns: number; kbd: number; kst: number; klr: number; i0: number; In: number; J: number };
export function motorCurve(p: number, n: number, v: Record<string, any> = {}): MotorCurve {
  const eta = (+v.eta || 88) / 100, pf = +v.pf || 0.85, U = +v.un || 400;
  const In = +v.inr > 0 ? +v.inr : p / (Math.sqrt(3) * U * Math.min(1, Math.max(0.1, eta)) * Math.min(1, Math.max(0.1, pf)));
  return { p, n, ns: syncSpeed(n), kbd: Math.max(1.0001, +v.kbd || 2.5), kst: +v.kst || 2, klr: +v.klr || 6.5, i0: 0.4, In, J: Math.max(0, +v.jm || 0.02) };
}
export const mTn = (m: MotorCurve) => m.p / (m.n * 2 * Math.PI / 60);
export const mSn = (m: MotorCurve) => Math.max(1e-4, (m.ns - m.n) / m.ns);
export const mSk = (m: MotorCurve) => mSn(m) * (m.kbd + Math.sqrt(m.kbd * m.kbd - 1));
/** slip at load torque T, null above the breakdown torque */
export function mSlip(m: MotorCurve, T: number): number | null { const tk = m.kbd * mTn(m); if (T <= 0) return 0; if (T >= tk) return null; const r = tk / T; return mSk(m) * (r - Math.sqrt(r * r - 1)); }
export const mCurrent = (m: MotorCurve, s: number) => Math.min(m.klr * m.In, m.In * Math.sqrt(m.i0 * m.i0 + (1 - m.i0 * m.i0) * (s / mSn(m)) ** 2));
export type Prot = { kind: 'none' | 'mcb' | 'ovl'; mag: number; cls: number };
export function protOf(txt: string): Prot { const k = String(txt || 'None').toUpperCase();
  if (k.startsWith('MCB')) return { kind: 'mcb', mag: k.endsWith('B') ? 4 : k.endsWith('D') ? 15 : 7.5, cls: 0 };
  if (k.includes('CLASS')) return { kind: 'ovl', mag: Infinity, cls: +(k.match(/(\d+)\s*$/)?.[1] || 10) }; return { kind: 'none', mag: Infinity, cls: 0 }; }
export const protI2t = (p: Prot, ir: number) => p.kind === 'mcb' ? 40 * ir * ir : p.kind === 'ovl' ? p.cls * (7.2 * 7.2 - 1) * ir * ir : Infinity;
/** trip time (s) of a cold device at a steady current: 0 instant, Infinity never */
export function tripTime(p: Prot, i: number, ir: number) { if (p.kind === 'mcb' && i > p.mag * ir) return 0; const rate = i * i - ir * ir; return rate <= 0 || p.kind === 'none' ? Infinity : protI2t(p, ir) / rate; }

/** what the drives do while a run goes on: sets each pump's shaft speed from its prime mover and stalls an overloaded motor */
export class DriveSet {
  rows: { key: string; d: PumpDrive; on: boolean; stalled: boolean; over: number; orig: number | null; last: number | null; prm: string; T: number; Tmax: number; speed: number; heat: number; tripped: boolean; I: number; run: number; was: boolean }[] = [];
  notes: string[] = [];
  constructor(public map: Map<string, PumpDrive>) {}
  /** attach to a built run: remember each pump's set speed, add a "motor running" switch for prime movers drawn on the fluid sheet */
  attach(sim: any, elecOn: boolean) {
    this.rows = []; this.notes = [];
    this.map.forEach((d, key) => {
      const se = (sim.els as any[]).find(e => e.key === key && (e.kind === 'pump')); if (!se) return; // a pump / motor without a drive runs as a motor
      const L = sim.live.get(key) || {}; const prm = L.n ? 'n' : L.disp ? 'disp' : ''; if (!prm) return;
      const row = { key, d, on: true, stalled: false, over: 0, orig: L[prm].get() as number, last: null as number | null, prm, T: 0, Tmax: 0, speed: 0, heat: 0, tripped: false, I: NaN, run: 1, was: false }; this.rows.push(row);
      const dv = d.drive;
      if (!dv) this.notes.push(`${d.el.tag} has nothing driving its shaft, so it gives no flow. Join an electric motor, servo motor or engine to its shaft (place the motor's shaft end on the pump's shaft end), or set the pump's "Driven by" to the tag of a motor or of an electric motor on an electric sheet.`);
      else if (dv.kind === 'elec' && !elecOn) this.notes.push(`${d.el.tag} is driven by ${dv.label} on the electric sheet. The electric simulation is not running, so ${dv.elecTag} is taken as running.`);
      else if (dv.kind === 'elec') this.notes.push(`${d.el.tag} is driven by ${dv.label} on the electric sheet: it gives flow while ${dv.elecTag} runs (start it there with its contactor or drive).`);
      if (dv && dv.kind !== 'elec' && dv.kind !== 'hand') sim.live.set(key, { ...L, drv: { label: `${dv.label} running`, unit: '%', min: 0, max: 100, step: 100, scale: 100, get: () => row.on ? 1 : 0, set: (x: number) => { row.on = x >= 0.5; if (row.on) { row.stalled = false; row.over = 0; row.tripped = false; row.heat = 0; } } } });
    });
    return this;
  }
  /** call once per frame (or step) before the solver runs: elecSpeed(tag) is the electric motor's speed 0 … 1, or null when it is not in the run */
  update(sim: any, elecSpeed: (tag: string) => number | null, dt: number, elecLoad?: (tag: string, f: number) => void) {
    for (const r of this.rows) {
      const se = (sim.els as any[]).find(e => e.key === r.key); const L = sim.live.get(r.key)?.[r.prm]; if (!se || !L) continue;
      const dv = r.d.drive; const cur = L.get();
      if (r.last != null && Math.abs(cur - r.last) > 1e-9) r.orig = r.speed > 1e-6 ? cur / r.speed : cur; // the user moved the slider
      let sp = 0;
      if (dv) { if (dv.kind === 'elec') { const s = elecSpeed(dv.elecTag!); sp = s == null ? 1 : Math.abs(s); } else sp = r.on ? 1 : 0; }
      if (sp < 1e-4) sp = 0; // a motor that has run down
      // torque the pump needs at this pressure, and what the motor can give
      const v = r.d.el.values || {}; const em = Math.max(0.05, (+v.em || 90) / 100); const disp = r.prm === 'disp' ? (r.orig ?? 1) : (+v.disp || 100) / 100;
      const vgs = [+v.vg || 16e-6, ...(simId(r.d.el.g) === 'h_double_pump' ? [+v.vg2 || 8e-6] : [])];
      const nodes = se.nodes || []; const dp = Math.max(0, (sim.p[nodes[1]] ?? 0) - (sim.p[nodes[0]] ?? 0));
      const pumpsOfEl = (sim.els as any[]).filter(e => e.kind === 'pump' && (e.key === r.key || e.key.startsWith(r.key + ':')));
      const dps = pumpsOfEl.map(e => Math.max(0, (sim.p[e.nodes[1]] ?? 0) - (sim.p[e.nodes[0]] ?? 0)));
      // 0.8: a pump with efficiency curves (or a compensator response time) reports its own shaft torque from hydra-core
      // (ηhm from the curve at its Δp, the compensator's displacement share); otherwise Δp × Vg × disp / (2π ηm)
      const curves = String(v.effm || '').startsWith('Curve') || +v.pctau > 0; const tEng = pumpsOfEl.map(e => +e.state?.T);
      r.T = curves && tEng.length && tEng.every(Number.isFinite) ? tEng.reduce((s, x) => s + x, 0)
        : vgs.reduce((s, vg, i) => { const dpi = dps[i] ?? dp; const eh = String(v.effm || '').startsWith('Curve') ? Math.max(0.05, (lerpTable(v.emtab, dpi) || 90) / 100) : em; return s + dpi * vg * disp / (2 * Math.PI * eh); }, 0);
      const nRated = dv && dv.n > 0 ? dv.n : 1450; r.Tmax = dv && dv.p > 0 && TMAX_K[dv.kind] > 0 ? TMAX_K[dv.kind] * dv.p / (nRated * 2 * Math.PI / 60) : Infinity;
      // 0.8 motor model and protection (drive symbol): torque–speed curve, starting torque, run-up time from the inertia, current, trip
      const mv = dv?.vals || {}; const curveM = !!dv && dv.kind !== 'elec' && dv.kind !== 'hand' && dv.kind !== 'engine' && String(mv.mmodel || '').startsWith('Torque');
      const prot = dv && dv.kind !== 'elec' && dv.kind !== 'hand' ? protOf(mv.brk) : protOf('None');
      let nf = 1; // motor speed ÷ rated speed
      if (dv && dv.p > 0 && (curveM || prot.kind !== 'none')) {
        const m = motorCurve(dv.p, nRated, mv); const tn = mTn(m); if (curveM) r.Tmax = m.kbd * tn;
        const starting = sp > 0.05 && !r.was; if (starting) r.run = curveM ? 0 : 1; r.was = sp > 0.05 && !r.stalled && !r.tripped;
        // starting: the motor must give more than the pump's torque at standstill; it runs up in J · ωs / (mean accelerating torque)
        if (curveM && starting && r.T > m.kst * tn) { r.stalled = true; sim.warn?.add?.(`${dv.label} cannot start: pump ${r.d.el.tag} needs ${r.T.toFixed(0)} N·m, the starting torque is ${(m.kst * tn).toFixed(0)} N·m.`); }
        if (curveM && r.run < 1 && sp > 0.05) { const acc = Math.max(0.05 * tn, (m.kst + m.kbd) / 2 * tn - r.T); const tRun = m.J * m.ns * 2 * Math.PI / 60 / acc; r.run = tRun > 0 ? Math.min(1, r.run + dt / tRun) : 1; }
        const s = mSlip(m, r.T); const running = sp > 0.05 && !r.stalled && !r.tripped;
        if (curveM && s != null && running) nf = (r.run < 1 ? r.run : 1) * m.ns * (1 - s) / nRated;
        r.I = !running ? 0 : r.run < 1 || s == null ? m.klr * m.In : mCurrent(m, curveM ? s : mSn(m) * r.T / tn);
        if (prot.kind !== 'none' && running) { const ir = +mv.ibr > 0 ? +mv.ibr : m.In; const rate = r.I * r.I - ir * ir; if (rate > 0) r.heat += rate * dt; else r.heat *= Math.exp(-dt / 30);
          if ((prot.kind === 'mcb' && r.I > prot.mag * ir) || r.heat >= protI2t(prot, ir)) { r.tripped = true;
            sim.warn?.add?.(`${dv.label}: ${String(mv.brk)} tripped at ${r.I.toFixed(1)} A (rated ${ir.toFixed(1)} A) — pump ${r.d.el.tag} needs ${r.T.toFixed(0)} N·m at ${(dp / 1e5).toFixed(0)} bar. Switch the motor off and on to reset.`); } }
      }
      if (sp > 0.05 && r.T > r.Tmax) { r.over += dt; if (r.over > 0.2 && !r.stalled) { r.stalled = true;
        sim.warn?.add?.(`${dv!.label} stalled: pump ${r.d.el.tag} needs ${r.T.toFixed(0)} N·m at ${(dp / 1e5).toFixed(0)} bar, the motor gives at most ${r.Tmax.toFixed(0)} N·m (${(dv!.p / 1000).toFixed(1)} kW). Lower the relief setting or fit a bigger motor.`); } }
      else r.over = 0;
      // 0.8: a motor on the electric sheet draws current from the pump's torque (I ÷ In = √(i0² + (1 − i0²) (T / Tn)²)); its
      // breaker / overload relay there trips through the electric simulation and stops the motor (its speed goes to 0)
      if (dv?.kind === 'elec' && elecLoad && dv.p > 0) { const tn = dv.p / (nRated * 2 * Math.PI / 60); const f = sp > 0.05 ? Math.sqrt(0.16 + 0.84 * (r.T / tn) ** 2) : 1;
        if (!(Math.abs(f - (r as any).lf) < 0.005)) { (r as any).lf = f; elecLoad(dv.elecTag!, f); } }
      if (r.stalled || r.tripped) sp = 0;
      r.speed = sp; const want = (r.orig ?? 0) * sp * (sp > 0 ? nf : 1); r.last = want; if (Math.abs(cur - want) > 1e-9) L.set(want);
      se.drive = { label: dv?.label || 'no drive', speed: sp, T: r.T, Tmax: r.Tmax, stalled: r.stalled, ...(Number.isFinite(r.I) ? { I: r.I, tripped: r.tripped } : {}) };
    }
  }
  /** give the pumps their set speed back (the run stops) */
  release(sim: any) { for (const r of this.rows) { const L = sim.live.get(r.key)?.[r.prm]; if (L && r.orig != null) L.set(r.orig); } }
}
