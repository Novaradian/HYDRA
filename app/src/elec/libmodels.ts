// 0.8: electric models for the library parts that have no stock HYDRA symbol to simulate as (no simAs). Each part is
// built from the solver's basic elements (switch, contact, coil, lamp, resistor, motor, fuse, breaker, overload, PLC
// input / output, VFD, servo, supply), wired by the part's own port names. Library parts with a simAs keep using the
// stock symbol's model; anything not listed here stays "drawn but not simulated" with a note.
//
// The models are the usual control-circuit simplifications, the same as the stock symbols use:
//  - three-phase parts drawn single-line: each phase is a 230 V rail to the reference (L1 / L2 / L3 labels)
//  - multi-pole breakers, MPCBs and overload relays have their poles ganged: one pole tripping opens all of them
//  - a VFD or servo drive powers no motor windings itself: a motor wired to its U / V / W follows the drive's speed
//  - sensors with an analogue output are resistive loads; a PT100 follows the oil temperature, a 4–20 mA pressure
//    transducer follows the fluid pressure of the part with the same tag, while the fluid simulation runs
import type { OpDev } from './esim';
import { rangeOf, type CardKind } from '../plc/cardspec';

export type LibHost = {
  pin: (name: string) => number; // the solver node of a port (by its name); a free node if the part has no such port
  dummy: () => number; // a new internal node
  add: (sfx: string, k: string, pins: number[], prm?: any, tag?: string) => string;
  op: (o: { parts: string[]; kind: OpDev['kind']; nc?: boolean }) => void;
  info: (text: string) => void;
  motor3: (names: string[], u: number, kw: number, i?: number) => string | null; // the stock 3-phase motor model
  live: (part: string, kind: 'pt100' | 'ptrans', range?: number) => void;
  read: (kind: 'A' | 'V' | 'mA' | 'Hz' | 'W') => void;
  drive: (part: string, outs: string[]) => void; // motors on these output ports follow this drive part
};

const num = (x: any, d: number) => { const v = typeof x === 'number' ? x : parseFloat(String(x ?? '').replace(',', '.')); return isFinite(v) && v > 0 ? v : d; };
/** the top of a range written as text ("4 – 6.3 A" → 6.3), or the number itself */
export const top = (x: any, d: number) => { if (typeof x === 'number' && isFinite(x) && x > 0) return x; const m = String(x ?? '').match(/\d+(?:[.,]\d+)?/g); return m?.length ? parseFloat(m[m.length - 1].replace(',', '.')) : d; };
const kW = (x: any, d: number) => { const v = num(x, d); return v > 200 ? v / 1000 : v; };
const phase = (u: number) => u > 300 ? u / Math.sqrt(3) : u;

/** ports joined to the reference node (0 V / N), known before any node is numbered */
export const LIB_REFS: Record<string, string[]> = { el_mains_3ph: ['N'], el_psu_4: ['−'], el_transformer_ctl: ['2U2'], el_ups: ['−'], el_0v: ['0V'] };
/** library parts that only join wires */
export const LIB_WIRING = new Set(['el_fe', 'el_0v']);
/** library parts whose links behave like a stock part (pump drive by tag, fluid switch by tag) */
export const LIB_ALIAS: Record<string, string> = { el_motor3_pe: 'e_motor3', el_motor3_yd: 'e_motor3', el_motor1: 'e_motor3', el_vfd: 'e_vfd', el_vfd_1ph: 'e_vfd', el_pswitch_nc: 'e_pswitch', el_level_nc: 'e_float' };
/** NC fluid switches (open when their fluid switch has switched) */
export const LIB_NC = new Set(['el_pswitch_nc', 'el_level_nc', 'el_light_curtain']);

