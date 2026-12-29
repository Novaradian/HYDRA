// The part layer the screen reads while hydra-core runs a fluid circuit (hydraulic and pneumatic).
// hydra-core (crates/hydra-physics, crates/hydra-sim) owns every equation: flows, capacities, motion, switching, heat.
// Here each placed part only keeps what the Circuit Designer and the Simulation tab show:
//  - `state`: the part's state object; hydra-core's state of the part with the same key is copied into it after every
//    engine step (valve position, cylinder x / v / force, pump and valve flows, switch states …),
//  - `sync`: readouts worked out from hydra-core's numbers (its port flows, pressures and oil temperature),
//  - `read`: the text, value and detail shown next to the part,
//  - live sliders (`s.live`) and valve commands, which engine/coresim.ts passes to hydra-core.
// Pressures are gauge (Pa); hydraulic flows m³/s, pneumatic flows kg/s (as hydra-core reports them).
import { valvePositions, valveRest, posLetters, simId } from '../designer/geom';
import type { FlatEl } from '../designer/asm';
import type { Sim } from './coresim';

export const BAR = 1e5, PATM = 101325, RT = 287.05 * 293.15, KAP = 1.2, RHO0 = 1.185, G = 9.81;
export type Readout = { text: string; detail?: string; val?: number; unit?: string; on?: boolean };
/** one part as the screen sees it (several for parts hydra-core splits, e.g. a double pump or a tank with several ports) */
export type SimEl = { key: string; tag: string; el?: FlatEl; nodes: number[]; kind: string; state?: any; read?: (s: Sim) => Readout; sync?: (s: Sim) => void; [k: string]: any };

const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
const node = (e: FlatEl, k: string) => e.ports[k] ?? -1;
export const fmtP = (p: number) => `${(p / BAR).toFixed(p < 10 * BAR ? 2 : 1)} bar`;
const fmtQ = (q: number, H: boolean) => H ? `${(q * 60000).toFixed(1)} L/min` : `${(q / RHO0 * 60000).toFixed(0)} Nl/min`;
// value of the placed part (SI base) with a fallback
const V = (e: FlatEl, k: string, d: number) => { const x = e.values?.[k]; return typeof x === 'number' && isFinite(x) ? x : d; };
const isH = (e: FlatEl) => e.medium !== 'pneumatic' && !(e.g.domain === 'pneumatic');
const pAt = (s: Sim, n: number) => n >= 0 ? s.p[n] : 0;

/** the screen side of one placed part; null when hydra-core does not simulate it either */
export function build(s: Sim, e: FlatEl): SimEl | SimEl[] | null {
  const g = e.g, v = e.values, id = simId(g), H = Object.values(e.ports).length ? s.hyd[Object.values(e.ports)[0]] : isH(e);
  const K = (k: string) => node(e, k); const base = { key: e.key, tag: e.tag, el: e };
  switch ((e as any).simCls || g.cls) {
    case 'tank': return tank(s, e, H);
    case 'pump': case 'pumpmotor': return pump(s, e, H);
    case 'source': { const a = K('1') >= 0 ? K('1') : K('P'); /* h_source: port P */ return { ...base, nodes: [a], kind: 'source', read: ss => ({ text: fmtP(pAt(ss, a)) }) }; }
    case 'valve': return g.valve ? dcv(s, e, H) : passthrough(s, e, H);
    case 'pressure': return pressureValve(s, e, H);
    case 'check': return checkValve(s, e, H);
    case 'flow': return flowValve(s, e, H);
    case 'shutoff': { const a = K('1'), b = K('2'); const st = { open: (v.state || 'Open') === 'Open', q: 0 };
      return { ...base, nodes: [a, b], kind: 'shutoff', state: st, sync: ss => { st.q = st.open ? ss.qIn(e.key, b) : 0; }, read: () => ({ text: (st.open ? 'open' : 'closed') + (st.open ? ' · ' + fmtQ(st.q, H) : ''), on: st.open }) }; }
    case 'cylinder': case 'rotary': return actuator(s, e, H);
    case 'motor': return H ? motor(s, e) : pneuMotor(e);
    case 'accumulator': return accumulator(e);
    case 'receiver': { const a = K('1'), b = K('2'); const Vr = V(e, 'vol', 0.05); return { ...base, nodes: [a, b], kind: 'receiver', read: ss => ({ text: `${fmtP(pAt(ss, a))} · ${(Vr * 1000).toFixed(0)} L` }) }; }
    case 'gauge': case 'switch': case 'sensor': return sensor(s, e, H);
    case 'filter': return filter(e, H);
    case 'cooler': case 'heater': return thermal(e, H);
    case 'dryer': case 'lubricator': case 'connection': return passthrough(s, e, H);
    case 'frl': return regulator(s, e);
    case 'silencer': case 'exhaust': return Object.keys(e.ports).map((k, i) => ({ ...base, key: i ? e.key + ':' + k : e.key, nodes: [K(k)], kind: 'vent' }));
    case 'logic': return logic(e);
    case 'vacuum': return vacuum(e);
    case 'intensifier': { const o = K('OUT'); return { ...base, nodes: [K('IN'), o, K('R')], kind: 'intensifier', read: ss => ({ text: o >= 0 ? fmtP(ss.p[o]) : '' }) }; }
    case 'cartridge': { const st = { open: false }; return { ...base, nodes: [K('A'), K('B'), K('X'), K('Z1')], kind: 'cartridge', state: st, read: () => ({ text: st.open ? 'open' : 'closed', on: st.open }) }; }
    case 'nozzle': { const a = K('1'); const lv = { on: String(v.trig || 'Released') === 'Pressed' ? 1 : id === 'p_spraygun' ? 1 : 0 }; const st = { q: 0 };
      s.live.set(e.key, { on: { label: id === 'p_spraygun' ? 'Nozzle open' : 'Trigger (pressed)', unit: '%', min: 0, max: 100, step: 100, scale: 100, get: () => lv.on, set: (x: number) => { lv.on = x > 0.5 ? 1 : 0; } } });
      return { ...base, nodes: [a], kind: 'nozzle', sync: ss => { st.q = -ss.qIn(e.key, a); }, read: ss => ({ text: lv.on ? `blowing · ${fmtQ(st.q, false)}` : `closed · ${fmtP(pAt(ss, a))}`, on: !!lv.on }) }; }
    case 'charging': return chargingValve(s, e);
    case 'compensator': return compensator(e, H);
    case 'drive': return null;
  }
  // custom parts: two working ports act as a plain connection (hydra-core says so in its issues), anything else is left out
  if (Object.keys(e.ports).length === 2) return passthrough(s, e, H);
  return null;
}

