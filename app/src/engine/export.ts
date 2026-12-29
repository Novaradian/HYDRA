// Circuit export for hydra-core: the flattened sheet as plain JSON (one entry per part, ports in their original order).
// The Rust engine reads exactly this shape (crates/hydra-physics/src/parts.rs, struct Circuit).
import { flatten, type Flat } from '../designer/asm';
import { valvePositions, valveRest, posLetters, simId } from '../designer/geom';

export type EngineSettings = { beta: number; rho: number; pilotAuto: boolean; nu40: number; temp: number; tol: number; hmax: number;
  /** 0.8 technical preferences (Settings › Solver & fluid); absent = the 0.8 behaviour */ fluid?: string; air?: number; gas?: string; gasn?: number; tair?: number; lmat?: string };

/** 0.8 fluid presets hydra-core knows (crates/hydra-physics/src/props/fluid.rs); the first entry keeps the 0.8 fluid model */
export const FLUIDS = ['Classic (0.8: constant bulk modulus)', 'ISO VG 22 mineral oil (HLP)', 'ISO VG 32 mineral oil (HLP)', 'ISO VG 46 mineral oil (HLP)', 'ISO VG 68 mineral oil (HLP)', 'ISO VG 100 mineral oil (HLP)',
  'HFC water-glycol (ISO VG 46)', 'HFD-U synthetic ester (ISO VG 46)', 'HFD-R phosphate ester (ISO VG 46)', 'Water (HFA base)'];
export const GAS_LAWS = ['Classic (0.8: n = 1.2, 20 °C)', 'Isothermal', 'Adiabatic', 'Polytropic'];
export const DRAWN_LINES = ['Rigid (0.8)', 'Steel tube', 'Stainless steel tube', 'Copper tube', 'Hose 1SN', 'Hose 2SN', 'Hose 4SP', 'Hose 4SH', 'Thermoplastic hose (R7)', 'Polyurethane tube'];
/** the technical preferences of Settings › Solver & fluid that differ from the 0.8 behaviour (only these are sent) */
export function techSettings(so: any): Partial<EngineSettings> {
  const o: Partial<EngineSettings> = {}; if (!so) return o;
  if (typeof so.fluid === 'string' && so.fluid && so.fluid !== FLUIDS[0]) o.fluid = so.fluid;
  if (+so.air > 0) o.air = Math.min(50, +so.air);
  if (typeof so.gas === 'string' && so.gas && so.gas !== GAS_LAWS[0]) { o.gas = so.gas; if (+so.gasn > 0) o.gasn = +so.gasn; o.tair = Number.isFinite(+so.tair) ? +so.tair : 20; }
  if (typeof so.lmat === 'string' && so.lmat && so.lmat !== DRAWN_LINES[0]) o.lmat = so.lmat;
  return o;
}

export function exportFlat(f: Flat, st: EngineSettings) {
  const els = f.els.map(e => {
    const g: any = e.g; const d = g.valve;
    const valve = d ? (() => { const n = valvePositions(d);
      return { n, rest: valveRest(d), letters: posLetters(n),
        boxes: Array.from({ length: n }, (_, i) => ({ paths: (d.boxes?.[i]?.paths || []).map((x: any) => ({ a: String(x.a), b: String(x.b), thr: x.thr || 1, chk: !!x.chk })) })),
        opsL: (d.ops?.left || []).map((o: any) => String(o.type)), opsR: (d.ops?.right || []).map((o: any) => String(o.type)), seat: !!d.seat, pswitch: d.pswitch || null }; })() : null;
    const values: Record<string, any> = {};
    Object.entries(e.values || {}).forEach(([k, v]) => { if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' || Array.isArray(v)) values[k] = v; });
    return { key: e.key, tag: e.tag, cls: (e as any).simCls || g.cls, id: simId(g), name: g.name || '', medium: e.medium, domain: g.domain || null, values, ports: e.ports,
      pdefs: (g.ports || []).map((p: any) => ({ key: p.key, name: p.name || p.key, role: p.role || '', x: +p.x || 0 })), valve };
  });
  return { n: f.n, medium: f.medium, vol: f.vol, deg: f.deg, els, settings: st };
}

export function exportSheet(p: any, sheetId: string, st: EngineSettings) { const f = flatten(p, sheetId); return { flat: f, json: exportFlat(f, st) }; }
