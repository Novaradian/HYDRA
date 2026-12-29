// Spec-field check (network "specs", 44-320-160-1): is a number typed into a part's field plausible for that kind of
// part? Trained from every number field of the 598 parts (tools/neural/train_specs.py). It only shows a hint under the
// field; the value is kept as typed. Features must match feat() in train_specs.py exactly.
import { NETS } from './weights';
import { Mlp } from './mlp';
export const SPEC_F = 44;
const QN = ['pressure', 'flow', 'force', 'length', 'volume', 'area', 'speed', 'displacement', 'rotation', 'power', 'torque', 'viscosity', 'density', 'time', 'voltage', 'current', 'mass', 'none'];
const GROUPS = ['pump pumpmotor source vacuum compressor vacpump', 'motor rotary drive', 'cylinder intensifier', 'valve logic shutoff cartridge', 'pressure regulator', 'flow nozzle', 'check',
  'accumulator receiver charging', 'filter cooler heater dryer lubricator frl compensator thermal', 'tank silencer exhaust', 'connection', 'gauge sensor switch', 'fuse coil breaker overload'];
const GI: Record<string, number> = {}; GROUPS.forEach((cs, i) => cs.split(' ').forEach(c => { GI[c] = i; }));
const clip = (v: number, a: number) => Math.max(-a, Math.min(a, v));
export type SpecField = { qty: string; cls: string; domain: string; def: number; min?: number | null; max?: number | null };
export function specFeatures(r: SpecField, v: number) {
  const x = new Float64Array(SPEC_F); const q = QN.includes(r.qty) ? r.qty : 'none'; x[QN.indexOf(q)] = 1;
  x[18 + (GI[r.cls] ?? 13)] = 1; x[32 + ((({ hydraulic: 0, pneumatic: 1, electrical: 2 } as any)[r.domain]) ?? 0)] = 1;
  const av = Math.max(Math.abs(v), 1e-30), d = r.def; const lr = clip(Math.log10(av / d), 8);
  x[35] = lr; x[36] = Math.abs(lr); x[37] = clip(Math.log10(av), 12) / 4; x[38] = Math.log10(d) / 4;
  if (r.min != null && r.min > 0) { x[39] = clip(Math.log10(av / r.min), 8); x[41] = 1; }
  if (r.max != null && r.max > 0) { x[40] = clip(Math.log10(r.max / av), 8); x[42] = 1; }
  x[43] = v > 0 ? 1 : v === 0 ? 0 : -1; return x;
}
let net: Mlp | null | undefined;
export const specNet = () => { if (net === undefined) { try { net = NETS.specs ? new Mlp(NETS.specs) : null; } catch { net = null; } } return net; };
export const domainOf = (ref: string, g: any) => g?.domain || (/^p_|v_p/.test(String(ref).replace(/^std:/, '')) ? 'pneumatic' : /^e_/.test(String(ref).replace(/^std:/, '')) ? 'electrical' : 'hydraulic');
/** plausibility 0..1 (null when the field is not checked: angle, temperature, percent, no default) */
export function specScore(r: SpecField, v: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || !(r.def > 0) || ['angle', 'temperature', 'percent', 'select', 'text', 'table'].includes(r.qty)) return null;
  const n = specNet(); if (!n) return null; n.tag = r.cls + ' · ' + r.qty; const y = n.run(specFeatures(r, v), false); return y ? y[0] : null;
}
/** a plain-words hint, or '' when the value looks plausible */
export function specHint(r: SpecField, v: number): string {
  const p = specScore(r, v); if (p == null || p >= 0.5) return '';
  if (v === 0) return 'This value is zero; this kind of part normally needs a value here.';
  if (v < 0) return 'This value is negative; check the sign.';
  const f = v / r.def; const k = Math.round(Math.log10(Math.abs(f))); const n = Math.pow(10, Math.abs(k)).toLocaleString('en');
  if (k === 0) return 'This value is outside the range this kind of part normally uses.';
  return f >= 1 ? `This value is about ${n} times the usual value for this part. Check the unit.` : `This value is about ${n} times smaller than the usual value for this part. Check the unit.`;
}