// line parts with a rated pressure drop (hoses, couplings, dryers, flow meters, custom parts): hydra-core sends q, dp
function passthrough(s: Sim, e: FlatEl, H: boolean): SimEl | null {
  const ks = Object.keys(e.ports); if (ks.length < 2) return null; const id = simId(e.g);
  if (id === 'h_qc_disc' || id === 'h_plug' || id === 'h_blind_plate') return { key: e.key, tag: e.tag, el: e, nodes: [], kind: 'blocked', read: () => ({ text: 'closed (disconnected)' }) };
  // 0.8 pipe / hose model: hydra-core also reports the velocity, Reynolds number and friction factor
  const nodes = [...new Set(ks.map(k => e.ports[k]))]; const st = { q: 0, dp: 0, v: NaN, Re: NaN, f: NaN }; void s;
  return { key: e.key, tag: e.tag, el: e, nodes, kind: 'pass', state: st, read: () => ({ text: `${fmtQ(Math.abs(st.q), H)} · Δp ${fmtP(Math.abs(st.dp))}`, ...(Number.isFinite(st.Re) ? { detail: `${Math.abs(st.v).toFixed(2)} m/s · Re ${st.Re.toFixed(0)} (${st.Re < 2300 ? 'laminar' : 'turbulent'}) · f ${st.f.toFixed(4)}` } : {}) }) };
}
function filter(e: FlatEl, H: boolean): SimEl | null {
  const ks = Object.keys(e.ports); const a = node(e, ks[0]), b = ks[1] ? node(e, ks[1]) : -1; if (b < 0) return null;
  const id = simId(e.g); const byp = V(e, 'dp', (H ? 3 : 0.5) * BAR); const hasBy = /bypass/.test(id); const st = { q: 0, dp: 0, bypass: false };
  return { key: e.key, tag: e.tag, el: e, nodes: [a, b], kind: 'pass', state: st,
    // 0.8.2: a filter without a bypass has no direction, so the sign of q and Δp only tells which port was joined first:
    // show them unsigned and check the clog limit on |Δp| (it never showed when drawn the other way round). A filter with a
    // bypass keeps the sign: its check valve opens one way only. Display only: the solver's numbers are unchanged.
    read: () => { const dp = hasBy ? st.dp : Math.abs(st.dp), q = hasBy ? st.q : Math.abs(st.q);
      return { text: `Δp ${fmtP(dp)} · ${fmtQ(q, H)}${dp > byp ? (hasBy ? ' · bypass open' : ' · clogged!') : ''}`, on: dp > byp }; } };
}
// tanks: one part per port; the oil temperature is hydra-core's (its thermal model of the tank)
function tank(s: Sim, e: FlatEl, H: boolean): SimEl[] {
  const els: SimEl[] = Object.keys(e.ports).map((k, i) => ({ key: i ? e.key + ':' + k : e.key, tag: e.tag, el: e, nodes: [node(e, k)], kind: 'tank' }));
  if (H && !s.thermal.init) { s.thermal.T = V(e, 'temp', 313.15) - 273.15; s.thermal.Tamb = V(e, 'tamb', 298.15) - 273.15; s.thermal.init = true; }
  if (!els.length) els.push({ key: e.key, tag: e.tag, el: e, nodes: [], kind: 'tank' });
  els[0].read = () => ({ text: `${(V(e, 'vol', 0.06) * 1000).toFixed(0)} L · ${s.thermal.T.toFixed(1)} °C` });
  return els;
}
// coolers and heaters: the power shown follows the oil temperature and the flow hydra-core sends through
function thermal(e: FlatEl, H: boolean): SimEl {
  const ks = Object.keys(e.ports); const a = ks[0] ? node(e, ks[0]) : -1, b = ks[1] ? node(e, ks[1]) : -1; const heat = e.g.cls === 'heater'; const P0 = V(e, 'p', heat ? 2000 : 3000), tset = V(e, 'tset', (heat ? 35 : 45) + 273.15) - 273.15;
  const thru = a >= 0 && b >= 0; const qr = V(e, 'q', 60 / 60000); const st = { q: 0, w: 0 }; void H;
  return { key: e.key, tag: e.tag, el: e, nodes: thru ? [a, b] : [], kind: 'thermal',
    sync: ss => { st.q = thru ? ss.qIn(e.key, b) : qr; const f = thru ? clamp01(Math.abs(st.q) / qr) : 1; const T = ss.thermal.T;
      st.w = heat ? (T < tset ? P0 : 0) : (T > tset ? -P0 * Math.max(0, T - ss.thermal.Tamb) / 40 * f : 0); },
    read: () => ({ text: `${st.w >= 0 ? (heat ? 'heating ' : '') : 'cooling '}${(Math.abs(st.w) / 1000).toFixed(2)} kW${thru ? ' · ' + fmtQ(Math.abs(st.q), true) : ''}`, on: Math.abs(st.w) > 1 }) };
}