/** stamp the model of library part `id`; false when there is none */
export function libModel(id: string, v: any, tag: string, uid: string, h: LibHost): boolean {
  const P = h.pin; const u24 = num(v.u, 24);
  const own = tag || uid + '#'; // the tag that ties a part's own contacts to its own coil
  const poles = (pairs: [string, string][], k: string, prm: any, t = '') => pairs.map(([a, b], i) => h.add(':' + (i + 1), k, [P(a), P(b)], prm, t));
  const P3: [string, string][] = [['1', '2'], ['3', '4'], ['5', '6']]; const P2: [string, string][] = [['1', '2'], ['3', '4']];
  switch (id) {
    // ---- contacts, relays, timers ----
    case 'el_nc_mirror': h.add('', 'contact', [P('21'), P('22')], { nc: true }, tag); return true;
    case 'el_contactor_3p': poles(P3, 'contact', { nc: false }, tag); if (!tag) h.info('main contacts with no tag never close: give them the tag of their contactor coil'); return true;
    case 'el_coil_latch': h.add('', 'coil', [P('A1'), P('A2')], { v: u24, w: num(v.p, 2), timer: 'latch' }, tag); return true;
    case 'el_coil_flasher': h.add('', 'coil', [P('A1'), P('A2')], { v: u24, w: 2, timer: 'flash', delay: 0.5 / num(v.f, 1) }, tag); return true;
    case 'el_coil_safety': {
      // input channel S11 → (E-stop / guard loop) → S12; the output 13-14 closes while the loop is closed
      h.add(':s11', 'res', [P('A1'), P('S11')], { r: 10 }); h.add('', 'coil', [P('S12'), P('A2')], { v: u24, w: 2 }, own); h.add(':13', 'contact', [P('13'), P('14')], { nc: false }, own);
      h.info(`${tag || 'safety relay'}: modelled with automatic start (the reset input S33-S34 is not checked)`); return true; }
    case 'el_timer_multi': {
      const fn = String(v.mode ?? v.fn ?? '').toLowerCase(); const timer = /^off/.test(fn) ? 'off' : /^flash/.test(fn) ? 'flash' : 'on';
      h.add('', 'coil', [P('A1'), P('A2')], { v: u24, w: 2, timer, delay: num(v.delay, 2) }, own);
      h.add(':16', 'contact', [P('15'), P('16')], { nc: true, timed: true }, own); h.add(':18', 'contact', [P('15'), P('18')], { nc: false, timed: true }, own); return true; }
    case 'el_relay_interface': h.add('', 'coil', [P('A1'), P('A2')], { v: u24, w: 0.5 }, own); h.add(':12', 'contact', [P('11'), P('12')], { nc: true }, own); h.add(':14', 'contact', [P('11'), P('14')], { nc: false }, own); return true;
    case 'el_overload_no': h.add('', 'contact', [P('97'), P('98')], { nc: false }, tag); return true; // follows the overload relay with its tag: closes when it trips
    // ---- operator devices and switches ----
    case 'el_selector_3': { const a = h.add(':1', 'sw', [P('13'), P('14')], { closed: false }); const b = h.add(':2', 'sw', [P('23'), P('24')], { closed: false }); h.op({ parts: [a, b], kind: 'select3' }); return true; }
    case 'el_pb_lit': { const s = h.add('', 'sw', [P('13'), P('14')], { closed: false }); h.add(':lamp', 'lamp', [P('X1'), P('X2')], { v: u24, w: 0.5 }); h.op({ parts: [s], kind: 'momentary' }); return true; }
    case 'el_twohand': { const a = h.add(':1', 'sw', [P('13'), P('14')], { closed: false }); const b = h.add(':2', 'sw', [P('23'), P('24')], { closed: false }); h.op({ parts: [a, b], kind: 'momentary' }); return true; }
    case 'el_main_switch': { const s = poles(P3, 'sw', { closed: true }); h.op({ parts: s, kind: 'maintained' }); return true; }
    case 'el_rcd': { const s = poles(P2, 'sw', { closed: true }); h.op({ parts: s, kind: 'maintained' }); h.info(`${tag || 'RCD'}: switches like an isolator (earth-leakage current is not simulated)`); return true; }
    case 'el_star_delta': { const s = poles([['L1', 'U1'], ['L2', 'V1'], ['L3', 'W1']], 'sw', { closed: true }); h.op({ parts: s, kind: 'maintained' }); h.info(`${tag || 'star-delta starter'}: passes the supply to the motor (the star-to-delta change is not shown)`); return true; }
    // ---- sensors ----
    case 'el_pswitch_nc': case 'el_level_nc': { const s = h.add('', 'sw', [P('11'), P('12')], { closed: true }); h.op({ parts: [s], kind: 'sensor', nc: true }); return true; }
    case 'el_flow_switch': { const s = h.add('', 'sw', [P('13'), P('14')], { closed: false }); h.op({ parts: [s], kind: 'sensor' }); return true; }
    case 'el_light_curtain': { const a = h.add(':1', 'sensor3', [P('L+'), P('OSSD1'), P('M')], { closed: true }); const b = h.add(':2', 'sensor3', [P('L+'), P('OSSD2'), P('M')], { closed: true }); h.op({ parts: [a, b], kind: 'sensor', nc: true }); return true; }
    case 'el_photo_tx': h.add('', 'lamp', [P('BN'), P('BU')], { v: u24, w: 1 }); return true;
    case 'el_encoder': h.add('', 'res', [P('+'), P('0V')], { r: u24 / 0.1 }); h.info(`${tag || 'encoder'}: a 100 mA supply load (its A / B / Z pulses are not simulated)`); return true;
    case 'el_pt100': { const r = h.add('', 'res', [P('1'), P('2')], { r: 100 * (1 + 0.00385 * 20) }); h.live(r, 'pt100'); h.read('V'); return true; }
    case 'el_thermocouple': h.add('', 'res', [P('+'), P('−')], { r: 10 }); h.info(`${tag || 'thermocouple'}: a 10 Ω resistance (its millivolt output is not simulated)`); return true;
    case 'el_ptransducer': { const r = h.add('', 'res', [P('+'), P('−')], { r: 24 / 0.004 - 250 }); h.live(r, 'ptrans', top(v.range, 10)); h.read('mA'); return true; }
    case 'el_loadcell': h.add('', 'res', [P('EX+'), P('EX−')], { r: 350 }); h.info(`${tag || 'load cell'}: a 350 Ω bridge on its excitation (the mV signal is not simulated)`); return true;
    case 'el_thermistor': h.add('', 'res', [P('T1'), P('T2')], { r: 250 }); return true;
    // ---- loads, motors, drives ----
    case 'el_stack_light': ['RD', 'YE', 'GN'].forEach(c => h.add(':' + c, 'lamp', [P(c), P('N')], { v: u24, w: 5 })); h.add(':BZ', 'lamp', [P('BZ'), P('N')], { v: u24, w: 2 }); return true;
    case 'el_motor3_pe': { const U = num(v.u, 400); h.motor3(['U', 'V', 'W'], U, kW(v.p, 4)); return true; }
    case 'el_motor3_yd': { const U = num(v.u, 400); h.motor3(['U1', 'V1', 'W1'], U, kW(v.p, 11)); return true; }
    case 'el_motor1': { const U = num(v.u, 230); const k = kW(v.p, 0.37); h.add('', 'motor', [P('L'), P('N')], { v: U, i: k * 1000 / (U * 0.8), trun: 0.5 }, tag); return true; }
    case 'el_fan': h.add('', 'motor', [P('1'), P('2')], { v: u24, i: 0.15, trun: 1 }, tag); return true;
    case 'el_brake': h.add('', 'coil', [P('B1'), P('B2')], { v: u24, w: 20 }, tag); return true;
    case 'el_servo_motor': h.add(':brake', 'coil', [P('B+'), P('B−')], { v: 24, w: 10 }, uid + '#B'); h.motor3(['U', 'V', 'W'], 230, 0.75); return true;
    case 'el_stepper': h.add(':A', 'res', [P('A+'), P('A−')], { r: 1 }); h.add(':B', 'res', [P('B+'), P('B−')], { r: 1 }); h.info(`${tag || 'stepper'}: its windings are 1 Ω loads (steps are not simulated)`); return true;
    case 'el_vfd': case 'el_vfd_1ph': {
      const three = id === 'el_vfd'; const U = num(v.u, three ? 400 : 230);
      const d = h.add('', 'vfd', [P(three ? 'L1' : 'L'), three ? 0 : P('N'), P('DI1'), h.dummy(), three ? P('COM') : 0, three ? P('RA') : h.dummy(), three ? P('RC') : h.dummy(), h.dummy(), h.dummy()],
        { v: phase(U), tup: num(v.tup, 2), tdown: num(v.tdown, 2), set: Math.min(1, num(v.speed, 100) / 100), kw: kW(v.p, three ? 2.2 : 0.75) }, tag);
      h.drive(d, ['U', 'V', 'W']); if (three) h.info(`${tag || 'VFD'}: run forward on DI1 (to COM); relay RA-RC closes when ready; AI1 speed input: use the speed field`); return true; }
    case 'el_servo_drive': {
      const d = h.add('', 'servo', [P('L1'), 0, P('EN'), h.dummy(), h.dummy(), 0, h.dummy(), h.dummy(), h.dummy(), h.dummy()], { v: 230, vmax: 0.5, amax: 2, tau: 0.01, efmax: 0.01, pos1: 0.2, pos2: 0, kw: kW(v.p, 0.75) }, tag);
      h.drive(d, ['U', 'V', 'W']); h.info(`${tag || 'servo drive'}: enabled by EN (24 V); STO and the fieldbus are not simulated`); return true; }
    case 'el_softstarter': {
      const k = uid + '#K'; h.add(':in', 'coil', [P('IN'), 0], { v: 24, w: 1 }, k);
      poles([['1L1', '2T1'], ['3L2', '4T2'], ['5L3', '6T3']], 'contact', { nc: false }, k);
      h.info(`${tag || 'soft starter'}: IN (24 V) switches the motor on; the ramp shows as the motor's run-up`); return true; }
    case 'el_stepper_drive': h.add('', 'res', [P('V+'), P('GND')], { r: num(v.u, 48) / 0.2 }); h.add(':pul', 'plc_in', [P('PUL')], { v: 24 }); return true;
    // ---- passive parts and meters ----
    case 'el_brake_resistor': h.add('', 'res', [P('1'), P('2')], { r: num(v.r, 100) }); return true;
    case 'el_line_reactor': poles([['1U1', '1U2'], ['1V1', '1V2'], ['1W1', '1W2']], 'res', { r: 0.01 }); return true;
    case 'el_emc_filter': poles([['L1', "L1'"], ['L2', "L2'"], ['L3', "L3'"]], 'res', { r: 0.01 }); return true;
    case 'el_m12': poles([['1', "1'"], ['2', "2'"], ['3', "3'"], ['4', "4'"]], 'res', { r: 0.01 }); return true;
    case 'el_inductor': h.add('', 'res', [P('1'), P('2')], { r: 0.1 }); return true;
    case 'el_surge': case 'el_varistor': h.add('', 'res', [P('1'), P('2')], { r: 1e12 }); return true;
    case 'el_pot': { const r = num(v.r, 10000); h.add(':a', 'res', [P('1'), P('2')], { r: r / 2 }); h.add(':b', 'res', [P('2'), P('3')], { r: r / 2 }); return true; }
    case 'el_voltmeter': h.add('', 'res', [P('1'), P('2')], { r: 1e6 }); h.read('V'); return true;
    case 'el_freqmeter': h.add('', 'res', [P('1'), P('2')], { r: 1e6 }); h.read('Hz'); return true;
    case 'el_ammeter': h.add('', 'res', [P('1'), P('2')], { r: 0.001 }); h.read('A'); return true;
    case 'el_energymeter': h.add('', 'res', [P('1'), P('2')], { r: 0.001 }); h.read('W'); return true;
    case 'el_ct': h.add('', 'res', [P('P1'), P('P2')], { r: 0.001 }); h.read('A'); return true;
    case 'el_hourmeter': h.add('', 'lamp', [P('1'), P('2')], { v: u24, w: 1 }); return true;
    // ---- protection ----
    case 'el_fuse_3p': poles(P3, 'fuse', { in: top(v.i, 16) }); return true;
    case 'el_fuse_switch': { const s = P3.map(([a, b], i) => { const m = h.dummy(); h.add(':f' + (i + 1), 'fuse', [m, P(b)], { in: top(v.i, 63) }); return h.add(':' + (i + 1), 'sw', [P(a), m], { closed: true }); }); h.op({ parts: s, kind: 'maintained' }); return true; }
    case 'el_mcb_2p': poles(P2, 'breaker', { in: top(v.i, 10), char: String(v.curve || 'C').slice(0, 1).toUpperCase(), gang: uid }); return true;
    case 'el_mcb_3p': poles(P3, 'breaker', { in: top(v.i, 16), char: String(v.curve || 'C').slice(0, 1).toUpperCase(), gang: uid }); return true;
    case 'el_mpcb_3p': poles(P3, 'breaker', { in: top(v.i, 6.3), char: 'D', mag: 13, gang: uid }); return true;
    case 'el_rcbo': poles(P2, 'breaker', { in: top(v.i, 16), char: 'C', gang: uid }); h.info(`${tag || 'RCBO'}: protects as a 2-pole breaker (earth-leakage current is not simulated)`); return true;
    case 'el_overload_3p': poles(P3, 'ovl', { in: top(v.i, 6), class: num(v.cls ?? v.class, 10), gang: uid }, tag); return true;
    // ---- supplies ----
    case 'el_mains_3ph': { const U = num(v.u, 400); ['L1', 'L2', 'L3'].forEach(l => h.add(':' + l, 'src', [P(l), 0], { v: phase(U) })); return true; }
    case 'el_psu_4': h.add('', 'src', [P('+'), 0], { v: u24 }); h.info(`${tag || 'power supply'}: the 24 V output is taken as always on (its input side is not checked)`); return true;
    case 'el_ups': h.add('', 'src', [P('+'), 0], { v: u24 }); return true;
    case 'el_transformer_ctl': h.add('', 'src', [P('2U1'), 0], { v: num(v.u2, 24) }); h.info(`${tag || 'control transformer'}: the secondary is taken as always on (its primary is not checked)`); return true;
    // ---- PLC ----
    case 'el_plc_di8': for (let i = 0; i < 8; i++) h.add(':I' + i, 'plc_in', [P('I' + i)], { v: 24 }); return true;
    case 'el_plc_do8': { const q: string[] = []; for (let i = 0; i < 8; i++) q.push(h.add(':Q' + i, 'plc_out', [P('Q' + i)], { v: 24 })); h.op({ parts: q, kind: 'maintained' }); return true; }
    case 'el_plc_ai': h.add('', 'res', [P('AI'), 0], { r: /mA/.test(String(v.range || '4–20 mA')) ? 250 : 1e5 }); h.read(/mA/.test(String(v.range || '4–20 mA')) ? 'mA' : 'V'); return true;
    case 'el_plc_ao': h.add('', 'plc_out', [P('AQ')], { v: 10 }); return true;
    case 'el_plc_cpu': h.add('', 'lamp', [P('L+'), P('M')], { v: u24, w: 5 }); return true;
  }
  return false;
}

