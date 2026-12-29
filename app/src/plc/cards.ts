// 0.8: PLC cards — link, compute, run.
//  Link:    every channel names the tag it reads or drives (its Link field), or is wired on the electric sheet.
//  Compute: each card turns that into what a real card gives the program: analog counts (S7 representation, 0 … 27648
//           nominal) with resolution, filter, update time, over-range and wire-break flags; temperatures in 0.1 °C;
//           encoder counts with ×1 / ×2 / ×4 evaluation, preset, compare and frequency; pulse trains with ramps.
//  Run:     a CardBus lives with the PLC program's link to the machine (plc/link.ts). Before every scan it reads the
//           machine into the card's input signals; after the scan it turns the card's output signals into valve
//           commands, pump displacement, VFD / servo set points and the electric outputs.
// The signals (ids, tags, addresses) are listed by cardSignals() so they are in the I/O table, the Blocks dropdowns and
// Structured Text (by tag: 1K3.AI0 → _1K3_AI0, or AT %IW64).
import * as E from '../designer/elec';
import { geomOf, isConn, isAsm, type Geom } from '../designer/geom';
import { defaults } from '../designer/fields';
import { elecHandle, type ElecHandle } from '../elec/handle';
import { CARD_IDS, CHANNELS, rangeOf, bitsOf, SENSOR_RANGE, NOM, OVER, OVERFLOW, UNDERFLOW, chAddr, type CardKind } from './cardspec';
import type { Sig } from './signals';

const idOf = (g: Geom) => g.item?.simAs || g.item?.id || '';
export type CardRef = { kind: CardKind; comp: any; sheet: any; g: Geom; tag: string; v: Record<string, any> };
const n0 = (x: any, d = 0) => { const v = typeof x === 'number' ? x : parseFloat(String(x ?? '').replace(',', '.')); return isFinite(v) ? v : d; };

/** every PLC card on the electric sheets, with its values (the defaults of fields added after it was placed filled in) */
export function cards(p: any): CardRef[] {
  if (!p) return []; const out: CardRef[] = [];
  E.elecSheets(p).forEach(sh => sh.components.forEach((c: any) => {
    if (isConn(c.ref) || isAsm(c.ref)) return; let g: Geom; try { g = geomOf(c.ref); } catch { return; } const k = CARD_IDS[idOf(g)]; if (!k) return;
    let d: any = {}; try { d = defaults(g); } catch { /* no fields */ }
    out.push({ kind: k, comp: c, sheet: sh, g, tag: String(c.tag || '').trim() || c.id, v: { ...d, ...(c.values || {}) } }); }));
  return out;
}
export const isCard = (g: Geom) => !!CARD_IDS[idOf(g)];