// ----- pumps and compressors -----
function pump(s: Sim, e: FlatEl, H: boolean): SimEl[] {
  const v = e.values, id = simId(e.g);
  if (!H) {
    if (id === 'p_vacpump') { const a = node(e, 'V'); return [{ key: e.key, tag: e.tag, el: e, nodes: [a], kind: 'vacpump', read: ss => ({ text: fmtP(pAt(ss, a)) }) }]; }
    const a = node(e, '1'); const st = { on: true, q: 0 };
    return [{ key: e.key, tag: e.tag, el: e, nodes: [a], kind: 'compressor', state: st, read: ss => ({ text: `${st.on ? 'running' : 'off (cut-out)'} · ${fmtP(pAt(ss, a))} · ${fmtQ(st.q, false)}`, on: st.on }) }];
  }
  const em = V(e, 'em', 90) / 100; const lp = { n: V(e, 'n', 1450), disp: V(e, 'disp', 100) / 100 }; const varP = /var|pc/.test(id);
  s.live.set(e.key, varP ? { disp: { label: 'Displacement', unit: '%', min: 0, max: 100, step: 1, scale: 100, get: () => lp.disp, set: (x: number) => { lp.disp = x; } } } : { n: { label: 'Drive speed', unit: 'rpm', min: 0, max: Math.max(3000, lp.n * 1.5), step: 10, scale: 1, get: () => lp.n, set: (x: number) => { lp.n = x; } } });
  const bOut = String(v.dir || 'A out').startsWith('B');
  const pairs: [string, string][] = id === 'h_double_pump' ? [['S1', 'P1'], ['S2', 'P2']] : e.ports['P'] != null ? [['S', 'P']] : bOut ? [['A', 'B']] : [['B', 'A']];
  return pairs.map(([si, so], k) => {
    // 0.8: T, Pin, ev, ehm come from hydra-core when the pump has efficiency curves or a compensator response time (NaN otherwise)
    const a = node(e, si), b = node(e, so), l = node(e, 'L'); const st = { q: 0, T: NaN, Pin: NaN, ev: NaN, ehm: NaN, eps: NaN };
    const self: any = { key: k ? e.key + ':' + so : e.key, tag: e.tag, el: e, nodes: [a, b, l], kind: 'pump', state: st,
      // 0.8: the prime mover's state (designer/drives.ts sets self.drive each frame)
      read: (ss: any) => { const d = (k ? null : self.drive) || (pairs.length > 1 ? (s.els.find((x: any) => x.key === e.key) as any)?.drive : null) || self.drive;
        const dt = !d ? '' : d.stalled ? ' · motor stalled' : d.speed <= 0 ? (d.label === 'no drive' ? ' · no motor' : ' · motor off') : d.speed < 0.995 ? ` · motor ${(d.speed * 100).toFixed(0)} %` : '';
        const tech = Number.isFinite(st.Pin) ? ` · ${st.T.toFixed(1)} N·m · ηv ${(st.ev * 100).toFixed(1)} % · ηhm ${(st.ehm * 100).toFixed(1)} %${Number.isFinite(st.eps) && st.eps < 0.999 ? ` · displacement ${(st.eps * 100).toFixed(0)} %` : ''}` : '';
        const dr = d && Number.isFinite(d.I) ? ` · motor ${d.I.toFixed(1)} A${d.tripped ? ' · protection tripped' : ''}` : '';
        return { text: `${(st.q * 60000).toFixed(1)} L/min · ${fmtP(pAt(ss, b))}${dt}`, val: st.q, detail: `drive ${((Number.isFinite(st.Pin) ? st.Pin : (st.q * Math.max(0, pAt(ss, b))) / em) / 1000).toFixed(2)} kW` + tech + (d && Number.isFinite(d.Tmax) ? ` · ${d.T.toFixed(0)} of ${d.Tmax.toFixed(0)} N·m` : '') + dr }; } };
    return self;
  });
}