/** 0.8: the electric side of a PLC card (plc/cards.ts computes its values). Channels are the solver's PLC input / output
 *  parts; analog inputs are their input resistance (250 Ω current, 100 kΩ voltage), analog outputs a source the card
 *  sets, relay outputs switches from 1L, the safety relay's channels and reset are sensed inputs fed from A1. */
export function cardModel(k: CardKind, v: any, tag: string, h: LibHost): void {
  const P = h.pin; const name = tag || 'PLC card';
  switch (k) {
    case 'cpu': h.add('', 'lamp', [P('L+'), P('M')], { v: 24, w: 5 }); return;
    case 'di': for (let i = 0; i < 8; i++) h.add(':I' + i, 'plc_in', [P('I' + i)], { v: 24 }); return;
    case 'dot': for (let i = 0; i < 8; i++) h.add(':Q' + i, 'plc_out', [P('Q' + i)], { v: 24 }); h.add(':LP', 'lamp', [P('L+'), P('M')], { v: 24, w: 1 }); return;
    case 'dor': for (let i = 0; i < 8; i++) h.add(':Q' + i, 'sw', [P('1L'), P('Q' + i)], { closed: false }); return;
    case 'ai': for (let i = 0; i < 4; i++) { const r = rangeOf(String(v?.['r' + i])); h.add(':AI' + i, 'res', [P('AI' + i), 0], { r: !r ? 1e6 : r[3] ? 250 : 1e5 }); } return;
    case 'ao': for (let i = 0; i < 2; i++) h.add(':AQ' + i, 'plc_out', [P('AQ' + i)], { v: 0, closed: true }); h.info(`${name}: a current output is shown as the voltage it gives across a 250 Ω input`); return;
    case 'temp': for (let i = 0; i < 2; i++) h.add(':T' + i, 'res', [P('T' + i + '+'), P('T' + i + '−')], { r: 1e6 }); h.info(`${name}: reads the temperature its Link fields name (the sensor on its terminals is drawn, not measured)`); return;
    case 'hsc': h.add(':A', 'plc_in', [P('A')], { v: 24 }); h.add(':B', 'plc_in', [P('B')], { v: 24 }); h.add(':Z', 'plc_in', [P('Z')], { v: 24 }); return;
    case 'pto': h.add(':PUL', 'plc_out', [P('PUL')], { v: 24 }); h.add(':DIR', 'plc_out', [P('DIR')], { v: 24 }); return;
    case 'safety':
      h.add(':A1', 'plc_in', [P('A1')], { v: 24 }); ['S11', 'S21', 'S33'].forEach(x => h.add(':' + x.toLowerCase(), 'res', [P('A1'), P(x)], { r: 10 }));
      ['S12', 'S22', 'S34'].forEach(x => h.add(':' + x, 'plc_in', [P(x)], { v: 24 })); h.add(':13', 'sw', [P('13'), P('14')], { closed: false }); h.add(':23', 'sw', [P('23'), P('24')], { closed: false }); return;
  }
}