// ---------- signals ----------
const on = (v: any, key: string) => String(v?.[key] ?? '') !== 'Off';
/** the program's view of every card: one signal per value the card gives or takes */
export function cardSignals(p: any): Sig[] {
  const out: Sig[] = [];
  cards(p).forEach(c => {
    const T = c.tag; const id = c.comp.id; const go = { sheet: c.sheet.id, comp: id }; const start = String(c.v.addr || '');
    const S = (sid: string, tag: string, addr: string, dir: Sig['dir'], desc: string, unit?: string) => out.push({ id: sid, tag, addr, dir, desc, unit, src: 'card', go });
    const lk = (i: number) => String(c.v['l' + i] || '').trim();
    switch (c.kind) {
      case 'cpu': S(`cpu:${id}:run`, `${T}.RUN`, '', 'in', `${T} CPU in RUN`); S(`cpu:${id}:scan`, `${T}.SCAN`, '', 'ain', `${T} scan time`, 'ms'); break;
      case 'di': for (let i = 0; i < 8; i++) S(`di:${id}:${i}`, `${T}.I${i}`, chAddr(start, i), 'in', `${T} input ${i}${lk(i) ? ' ← ' + lk(i) : ''}`); break;
      case 'dot': case 'dor': for (let i = 0; i < 8; i++) S(`do:${id}:${i}`, `${T}.Q${i}`, chAddr(start, i), 'out', `${T} ${c.kind === 'dor' ? 'relay' : 'transistor'} output ${i}${lk(i) ? ' → ' + lk(i) : ''}`);
        if (c.kind === 'dot') S(`dof:${id}`, `${T}.FAULT`, '', 'in', `${T} output short circuit / overload`); break;
      case 'ai': for (let i = 0; i < 4; i++) { if (!on(c.v, 'r' + i)) continue; const a = chAddr(start, i); const u = String(c.v['u' + i] || '');
        S(`ai:${id}:${i}`, `${T}.AI${i}`, a, 'ain', `${T} AI${i} counts (${c.v['r' + i]})${lk(i) ? ' ← ' + lk(i) : ''}`, 'counts');
        S(`aie:${id}:${i}`, `${T}.AI${i}.EU`, '', 'ain', `${T} AI${i} in ${u || 'engineering units'}`, u);
        S(`aiw:${id}:${i}`, `${T}.AI${i}.WB`, '', 'in', `${T} AI${i} wire break`); S(`aio:${id}:${i}`, `${T}.AI${i}.OR`, '', 'in', `${T} AI${i} over / under range`); } break;
      case 'ao': for (let i = 0; i < 2; i++) { if (!on(c.v, 'r' + i)) continue; S(`ao:${id}:${i}`, `${T}.AQ${i}`, chAddr(start, i), 'aout', `${T} AQ${i} counts (${c.v['r' + i]})${lk(i) ? ' → ' + lk(i) : ''}`, 'counts'); } break;
      case 'temp': for (let i = 0; i < 2; i++) { if (!on(c.v, 's' + i)) continue;
        S(`ti:${id}:${i}`, `${T}.T${i}`, chAddr(start, i), 'ain', `${T} T${i} (${c.v['s' + i]}) in 0.1 °C${lk(i) ? ' ← ' + lk(i) : ''}`, '0.1 °C');
        S(`tie:${id}:${i}`, `${T}.T${i}.C`, '', 'ain', `${T} T${i} in °C`, '°C'); S(`tiw:${id}:${i}`, `${T}.T${i}.WB`, '', 'in', `${T} T${i} sensor wire break`); S(`tio:${id}:${i}`, `${T}.T${i}.OR`, '', 'in', `${T} T${i} outside the sensor range`); } break;
      case 'hsc': S(`hsc:${id}:cv`, `${T}.CV`, start, 'ain', `${T} count value${lk(0) ? ' ← ' + lk(0) : ''}`, 'counts'); S(`hsc:${id}:f`, `${T}.FREQ`, '', 'ain', `${T} pulse frequency`, 'Hz');
        S(`hsc:${id}:q`, `${T}.Q`, '', 'in', `${T} count ≥ compare value`); S(`hsc:${id}:up`, `${T}.UP`, '', 'in', `${T} counting up`); S(`hsc:${id}:ovf`, `${T}.OVF`, '', 'in', `${T} over-frequency (pulses lost)`);
        S(`hsc:${id}:rst`, `${T}.RESET`, '', 'out', `${T} reset the count to 0`); S(`hsc:${id}:ld`, `${T}.LOAD`, '', 'out', `${T} load the preset`); break;
      case 'pto': { const m = String(c.v.mode || ''); S(`pto:${id}:en`, `${T}.EN`, '', 'out', `${T} enable`);
        if (/^Pos/.test(m)) { S(`pto:${id}:tgt`, `${T}.TARGET`, start, 'aout', `${T} target position`, 'pulses'); S(`pto:${id}:go`, `${T}.START`, '', 'out', `${T} start the move (rising edge)`); S(`pto:${id}:done`, `${T}.DONE`, '', 'in', `${T} move done`); }
        if (/^Vel/.test(m)) { S(`pto:${id}:f`, `${T}.FREQ`, start, 'aout', `${T} pulse frequency set point (− = reverse)`, 'Hz'); S(`pto:${id}:done`, `${T}.ATSPEED`, '', 'in', `${T} at the set frequency`); }
        if (/^PWM/.test(m)) S(`pto:${id}:duty`, `${T}.DUTY`, start, 'aout', `${T} PWM duty cycle${lk(0) ? ' → ' + lk(0) : ''}`, '%');
        else { S(`pto:${id}:busy`, `${T}.BUSY`, '', 'in', `${T} pulses running`); S(`pto:${id}:pos`, `${T}.POS`, '', 'ain', `${T} position${lk(0) ? ' → ' + lk(0) : ''}`, 'pulses'); S(`pto:${id}:fa`, `${T}.FACT`, '', 'ain', `${T} actual pulse frequency`, 'Hz'); }
        break; }
      case 'safety': ['ok', 'c1', 'c2', 'flt'].forEach((k, i) => S(`saf:${id}:${k}`, `${T}.${k.toUpperCase()}`, chAddr(start, i), 'in', `${T} ${['safe outputs on', 'channel 1 closed', 'channel 2 closed', 'discrepancy lock-out'][i]}`)); break;
    }
  });
  return out;
}

/** the scan time (s) the CPU part gives a program: a CPU naming the program, else the only / first CPU naming none */
export function cpuScan(p: any, progName?: string): number | null {
  const cpus = cards(p).filter(c => c.kind === 'cpu'); if (!cpus.length) return null;
  const nm = String(progName || '').trim().toLowerCase();
  const c = cpus.find(x => nm && String(x.v.prog || '').trim().toLowerCase() === nm) || cpus.find(x => !String(x.v.prog || '').trim()); if (!c) return null;
  const s = n0(c.v.scan, 0.01); return s > 0 ? Math.max(0.001, Math.min(1, s)) : null;
}

// ---------- the machine side the cards read and drive ----------
/** helpers the PLC link gives the cards (the running fluid simulation and the parts the program may take over) */
export type CardCtx = { p: any; sim: any; pumpsNear: (motorComp: string) => any[]; used: Set<string> };
const PT = 1e5;

type AiSt = { y?: number; held?: number; tNext: number; counts: number; eng: number; wb: boolean; or: boolean; src: string; sig: number; good?: number };
type HscSt = { last?: number; acc: number; cv: number; f: number; gate0: number; gateN: number; up: boolean; ovf: boolean; rst: boolean; ld: boolean; src: string };
type PtoSt = { pos: number; f: number; tgt: number | null; go: boolean; busy: boolean; done: boolean; duty: number };
type DiSt = { cur: boolean; cand: boolean; tc: number };