// ----- directional valves (Valve Creator definitions) -----
// hydra-core shifts the spool (clicks, pilots, cams, solenoids, response time); its state is copied into `state`
function dcv(s: Sim, e: FlatEl, H: boolean): SimEl {
  const d = e.g.valve, v = e.values, n = valvePositions(d), rest = valveRest(d), L = posLetters(n);
  const startTxt = String(v.start || ''); let start = L.findIndex(x => startTxt.startsWith(x + ' ') || startTxt === x); if (start < 0) start = rest;
  const nodes = Object.keys(e.ports).map(k => e.ports[k]);
  // proportional / servo valves: a command −100…+100 % opens side a or b in proportion (slider while running)
  const prop = [...d.ops.left, ...d.ops.right].some((o: any) => o.type === 'proportional' || o.type === 'servo'); const lvv = { cmd: 0 };
  if (prop) s.live.set(e.key, { cmd: { label: 'Command (a ← 0 → b)', unit: '%', min: -100, max: 100, step: 1, scale: 100, get: () => lvv.cmd, set: (x: number) => { lvv.cmd = x; } } });
  const st = { pos: start, target: start, tSwitch: 0, from: start, holder: '' as '' | 'L' | 'R', q: 0 };
  const se: any = { key: e.key, tag: e.tag, el: e, nodes, kind: 'valve', state: st, n, rest, letters: L, sol: { on: false, a: false, b: false },
    // a click on a valve box (engine/coresim.ts sends it to hydra-core)
    command: (pos: number) => { pos = Math.max(0, Math.min(n - 1, pos)); st.target = pos; },
    read: () => ({ text: `position ${L[st.pos]}${st.pos !== st.target ? ' → ' + L[st.target] : ''}${st.pos === rest ? ' (normal)' : ''}${st.q > 1e-7 ? ' · ' + fmtQ(st.q, H) : ''}${se.sol.on ? ` · PLC: ${se.sol.a ? 'sol a ON' : se.sol.b ? 'sol b ON' : 'de-energised'}` : ''}`, ...(d.pswitch ? { detail: d.pswitch === 'lvdt' ? `spool feedback ${prop ? Math.round(lvv.cmd * 100) : (st.pos - rest) * 100} %` : `position switch ${st.pos === rest ? 'at rest' : 'actuated'}`, on: st.pos !== rest } : {}) })
  };
  return se;
}