/** the cards of one PLC run */
export class CardBus {
  list: CardRef[]; ctx: CardCtx; t = 0; private tLast = -1; notes: string[] = []; rt: any = null;
  private ai = new Map<string, AiSt>(); private hsc = new Map<string, HscSt>(); private pto = new Map<string, PtoSt>(); private di = new Map<string, DiSt>();
  private aoOut = new Map<string, { sig: number; frac: number; tNext: number; held: number }>(); private touchedValves = new Set<any>(); private liveOrig = new Map<string, number>();
  private cpuOff = false; private run = false;
  constructor(ctx: CardCtx) { this.ctx = ctx; this.list = cards(ctx.p); }
  private get EL(): ElecHandle | null { const L = elecHandle.link; return L && L.active ? L : null; }
  private els() { return (this.ctx.sim?.els || []) as any[]; }
  private byTag(tag: string) { return this.els().filter(e => e.tag === tag || String(e.tag || '').endsWith('/' + tag)); }
  /** a measured value by link text: [value, unit] or null when nothing with that tag is in this run */
  measure(link: string): [number, string] | null {
    const s = String(link || '').trim(); const sim = this.ctx.sim; if (!sim) return null;
    if (!s || /^(oil|tank|oil temperature)$/i.test(s)) return [sim.thermal?.T ?? 40, '°C'];
    const m = /^(.*?)(?:\s+(speed|pos|position|rpm|pressure|p|temp))?$/i.exec(s)!; const tag = m[1].trim(); const what = (m[2] || '').toLowerCase();
    const list = this.byTag(tag); if (!list.length) { const EL = this.EL; const d = EL?.driveByTag?.(tag); if (d) { const x = EL!.part(d)?.x; if (typeof x === 'number') return [x * 1000, 'mm']; } return null; }
    const act = list.find(e => e.kind === 'actuator'); const mot = list.find(e => e.kind === 'motor' && e.state);
    if (what === 'temp') return [sim.thermal?.T ?? 40, '°C'];
    if (act && what !== 'pressure' && what !== 'p') { const st = act.state; if (what === 'speed' || what === 'rpm') return act.rot ? [st.v * 30 / Math.PI, 'rpm'] : [st.v * 1000, 'mm/s']; return act.rot ? [st.x * 180 / Math.PI, '°'] : [st.x * 1000, 'mm']; }
    if (mot && what !== 'pressure' && what !== 'p') return [(mot.state.w || 0) * 60 / (2 * Math.PI), 'rpm'];
    const tp = list.find(e => /temp|thermo|cool|heat/.test(idOf(e.el?.g || {}) + ' ' + (e.el?.g?.cls || ''))); if (tp && what !== 'pressure') return [sim.thermal?.T ?? 40, '°C'];
    const gauge = list.find(e => e.read && e.kind !== 'actuator' && e.kind !== 'motor') || list[0];
    try { const r = gauge.read?.(sim); if (typeof r?.val === 'number' && /gauge|sensor|switch|transduc|ptrans|psensor/.test(String(gauge.el?.g?.cls || '') + ' ' + idOf(gauge.el?.g || {}))) return [r.val / PT, 'bar']; } catch { /* no readout */ }
    const nd = gauge.el?.ports ? Object.values(gauge.el.ports)[0] as number : gauge.nodes?.[0]; return [((nd != null && nd >= 0 ? sim.p?.[nd] : 0) ?? 0) / PT, 'bar'];
  }
  /** a digital value by link text: a fluid switch, or a cylinder end (1A1+ / 1A1−) */
  sense(link: string): boolean | null {
    const s = String(link || '').trim(); if (!s) return null; const end = /([+\-−])$/.exec(s); const tag = s.replace(/[+\-−]$/, '').trim(); const list = this.byTag(tag); if (!list.length) return null;
    const act = list.find(e => e.kind === 'actuator');
    if (act && end) { const st = act.state; const tol = act.rot ? 0.02 : 0.002; return end[1] === '+' ? st.x >= (st.L ?? Infinity) - tol : st.x <= tol; }
    const sw = list.find(e => e.read); try { return !!sw?.read?.(this.ctx.sim)?.on; } catch { return false; }
  }
  private elecPart(c: CardRef, sfx: string) { const EL = this.EL; const id = c.comp.id + sfx; return EL?.has?.(id) ? EL.pst?.(id) || {} : null; }

  // ---------- before each scan: the machine → the card's input signals ----------
  read(rt: any) {
    this.rt = rt; const sim = this.ctx.sim; const t = sim?.t ?? rt.t; const dt = this.tLast < 0 ? 0 : Math.max(0, t - this.tLast); this.tLast = t; this.t = t; this.run = rt.state === 'running';
    const set = (id: string, v: any) => { rt.sim[id] = v; };
    this.cpuOff = false;
    for (const c of this.list) {
      const id = c.comp.id; const v = c.v;
      switch (c.kind) {
        case 'cpu': { const p = this.EL?.cpuPowered?.(id); if (p === false) this.cpuOff = true; set(`cpu:${id}:run`, p !== false && rt.state === 'running'); set(`cpu:${id}:scan`, rt.dt * 1000); break; }
        case 'di': this.diSample(c, t); for (let i = 0; i < 8; i++) { const s = this.di.get(`${id}:${i}`); if (s) set(`di:${id}:${i}`, s.cur); } break;
        case 'dot': set(`dof:${id}`, !!this.EL?.cardFault?.(id)); break;
        case 'ai': for (let i = 0; i < 4; i++) { const r = rangeOf(String(v['r' + i])); if (!r) continue; const st = this.aiStep(c, i, r, dt, t); if (!st) continue;
          set(`ai:${id}:${i}`, st.counts); set(`aie:${id}:${i}`, st.eng); set(`aiw:${id}:${i}`, st.wb); set(`aio:${id}:${i}`, st.or); } break;
        case 'temp': for (let i = 0; i < 2; i++) { const sn = String(v['s' + i]); if (sn === 'Off') continue; const st = this.tempStep(c, i, sn, dt, t); if (!st) continue;
          set(`ti:${id}:${i}`, st.counts); set(`tie:${id}:${i}`, st.eng); set(`tiw:${id}:${i}`, st.wb); set(`tio:${id}:${i}`, st.or); } break;
        case 'hsc': { const st = this.hscStep(c, rt, t); if (!st) break; set(`hsc:${id}:cv`, st.cv); set(`hsc:${id}:f`, st.f); set(`hsc:${id}:q`, st.cv >= n0(v.cmp, 1000)); set(`hsc:${id}:up`, st.up); set(`hsc:${id}:ovf`, st.ovf); break; }
        case 'pto': { const st = this.ptoStep(c, rt, dt); set(`pto:${id}:busy`, st.busy); set(`pto:${id}:done`, st.done); set(`pto:${id}:pos`, Math.round(st.pos)); set(`pto:${id}:fa`, st.f); break; }
        case 'safety': { const s = this.EL?.safety?.(id); if (!s) break; set(`saf:${id}:ok`, s.ok); set(`saf:${id}:c1`, s.c1); set(`saf:${id}:c2`, s.c2); set(`saf:${id}:flt`, s.flt); break; }
      }
    }
  }
  /** 0.8: digital input cards follow their terminal (or link) at every solver step, so the input delay counts from the real edge */
  sample(t: number) { for (const c of this.list) if (c.kind === 'di') this.diSample(c, t); }
  private diSample(c: CardRef, t: number) {
    const v = c.v; const id = c.comp.id; const dl = Math.max(0, n0(v.delay, 0.003));
    for (let i = 0; i < 8; i++) { const lk = String(v['l' + i] || '').trim(); let raw: boolean | null = null;
      if (lk) raw = !!this.sense(lk); else { const ps = this.elecPart(c, ':I' + i); if (ps) raw = !!ps.on; }
      if (raw == null) continue; const k = `${id}:${i}`; let s = this.di.get(k); if (!s) this.di.set(k, s = { cur: raw, cand: raw, tc: t });
      if (raw !== s.cand) { s.cand = raw; s.tc = t; } if (s.cand !== s.cur && t - s.tc >= dl - 1e-9) s.cur = s.cand; }
  }
  /** the CPU has no supply (electric simulation): the PLC is in STOP, every output off */
  get stopped() { return this.cpuOff; }