// ----- pressure valves: setting (live), the flow hydra-core sends, open / closed -----
function pressureValve(s: Sim, e: FlatEl, H: boolean): SimEl | null {
  const id = simId(e.g); const lp = { set: V(e, 'set', H ? 100 * BAR : 6 * BAR) };
  s.live.set(e.key, { set: { label: 'Setting', unit: 'bar', min: 0, max: Math.max(H ? 400 : 16, lp.set / BAR * 2), step: H ? 1 : 0.1, scale: 1 / BAR, get: () => lp.set, set: (x: number) => { lp.set = x; } } });
  const band = H ? Math.max(0.2 * BAR, V(e, 'dpr', 5 * BAR)) : V(e, 'band', 0.25 * BAR);
  const P_ = node(e, 'P'), T_ = node(e, 'T'), A_ = node(e, 'A'), X_ = node(e, 'X');
  const base = { key: e.key, tag: e.tag, el: e, kind: 'pressure' }; const st = { q: 0, open: 0 };
  if (!H) {
    if (e.ports['2'] != null) return regulator(s, e);
    const a = node(e, '1'); return { ...base, nodes: [a], sync: ss => { st.open = clamp01((pAt(ss, a) - lp.set) / band); }, read: () => ({ text: st.open > 0 ? 'blowing off' : `closed (opens at ${fmtP(lp.set)})`, on: st.open > 0 }) };
  }
  if (/relief_cross/.test(id)) return { ...base, nodes: [node(e, 'A'), node(e, 'B'), node(e, 'A1'), node(e, 'B1')], read: () => ({ text: `lp.set ${fmtP(lp.set)}` }) };
  if (id === 'h_reducing3') { const st3 = { q: 0, rel: 0 };
    return { ...base, nodes: [P_, A_, T_], state: st3, read: ss => ({ text: `${fmtP(pAt(ss, A_))} (set ${fmtP(lp.set)}) · ${st3.rel > 1e-7 ? 'relieving ' + fmtQ(st3.rel, true) : fmtQ(st3.q, true)}` }) }; }
  if (/reduc/.test(id)) return { ...base, nodes: [P_, A_], state: st, read: ss => ({ text: `${fmtP(pAt(ss, A_))} (set ${fmtP(lp.set)}) · ${fmtQ(st.q, true)}` }) };
  if (/sequence|unloading/.test(id)) { const out_ = /unloading/.test(id) ? T_ : A_; const pil = X_ >= 0 && (/ext|unloading/.test(id)) ? X_ : P_;
    return { ...base, nodes: [P_, out_, pil], state: st, read: () => ({ text: st.open > 0 ? `open · ${fmtQ(st.q, true)}` : `closed (opens at ${fmtP(lp.set)})`, on: st.open > 0 }) }; }
  if (id === 'h_counterbal_dual') { const stq = { a: 0, b: 0 };
    return { ...base, nodes: [node(e, 'A'), node(e, 'B'), node(e, 'A1'), node(e, 'B1')], state: stq,
      read: () => ({ text: `holding ${fmtP(lp.set)}${Math.abs(stq.a) + Math.abs(stq.b) > 1e-7 ? ` · A ${fmtQ(Math.abs(stq.a), true)} · B ${fmtQ(Math.abs(stq.b), true)}` : ''}` }) }; }
  if (/counterbal|overcentre/.test(id)) { const a = id === 'h_overcentre' ? node(e, 'V') : node(e, '1'), b = id === 'h_overcentre' ? node(e, 'C') : node(e, '2'); const x = id === 'h_overcentre' ? X_ : -1;
    return { ...base, nodes: [a, b, x], state: st, read: () => ({ text: `holding ${fmtP(lp.set)}${Math.abs(st.q) > 1e-7 ? ' · ' + fmtQ(Math.abs(st.q), true) : ''}` }) }; }
  if (P_ < 0 && T_ < 0) return null;
  return { ...base, nodes: [P_, T_, X_], state: st, read: () => ({ text: st.q > 1e-6 ? `relieving ${(st.q * 60000).toFixed(1)} L/min` : `closed (set ${fmtP(lp.set)})`, on: st.q > 1e-6 }) };
}
function regulator(s: Sim, e: FlatEl): SimEl { const lp = { set: V(e, 'set', 6 * BAR) }; s.live.set(e.key, { set: { label: 'Regulated pressure', unit: 'bar', min: 0, max: 16, step: 0.1, scale: 1 / BAR, get: () => lp.set, set: (x: number) => { lp.set = x; } } });
  const a = node(e, '1'), b = node(e, '2'), x = node(e, '3'); const st = { q: 0 };
  return { key: e.key, tag: e.tag, el: e, nodes: [a, b, x], kind: 'regulator', state: st, read: ss => ({ text: `${fmtP(pAt(ss, b))} (set ${fmtP(lp.set)}) · ${fmtQ(st.q, false)}` }) }; }
// accumulator charging: pump P charges A through the check until the cut-out pressure, then unloads P → T until A falls to the cut-in pressure
function chargingValve(s: Sim, e: FlatEl): SimEl { const p = node(e, 'P'), a = node(e, 'A'), t = node(e, 'T'); const pOn = V(e, 'pon', 140 * BAR); const st = { charging: true, q: 0 }; const st2 = { off: V(e, 'poff', 160 * BAR) };
  s.live.set(e.key, { poff: { label: 'Cut-out pressure', unit: 'bar', min: 0, max: 350, step: 1, scale: 1 / BAR, get: () => st2.off, set: (x: number) => { st2.off = x; } } });
  return { key: e.key, tag: e.tag, el: e, nodes: [p, a, t], kind: 'charging', state: st, sync: ss => { st.q = -ss.qIn(e.key, p); },
    read: ss => ({ text: `${st.charging ? 'charging' : 'unloading P → T'} · accumulator ${fmtP(pAt(ss, a))}`, detail: `cut-in ${fmtP(Math.min(pOn, st2.off - BAR))} · cut-out ${fmtP(st2.off)}`, on: st.charging }) }; }
// 2-way pressure compensator: throttles 1 → 2 so that p2 − p3 (Δp across the downstream metering orifice) stays at the set value
function compensator(e: FlatEl, H: boolean): SimEl { const a = node(e, '1'), b = node(e, '2'), x = node(e, '3'); const dp = V(e, 'dpc', 10 * BAR), band = 2 * BAR; const st = { q: 0, o: 0 };
  return { key: e.key, tag: e.tag, el: e, nodes: [a, b, x], kind: 'compensator', sync: ss => { st.q = ss.qIn(e.key, b); st.o = clamp01((dp - (pAt(ss, b) - pAt(ss, x))) / band); }, read: () => ({ text: `Δp ${fmtP(dp)} · ${fmtQ(st.q, H)} · ${Math.round(st.o * 100)} % open` }) }; }

// ----- non-return valves -----
function checkValve(s: Sim, e: FlatEl, H: boolean): SimEl { const id = simId(e.g); void s;
  if (id === 'h_dpoc' || id === 'e_V11_5_4_04') return { key: e.key, tag: e.tag, el: e, nodes: [node(e, 'A'), node(e, 'A1'), node(e, 'B'), node(e, 'B1')], kind: 'check', read: () => ({ text: id === 'h_dpoc' ? 'holding / pilot-released' : 'A → A1, B → B1 free' }) };
  const st = { q: 0 };
  return { key: e.key, tag: e.tag, el: e, nodes: [node(e, '1'), node(e, '2'), node(e, 'X')], kind: 'check', state: st, read: () => ({ text: Math.abs(st.q) > 1e-7 ? `open · ${fmtQ(Math.abs(st.q), H)}` : 'closed', on: Math.abs(st.q) > 1e-7 }) }; }

// ----- flow control -----
function flowValve(s: Sim, e: FlatEl, H: boolean): SimEl | null { const id = simId(e.g); const qr = V(e, 'q', H ? 20 / 60000 : 100 / 60000);
  const lv = { open: V(e, 'open', 50) / 100 }; s.live.set(e.key, { open: { label: 'Opening', unit: '%', min: 0, max: 100, step: 1, scale: 100, get: () => lv.open, set: (x: number) => { lv.open = x; } } });
  const st = { q: 0 };
  if (id === 'h_divider' || id === 'h_divcomb') { const p = node(e, 'P'), a = node(e, 'A'), b = node(e, 'B'); const sh = V(e, 'ratio', 50) / 100;
    // the spool shares the inlet flow in the set ratio (within its accuracy) as long as both outlets can take it
    return { key: e.key, tag: e.tag, el: e, nodes: [p, a, b], kind: 'flow', sync: ss => { st.q = -ss.qIn(e.key, p); }, read: () => ({ text: `${fmtQ(st.q, H)} · ${Math.round(sh * 100)} : ${Math.round((1 - sh) * 100)}` }) }; }
  if (id === 'h_fcv3') { const qs = qr * lv.open; return { key: e.key, tag: e.tag, el: e, nodes: [node(e, 'P'), node(e, 'A'), node(e, 'T')], kind: 'flow', read: () => ({ text: `${fmtQ(qs, true)} to A, excess to T` }) }; }
  return { key: e.key, tag: e.tag, el: e, nodes: [node(e, '1'), node(e, '2')], kind: 'flow', state: st, read: () => ({ text: `${fmtQ(st.q, H)} · ${Math.round(lv.open * 100)} %` }) }; }