  /** one analog input channel: signal → filter → sample → quantise → counts, flags */
  private aiStep(c: CardRef, i: number, r: [number, number, string, boolean], dt: number, t: number): AiSt | null {
    const v = c.v; const k = `${c.comp.id}:${i}`; const lk = String(v['l' + i] || '').trim(); const [slo, shi, , cur] = r; const lo = n0(v['lo' + i], 0), hi = n0(v['hi' + i], 100);
    let sig: number | null = null; let src = '';
    if (lk) { const m = this.measure(lk); src = lk; sig = m == null ? (cur ? 0 : 0) : slo + (hi !== lo ? (m[0] - lo) / (hi - lo) : 0) * (shi - slo); if (m == null) src = lk + ' (not in this run)'; }
    else { const ps = this.elecPart(c, ':AI' + i); if (ps) { sig = cur ? Math.abs(ps.i || 0) * 1000 : (ps.u || 0); src = 'terminal'; } }
    if (sig == null) return null;
    let s = this.ai.get(k); if (!s) this.ai.set(k, s = { tNext: t, counts: 0, eng: lo, wb: false, or: false, src, sig });
    s.src = src; s.sig = sig;
    const tf = Math.max(0, n0(v.filt, 0.02)); s.y = s.y == null || tf <= 0 ? sig : s.y + (sig - s.y) * (1 - Math.exp(-dt / tf));
    const upd = Math.max(1e-4, n0(v.upd, 0.005)); if (s.held == null || t >= s.tNext - 1e-12) { s.held = s.y; s.tNext = t + upd; } // sample and hold at the update time
    return this.toCounts(s, s.held!, slo, shi, cur, lo, hi, String(v.res || ''), String(v.flt || ''), String(v.wb || 'On') === 'On' && slo === 4);
  }
  private toCounts(s: AiSt, x: number, slo: number, shi: number, cur: boolean, lo: number, hi: number, res: string, flt: string, wbOn: boolean): AiSt {
    const bip = slo < 0; const step = 2 ** (15 - bitsOf(res)); const frac = bip ? x / shi : (x - slo) / (shi - slo);
    let raw = Math.round(frac * NOM / step) * step; const under = bip ? -OVER : -4864; // S7: undershoot to −4864 (unipolar), −32512 (bipolar)
    s.wb = wbOn && cur && x < 1.185; s.or = !s.wb && (raw > OVER || raw < under);
    if (s.wb || s.or) { const high = !s.wb && raw > OVER; raw = /^Hold/.test(flt) ? (s.good ?? 0) : /^Clamp/.test(flt) ? (high ? OVER : under) : (s.wb || high ? OVERFLOW : UNDERFLOW); }
    else s.good = raw;
    s.counts = raw; const f = bip ? (Math.max(-OVER, Math.min(OVER, raw)) + NOM) / (2 * NOM) : Math.max(under, Math.min(OVER, raw)) / NOM;
    s.eng = lo + f * (hi - lo); return s;
  }
  private tempStep(c: CardRef, i: number, sn: string, dt: number, t: number): AiSt | null {
    const v = c.v; const k = `${c.comp.id}:t${i}`; const lk = String(v['l' + i] || '').trim(); const m = this.measure(lk || 'oil');
    let s = this.ai.get(k); if (!s) this.ai.set(k, s = { tNext: t, counts: 0, eng: 0, wb: false, or: false, src: lk || 'oil', sig: 0 });
    s.src = lk || 'oil temperature';
    const flt = String(v.flt || '');
    // no sensor value (the tag is not in this run, or it is not a temperature): an open sensor circuit, reported as a wire break
    if (m == null || m[1] !== '°C') { s.wb = true; s.or = false; s.counts = /^Hold/.test(flt) ? (s.good ?? 0) : OVERFLOW; s.eng = s.counts / 10; if (m == null) s.src += ' (not in this run)'; return s; }
    const tf = Math.max(0, n0(v.filt, 0.1)); s.y = s.y == null || tf <= 0 ? m[0] : s.y + (m[0] - s.y) * (1 - Math.exp(-dt / tf));
    const upd = Math.max(1e-3, n0(v.upd, 0.1)); if (s.held == null || t >= s.tNext - 1e-12) { s.held = s.y; s.tNext = t + upd; }
    const [rl, rh] = SENSOR_RANGE[sn] || [-200, 850]; const T = s.held!; s.sig = T; s.wb = false; s.or = T < rl || T > rh;
    let cts = Math.round(T * 10); if (s.or) cts = /^Hold/.test(flt) ? (s.good ?? 0) : /^Clamp/.test(flt) ? Math.round((T < rl ? rl : rh) * 10) : (T > rh ? OVERFLOW : UNDERFLOW); else s.good = cts;
    s.counts = cts; s.eng = s.or && !/^Clamp/.test(flt) && !/^Hold/.test(flt) ? T : cts / 10; return s;
  }
  private hscStep(c: CardRef, rt: any, t: number): HscSt | null {
    const v = c.v; const id = c.comp.id; const lk = String(v.l0 || '').trim(); if (!lk) return null;
    const list = this.byTag(lk); const act = list.find(e => e.kind === 'actuator'); const mot = list.find(e => e.kind === 'motor' && e.state);
    const mode = String(v.mode || ''); const mult = /×4/.test(mode) ? 4 : /×2/.test(mode) ? 2 : 1;
    let pos: number | null = null; let lines = 0; // pos in mm or revolutions, lines per unit
    if (act) { if (act.rot) { pos = act.state.x / (2 * Math.PI); lines = n0(v.ppr, 1024); } else { pos = act.state.x * 1000; lines = n0(v.ppmm, 100); } }
    else if (mot) { const s = mot.state; if (typeof s.ang !== 'number') s.ang = 0; pos = s.ang / (2 * Math.PI); lines = n0(v.ppr, 1024); }
    else { const EL = this.EL; const d = EL?.driveByTag?.(lk); const x = d ? EL!.part(d)?.x : undefined; if (typeof x === 'number') { pos = x * 1000; lines = n0(v.ppmm, 100); } }
    let s = this.hsc.get(id); if (!s) this.hsc.set(id, s = { acc: 0, cv: 0, f: 0, gate0: t, gateN: 0, up: true, ovf: false, rst: false, ld: false, src: lk });
    s.src = pos == null ? lk + ' (not in this run)' : lk;
    const rst = !!rt.out?.[`hsc:${id}:rst`], ld = !!rt.out?.[`hsc:${id}:ld`];
    if (rst && !s.rst) { s.acc = 0; s.ovf = false; } if (ld && !s.ld) { s.acc = n0(v.preset, 0); s.ovf = false; } s.rst = rst; s.ld = ld;
    if (pos != null) {
      if (s.last == null) s.last = pos;
      const dt = Math.max(0, t - ((s as any).tl ?? t)); (s as any).tl = t;
      let dl = (pos - s.last) * lines; s.last = pos; // encoder lines passed (signed)
      const fmax = n0(v.fmax, 100) * 1000; const lim = fmax * dt; // A-channel pulses the input can still follow
      if (dt > 0 && Math.abs(dl) > lim + 1e-9) { dl = Math.sign(dl) * lim; s.ovf = true; }
      if (String(v.dir || '') === 'Inverted') dl = -dl;
      if (/up only/.test(mode)) dl = Math.abs(dl);
      if (dl !== 0) s.up = dl > 0;
      s.acc += dl * mult; s.gateN += Math.abs(dl);
      const gate = Math.max(1e-3, n0(v.gate, 0.1)); if (t - s.gate0 >= gate - 1e-9) { s.f = s.gateN / (t - s.gate0); s.gate0 = t; s.gateN = 0; }
    }
    s.cv = Math.trunc(s.acc + (s.acc >= 0 ? 1e-9 : -1e-9)); return s;
  }
  private ptoStep(c: CardRef, rt: any, dt: number): PtoSt {
    const v = c.v; const id = c.comp.id; const mode = String(v.mode || ''); let s = this.pto.get(id); if (!s) this.pto.set(id, s = { pos: 0, f: 0, tgt: null, go: false, busy: false, done: false, duty: 0 });
    const used = this.ctx.used; const en = used.has(`pto:${id}:en`) ? !!rt.out?.[`pto:${id}:en`] : true; const fmax = Math.max(1, n0(v.fmax, 50000)), acc = Math.max(1, n0(v.acc, 1e5));
    const run = this.run && !this.cpuOff;
    if (/^PWM/.test(mode)) { s.duty = en && run ? Math.max(0, Math.min(100, n0(rt.aout?.[`pto:${id}:duty`], 0))) : 0; s.busy = s.duty > 0; return s; }
    const toward = (ft: number) => { const d = acc * dt; s!.f += Math.max(-d, Math.min(d, ft - s!.f)); };
    if (/^Vel/.test(mode)) { const ft = en && run ? Math.max(-fmax, Math.min(fmax, n0(rt.aout?.[`pto:${id}:f`], 0))) : 0; const f0 = s.f; toward(ft); s.pos += (f0 + s.f) / 2 * dt; s.busy = Math.abs(s.f) > 1e-6; s.done = Math.abs(s.f - ft) < 1e-6 && Math.abs(ft) > 0; return s; }
    // position: a rising START moves to TARGET with a trapezoid profile (accelerate, run at max frequency, brake)
    const go = !!rt.out?.[`pto:${id}:go`]; if (go && !s.go && en && run) { s.tgt = Math.round(n0(rt.aout?.[`pto:${id}:tgt`], 0)); s.done = false; } s.go = go;
    if (!en || !run) s.tgt = null;
    if (s.tgt == null) { const f0 = s.f; toward(0); s.pos += (f0 + s.f) / 2 * dt; s.busy = Math.abs(s.f) > 1e-6; return s; }
    const d = s.tgt - s.pos; const brake = s.f * s.f / (2 * acc); const dir = Math.sign(d) || 1;
    const ft = Math.abs(d) <= brake + Math.abs(s.f) * dt * 0.5 && Math.sign(s.f) === dir ? 0 : dir * fmax; const f0 = s.f; toward(ft); let dp = (f0 + s.f) / 2 * dt;
    if (Math.abs(dp) >= Math.abs(d) || (Math.abs(d) < 0.5 && Math.abs(s.f) <= acc * dt + 1e-9)) { dp = d; s.f = 0; s.tgt = null; s.done = true; }
    s.pos += dp; s.busy = s.tgt != null; return s;
  }