// ----- actuators: cylinders, semi-rotary (position, speed, force, end stops and impacts are hydra-core's) -----
function actuator(s: Sim, e: FlatEl, H: boolean): SimEl {
  const v = e.values, id = simId(e.g), rot = e.g.cls === 'rotary';
  const Lmax = rot ? Math.max(1, V(e, 'swing', 180)) * Math.PI / 180 : Math.max(0.002, V(e, 'stroke', 0.2));
  const nodes = ['A', 'B', 'A1', 'B1', 'A2', 'B2'].filter(k => e.ports[k] != null).map(k => e.ports[k]); void H;
  // load profile (positive = against extension / forward rotation): the slider sets the constant load or scales the profile
  const mode = String(v.lmode || 'Constant'); const lv = { F: V(e, 'fext', rot ? V(e, 'torque', 0) : 0), scale: 1 };
  s.live.set(e.key, { load: { label: mode === 'Constant' ? (rot ? 'Load torque' : 'Load force') : 'Load (× profile)', unit: mode === 'Constant' ? (rot ? 'N·m' : 'kN') : '%', min: mode === 'Constant' ? (rot ? -500 : -200) : 0, max: mode === 'Constant' ? (rot ? 2000 : 500) : 300, step: mode === 'Constant' ? (rot ? 1 : 0.5) : 5, scale: mode === 'Constant' ? (rot ? 1 : 1e-3) : 100,
    get: () => mode === 'Constant' ? lv.F : lv.scale, set: (x: number) => { if (mode === 'Constant') lv.F = x; else lv.scale = x; } } });
  const st = { x: (String(v.start || '').startsWith('Ext') || String(v.start || '') === 'End' ? Lmax : 0), v: 0, L: Lmax, F: 0, Fl: 0, mode: '', seat: 0, impV: 0, impE: 0, impMax: 0, pc: 0, pcMax: 0, pk: 0, a: NaN, Ffr: NaN, Fimp: 0, aMax: 0, fPro: [] as [number, number][] };
  return { key: e.key, tag: e.tag, el: e, nodes, kind: 'actuator', state: st, rot,
    // peaks seen on the screen: cushion pressure and the highest chamber pressure
    sync: ss => { if (st.pc > st.pcMax) st.pcMax = st.pc; let pk = st.pc; nodes.forEach(nn => { pk = Math.max(pk, pAt(ss, nn)); }); if (pk > st.pk) st.pk = pk;
      // 0.8 force profile (force versus position, one point per 1 % of the stroke) and the largest acceleration seen
      if (Number.isFinite(st.a) && Math.abs(st.a) > st.aMax) st.aMax = Math.abs(st.a);
      const bin = Math.round(Math.max(0, Math.min(1, st.x / Lmax)) * 100); const fp = st.fPro; const last = fp[fp.length - 1]; if (!last || last[0] !== bin) { fp.push([bin, st.F]); if (fp.length > 400) fp.shift(); } else last[1] = st.F; },
    read: () => {
      const x = Math.max(0, Math.min(Lmax, st.x)); const imp = st.impMax > 0 ? ` · last impact ${rot ? (st.impV * 30 / Math.PI).toFixed(0) + ' rpm' : (st.impV * 1000).toFixed(0) + ' mm/s'}, ${st.impE < 10 ? st.impE.toFixed(2) : st.impE.toFixed(0)} J (max ${st.impMax < 10 ? st.impMax.toFixed(2) : st.impMax.toFixed(0)} J)` : '';
      return rot ? { text: `${Math.round(x * 180 / Math.PI)}° · ${(st.v * 30 / Math.PI).toFixed(1)} rpm`, val: x / Lmax, detail: `torque ${st.F.toFixed(1)} N·m${imp}` }
        : { text: `${(x * 1000).toFixed(1)} mm · ${(st.v * 1000).toFixed(0)} mm/s`, val: x / Lmax, detail: `force ${(st.F / 1000).toFixed(2)} kN${st.Fl ? ` · load ${(st.Fl / 1000).toFixed(2)} kN` : ''}${imp}${st.pcMax > 0 ? ` · cushion peak ${(st.pcMax / BAR).toFixed(0)} bar` : ''}${Number.isFinite(st.a) ? ` · a ${st.a.toFixed(2)} m/s² (max ${st.aMax.toFixed(2)}) · friction ${st.Ffr.toFixed(0)} N` : ''}${st.Fimp > 0 ? ` · end-stop peak force ${(st.Fimp / 1000).toFixed(1)} kN` : ''}` }; }
  };
}
function motor(s: Sim, e: FlatEl): SimEl {
  const lp = { disp: V(e, 'disp', 100) / 100 }; if (/var/.test(simId(e.g))) s.live.set(e.key, { disp: { label: 'Displacement', unit: '%', min: 5, max: 100, step: 1, scale: 100, get: () => lp.disp, set: (x: number) => { lp.disp = x; } } });
  const em = V(e, 'em', 92) / 100; const vg0 = V(e, 'vg', 25e-6);
  const a = node(e, 'A'), bb = node(e, 'B'), l = node(e, 'L'); const isBrk = /motor_brake/.test(simId(e.g)), xb = isBrk ? node(e, 'X') : -1, tb = isBrk ? V(e, 'tb', 400) : 0; const st: any = { w: 0, ang: 0, brake: 0, T: NaN, P: NaN, ehm: NaN, ev: NaN };
  return { key: e.key, tag: e.tag, el: e, nodes: xb >= 0 ? [a, bb, l, xb] : [a, bb, l], kind: 'motor', state: st,
    read: (ss: any) => ({ text: `${(st.w * 60 / (2 * Math.PI)).toFixed(0)} rpm · ${(Number.isFinite(st.T) ? st.T : vg0 * lp.disp / (2 * Math.PI) * em * ((ss?.p?.[a] ?? 0) - (ss?.p?.[bb] ?? 0))).toFixed(0)} N·m${Number.isFinite(st.P) ? ` · ${(st.P / 1000).toFixed(2)} kW · ηhm ${(st.ehm * 100).toFixed(1)} %` : ''}${tb > 0 ? (st.brake >= 0.99 ? ' · brake on' : st.brake <= 0.01 ? ' · brake released' : ' · brake slipping') : ''}`, val: st.w }) };
}
function pneuMotor(e: FlatEl): SimEl { const ks = Object.keys(e.ports); const a = node(e, ks[0]), b = ks[1] ? node(e, ks[1]) : -1; const qr = V(e, 'q', 200 / 60000), nr = V(e, 'nr', 6000); const st = { q: 0 };
  return { key: e.key, tag: e.tag, el: e, nodes: [a, b], kind: 'motor', state: st, read: () => ({ text: `${Math.round(nr * Math.max(0, st.q / RHO0) / qr)} rpm · ${fmtQ(st.q, false)}` }) }; }