  // ---------- after each scan: the card's output signals → the machine ----------
  write(rt: any) {
    const off = this.cpuOff || rt.state === 'stopped'; const sim = this.ctx.sim; const EL = this.EL; const t = this.t;
    const valves = new Map<any, { bip: number; a: number; b: number; any: boolean }>();
    const vcmd = (valve: any) => { let x = valves.get(valve); if (!x) valves.set(valve, x = { bip: 0, a: 0, b: 0, any: false }); x.any = true; return x; };
    for (const c of this.list) {
      const id = c.comp.id; const v = c.v;
      if (c.kind === 'dot' || c.kind === 'dor') for (let i = 0; i < 8; i++) {
        const sid = `do:${id}:${i}`; const val = !off && !!rt.out?.[sid]; const lk = String(v['l' + i] || '').trim();
        if (EL?.has?.(`${id}:Q${i}`)) EL.cardOut?.(id, i, val, c.kind === 'dor' ? { ton: n0(v.ton, 0.01), toff: n0(v.toff, 0.005) } : undefined);
        if (lk && this.ctx.used.has(sid)) this.digitalTo(lk, val);
      }
      if (c.kind === 'ao') for (let i = 0; i < 2; i++) {
        const r = rangeOf(String(v['r' + i])); if (!r) continue; const sid = `ao:${id}:${i}`; const [slo, shi, , cur] = r; const bip = slo < 0;
        let o = this.aoOut.get(sid); if (!o) this.aoOut.set(sid, o = { sig: bip ? 0 : slo, frac: 0, tNext: t, held: 0 });
        const step = 2 ** (15 - bitsOf(String(v.res || ''))); let counts = Math.round(n0(rt.aout?.[sid], 0) / step) * step; counts = Math.max(bip ? -OVER : 0, Math.min(OVER, counts));
        if (off) { const sm = String(v.stop || ''); counts = /^Hold/.test(sm) ? o.held : /^Sub/.test(sm) ? Math.round(n0(v.sub, 0) / 100 * NOM) : 0; }
        if (t >= o.tNext - 1e-12) { o.held = counts; o.tNext = t + Math.max(1e-4, n0(v.upd, 0.001)); }
        const frac = o.held / NOM; o.frac = frac; o.sig = bip ? frac * shi : slo + frac * (shi - slo);
        if (EL?.has?.(`${id}:AQ${i}`)) EL.setPart?.(`${id}:AQ${i}`, 'v', cur ? o.sig * 0.25 : o.sig); // current outputs: the voltage across a 250 Ω input
        const lk = String(v['l' + i] || '').trim(); if (!lk || !this.ctx.used.has(sid)) continue; // only outputs the program uses take their part over
        const lo = n0(v['lo' + i], 0), hi = n0(v['hi' + i], 100); const eng = lo + (bip ? (frac + 1) / 2 : frac) * (hi - lo); const f01 = Math.max(0, Math.min(1, frac));
        this.analogTo(lk, bip, frac, f01, eng, vcmd);
      }
      if (c.kind === 'pto') { const s = this.pto.get(id); if (!s) continue; const mode = String(v.mode || ''); const lk = String(v.l0 || '').trim();
        if (/^PWM/.test(mode)) { if (lk) this.analogTo(lk, false, s.duty / 100, s.duty / 100, s.duty, vcmd, true); if (EL?.has?.(`${id}:PUL`)) { EL.setPart?.(`${id}:PUL`, 'v', 24 * s.duty / 100); EL.setPart?.(`${id}:PUL`, 'closed', s.duty > 0 ? 1 : 0); } }
        else { const ppmm = Math.max(1e-6, n0(v.ppmm, 200)); if (lk) { const d = EL?.driveByTag?.(lk); if (d) EL!.setValue?.(d, 'pos1', s.pos / ppmm / 1000); }
          if (EL?.has?.(`${id}:PUL`)) EL.setPart?.(`${id}:PUL`, 'closed', Math.abs(s.f) > 0 ? 1 : 0); if (EL?.has?.(`${id}:DIR`)) EL.setPart?.(`${id}:DIR`, 'closed', s.f < 0 ? 1 : 0); }
      }
    }
    valves.forEach((x, valve) => { const cmd = Math.max(-1, Math.min(1, x.bip + x.b - x.a)); this.setLive(valve.el.key, 'cmd', cmd); });
    void sim;
  }
  /** a digital output's link: a valve solenoid by its tag, or a pump drive motor by its tag */
  private digitalTo(tag: string, val: boolean) {
    const p = this.ctx.p; let done = false;
    E.valveSolenoids(p).filter(s => s.tag === tag).forEach(s => this.els().filter(e => e.kind === 'valve' && e.el?.comp?.id === s.valve.id).forEach(vl => { if (!vl.sol) return; vl.sol.on = true; vl.sol[s.side] = val; this.touchedValves.add(vl); done = true; }));
    if (done) return;
    const dr = (E.fluidByTag(p).get(tag) || []).find(x => x.g.cls === 'drive'); if (dr) this.ctx.pumpsNear(dr.comp.id).forEach(pm => { const L = this.ctx.sim.live.get(pm.el.key); const k = L?.n ? 'n' : L?.disp ? 'disp' : ''; if (!k) return; if (!this.liveOrig.has(pm.el.key + '|' + k)) this.liveOrig.set(pm.el.key + '|' + k, L[k].get()); this.setLive(pm.el.key, k, val ? this.liveOrig.get(pm.el.key + '|' + k)! : 0); });
  }
  /** an analog output's link: valve (±), one proportional solenoid, variable pump, VFD or servo drive */
  private analogTo(tag: string, bip: boolean, frac: number, f01: number, eng: number, vcmd: (valve: any) => { bip: number; a: number; b: number }, oneSide = false) {
    const p = this.ctx.p;
    const sols = E.valveSolenoids(p).filter(s => s.tag === tag);
    if (sols.length) { sols.forEach(s => this.els().filter(e => e.kind === 'valve' && e.el?.comp?.id === s.valve.id).forEach(vl => { const x = vcmd(vl); x[s.side] = Math.max(0, bip ? frac : f01); })); return; }
    const list = this.byTag(tag);
    const vl = list.filter(e => e.kind === 'valve' && this.ctx.sim.live.get(e.el.key)?.cmd); if (vl.length) { vl.forEach(x => { vcmd(x).bip = oneSide ? f01 : bip ? frac : 2 * f01 - 1; }); return; }
    const pm = list.filter(e => e.kind === 'pump' && this.ctx.sim.live.get(e.el.key)?.disp); if (pm.length) { pm.forEach(x => this.setLive(x.el.key, 'disp', Math.max(0.0, Math.min(1, bip ? Math.max(0, frac) : f01)))); return; }
    const EL = this.EL; const d = EL?.driveByTag?.(tag); if (d) { const k = EL!.driveKind?.(d); if (k === 'servo') EL!.setValue?.(d, 'pos1', eng / 1000); else EL!.setValue?.(d, 'set', bip ? frac : f01); }
  }
  private last = new Map<string, number>();
  private setLive(key: string, prm: string, v: number) { const k = key + '|' + prm; if (this.last.get(k) === v) return; if (!this.liveOrig.has(k)) { const L = this.ctx.sim?.live?.get(key)?.[prm]; if (L) this.liveOrig.set(k, L.get()); } this.last.set(k, v); this.ctx.sim?.live?.get(key)?.[prm]?.set(v); }
  /** the PLC run ends: solenoids it drove drop out; analog outputs go to their STOP value (held, zero or substitute) */
  detach() {
    this.touchedValves.forEach(v => { v.sol.on = false; v.sol.a = false; v.sol.b = false; });
    const keepAo = new Set<string>(); this.list.filter(c => c.kind === 'ao' && /^Hold/.test(String(c.v.stop || ''))).forEach(c => { for (let i = 0; i < 2; i++) { const lk = String(c.v['l' + i] || '').trim(); if (lk) this.byTag(lk).forEach(e => keepAo.add(e.el?.key)); } });
    this.liveOrig.forEach((v, k) => { const [key, prm] = k.split('|'); if (keepAo.has(key)) return; const sub = this.stopValue(key, prm); this.ctx.sim?.live?.get(key)?.[prm]?.set(sub ?? v); });
    if (BUS === this) BUS = null;
  }
  /** the value a linked analog part takes at STOP: zero / substitute → its command at that signal, else null (restore) */
  private stopValue(key: string, prm: string): number | null {
    for (const c of this.list) { if (c.kind !== 'ao') continue; for (let i = 0; i < 2; i++) { const lk = String(c.v['l' + i] || '').trim(); if (!lk || !this.byTag(lk).some(e => e.el?.key === key)) continue;
      // Zero: valve centred, pump at no displacement. Substitute: the substitute value (% of range) through the same mapping
      const sm = String(c.v.stop || ''); const sub = /^Sub/.test(sm); const fr = sub ? n0(c.v.sub, 0) / 100 : 0; const bip = (rangeOf(String(c.v['r' + i])) || [0])[0] < 0;
      if (prm === 'cmd') return !sub ? 0 : bip ? fr : 2 * fr - 1; return Math.max(0, fr); } }
    return null;
  }