function accumulator(e: FlatEl): SimEl { const nn = node(e, Object.keys(e.ports)[0]); const V0 = V(e, 'vol', 0.004); const st = { oil: 0 };
  return { key: e.key, tag: e.tag, el: e, nodes: [nn], kind: 'accumulator', state: st, read: ss => ({ text: `${(st.oil * 1000).toFixed(2)} L oil · ${fmtP(pAt(ss, nn))}`, val: st.oil / V0 }) }; }
// gauges, switches and sensors: hydra-core keeps the (damped) display value and the switch state with its hysteresis
function sensor(s: Sim, e: FlatEl, H: boolean): SimEl | null { const v = e.values, id = simId(e.g); const ks = Object.keys(e.ports);
  if (/flowmeter|flowind|contam/.test(id) && ks.length === 2) return passthrough(s, e, H);
  const a = ks.length ? node(e, ks[0]) : -1, b = ks[1] ? node(e, ks[1]) : -1; const rg = V(e, 'range', 0); const st = { disp: 0, on: false };
  return { key: e.key, tag: e.tag, el: e, nodes: [], kind: e.g.cls, state: st, read: ss => {
    const pa = pAt(ss, a), pb = pAt(ss, b);
    if (/thermo/.test(id)) return { text: `${ss.thermal.T.toFixed(1)} °C`, val: ss.thermal.T };
    if (/tacho/.test(id)) return { text: '' };
    if (/dpgauge/.test(id)) return { text: `Δp ${fmtP(pa - pb)}`, val: pa - pb };
    if (e.g.cls === 'gauge') return a >= 0 ? { text: fmtP(st.disp) + (rg && st.disp > rg ? ' · OVER RANGE' : ''), val: st.disp, on: !!rg && st.disp > rg } : { text: '' };
    if (id === 'h_ptransducer') return { text: `${fmtP(pa)} → ${(4 + 16 * clamp01(pa / Math.max(rg || 250 * BAR, 1))).toFixed(1)} mA` };
    if (typeof v.set === 'number') return { text: st.on ? 'switched' : 'off', on: st.on, val: pa };
    return { text: fmtP(pa), val: pa }; } }; }
function logic(e: FlatEl): SimEl | null { const id = simId(e.g);
  if (id === 'h_shuttle') { const i1 = node(e, '1'), i2 = node(e, '1·2'), o = node(e, '2'); const st = { src: 0 };
    return { key: e.key, tag: e.tag, el: e, nodes: [i1, i2, o], kind: 'logic', sync: ss => { st.src = pAt(ss, i1) >= pAt(ss, i2) ? 0 : 1; }, read: ss => ({ text: `${fmtP(pAt(ss, o))} · from ${st.src ? 'right' : 'left'} inlet` }) }; }
  if (id === 'p_shuttle' || id === 'p_and') { const o = node(e, '2'); return { key: e.key, tag: e.tag, el: e, nodes: [node(e, '1'), node(e, '1·2'), o], kind: 'logic', read: ss => ({ text: fmtP(pAt(ss, o)) }) }; }
  if (id === 'p_quickexh') return { key: e.key, tag: e.tag, el: e, nodes: [node(e, '1'), node(e, '2'), node(e, '3')], kind: 'logic' };
  if (id === 'p_timer') { const st = { since: -1, on: false }; const delay = V(e, 'delay', 2);
    return { key: e.key, tag: e.tag, el: e, nodes: [node(e, '1'), node(e, '2')], kind: 'logic', state: st, read: ss => ({ text: st.on ? 'timed out — open' : st.since >= 0 ? `${Math.max(0, delay - (ss.t - st.since)).toFixed(1)} s` : 'idle', on: st.on }) }; }
  return null; }
function vacuum(e: FlatEl): SimEl | null { const id = simId(e.g);
  if (id === 'p_ejector') { const vv = node(e, 'V'); return { key: e.key, tag: e.tag, el: e, nodes: [node(e, '1'), vv], kind: 'vacuum', read: ss => ({ text: vv >= 0 ? fmtP(ss.p[vv]) : '' }) }; }
  if (id === 'p_suction_cup') { const vv = node(e, 'V'); const d = V(e, 'd', 0.04), m = V(e, 'load', 1), sf = V(e, 'sf', 2); const A = Math.PI * d * d / 4;
    return { key: e.key, tag: e.tag, el: e, nodes: [], kind: 'vacuum',
      read: ss => { const pv = pAt(ss, vv); const F = Math.max(0, -pv) * A; const ok = F >= m * G * sf; return { text: ok ? `holding ${(F).toFixed(0)} N (needs ${(m * G * sf).toFixed(0)} N)` : pv < -0.05 * BAR ? `too weak: ${F.toFixed(0)} N` : 'released', on: ok }; } }; }
  return null; }