  // ---------- readouts (Simulation tab, electric sheet) ----------
  readout(compId: string, rt?: any): { text: string; on: boolean; detail?: string } | null {
    const c = this.list.find(x => x.comp.id === compId); if (!c) return null; const id = c.comp.id; const v = c.v; const R = rt?.sim || {};
    const f1 = (x: number) => Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(1);
    switch (c.kind) {
      case 'cpu': return { text: this.cpuOff ? 'STOP · no 24 V' : rt?.state === 'running' ? 'RUN' : 'STOP', on: !this.cpuOff && rt?.state === 'running', detail: `scan ${(rt?.dt * 1000 || n0(v.scan, 0.01) * 1000).toFixed(0)} ms · scan no. ${rt?.scanNo ?? 0}` };
      case 'ai': case 'temp': { const parts: string[] = []; let any = false; this.ai.forEach((s, k) => { const [cid, ch] = k.split(':'); if (cid !== id) return; any = true; const tn = ch.startsWith('t');
        const u = tn ? '°C' : String(v['u' + ch] || ''); const sigU = tn ? '' : (rangeOf(String(v['r' + ch])) || [0, 0, ''])[2];
        parts.push(`${tn ? 'T' + ch.slice(1) : 'AI' + ch} ${tn ? '' : f1(s.held ?? s.sig) + ' ' + sigU + ' · '}${s.counts} · ${s.wb ? 'WIRE BREAK' : s.or ? 'OVER RANGE' : f1(s.eng) + ' ' + u}`); });
        return any ? { text: parts[0], on: true, detail: parts.slice(1).join(' | ') || undefined } : { text: 'no linked channel', on: false }; }
      case 'ao': { const parts: string[] = []; this.aoOut.forEach((o, k) => { const [, cid, ch] = k.split(':'); if (cid !== id) return; const r = rangeOf(String(v['r' + ch])); parts.push(`AQ${ch} ${f1(o.sig)} ${r?.[2] || ''} · ${o.held}`); });
        return parts.length ? { text: parts[0], on: true, detail: parts.slice(1).join(' | ') || undefined } : { text: '—', on: false }; }
      case 'hsc': { const s = this.hsc.get(id); if (!s) return { text: 'no encoder linked', on: false }; return { text: `${s.cv} counts`, on: s.f > 0, detail: `${s.f.toFixed(0)} Hz · ${s.up ? 'up' : 'down'}${s.ovf ? ' · OVER-FREQUENCY' : ''} · ${s.src}` }; }
      case 'pto': { const s = this.pto.get(id); if (!s) return { text: 'idle', on: false }; if (/^PWM/.test(String(v.mode || ''))) return { text: `PWM ${s.duty.toFixed(0)} %`, on: s.duty > 0 };
        return { text: `${Math.round(s.pos)} pulses`, on: s.busy, detail: `${s.f.toFixed(0)} Hz${s.busy ? ' · busy' : s.done ? ' · done' : ''} · ${(s.pos / Math.max(1e-6, n0(v.ppmm, 200))).toFixed(2)} mm` }; }
      case 'di': { const b = Array.from({ length: 8 }, (_, i) => R[`di:${id}:${i}`] ? '1' : '0').join(''); return { text: 'I ' + b, on: b.includes('1') }; }
      case 'dot': case 'dor': { const b = Array.from({ length: 8 }, (_, i) => rt?.out?.[`do:${id}:${i}`] ? '1' : '0').join(''); return { text: 'Q ' + b + (c.kind === 'dot' && this.EL?.cardFault?.(id) ? ' · FAULT' : ''), on: b.includes('1') }; }
      case 'safety': { const s = this.EL?.safety?.(id); return s ? { text: s.flt ? 'LOCKED OUT' : s.ok ? 'outputs ON' : 'outputs off', on: s.ok, detail: `ch1 ${s.c1 ? 'closed' : 'open'} · ch2 ${s.c2 ? 'closed' : 'open'}` } : null; }
    }
    return null;
  }
}
/** the card bus of the running PLC program (for the readouts) */
export let BUS: CardBus | null = null;
export const setBus = (b: CardBus | null) => { BUS = b; };
