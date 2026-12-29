// 0.8: what each PLC card is (no imports, so the Properties fields, the signal table, the electric netlist and the card
// runtime all read the same list). The behaviour lives in plc/cards.ts; the fields in designer/fields.ts.
export type CardKind = 'cpu' | 'di' | 'dot' | 'dor' | 'ai' | 'ao' | 'temp' | 'hsc' | 'pto' | 'safety';
export const CARD_IDS: Record<string, CardKind> = {
  e_plc_cpu: 'cpu', e_plc_di8: 'di', e_plc_do8t: 'dot', e_plc_do8r: 'dor', e_plc_ai4: 'ai', e_plc_ao2: 'ao', e_plc_temp: 'temp', e_plc_hsc: 'hsc', e_plc_pto: 'pto', e_safety_relay: 'safety'
};
/** channels per card */
export const CHANNELS: Record<CardKind, number> = { cpu: 0, di: 8, dot: 8, dor: 8, ai: 4, ao: 2, temp: 2, hsc: 1, pto: 1, safety: 0 };
/** the first address a new card gets, and how far apart cards are placed */
export const ADDR0: Record<CardKind, string> = { cpu: '', di: 'I0.0', dot: 'Q0.0', dor: 'Q0.0', ai: 'IW64', ao: 'QW64', temp: 'IW96', hsc: 'ID1000', pto: 'QD1000', safety: 'I20.0' };

export const AI_RANGES = ['4–20 mA', '0–20 mA', '0–10 V', '±10 V', '1–5 V', 'Off'];
export const AO_RANGES = ['±10 V', '0–10 V', '4–20 mA', '0–20 mA', 'Off'];
export const RESOLUTIONS = ['16 bit (15 bit + sign)', '14 bit', '13 bit', '12 bit'];
export const SENSORS = ['Pt100', 'Pt1000', 'Ni100', 'Type J', 'Type K', 'Type T', 'Off'];
export const ON_FAULT = ['Report 32767 (S7 overflow value)', 'Hold the last value', 'Clamp at the range limit'];
export const AO_STOP = ['Zero (0 V / 0 mA)', 'Hold the last value', 'Substitute value'];
export const HSC_MODES = ['A/B quadrature ×4', 'A/B quadrature ×2', 'A/B quadrature ×1', 'Pulse A, direction B', 'Pulse A, count up only'];
export const PTO_MODES = ['Position (move to target)', 'Velocity (frequency)', 'PWM (duty cycle)'];
export const SAFETY_RESET = ['Monitored manual (on release of S33–S34)', 'Automatic'];

/** signal range of an analog channel: [low, high, unit, current?] */
export function rangeOf(r: string): [number, number, string, boolean] | null {
  switch (r) {
    case '4–20 mA': return [4, 20, 'mA', true]; case '0–20 mA': return [0, 20, 'mA', true];
    case '0–10 V': return [0, 10, 'V', false]; case '±10 V': return [-10, 10, 'V', false]; case '1–5 V': return [1, 5, 'V', false];
  } return null;
}
export const bitsOf = (r: string) => /^16/.test(r) ? 15 : /^14/.test(r) ? 13 : /^13/.test(r) ? 12 : 11; // magnitude bits (sign not counted)
/** measuring range of a temperature sensor, °C (EN 60751, EN 60584 / IEC 60584-1) */
export const SENSOR_RANGE: Record<string, [number, number]> = { Pt100: [-200, 850], Pt1000: [-200, 850], Ni100: [-60, 250], 'Type J': [-210, 1200], 'Type K': [-270, 1372], 'Type T': [-270, 400] };
/** S7 analog value representation: nominal range 0 … 27648 (bipolar ±27648), overshoot to 32511, overflow 32767, underflow −32768 */
export const NOM = 27648, OVER = 32511, OVERFLOW = 32767, UNDERFLOW = -32768;

/** channel i of a card: bit addresses I0.0 → I0.7, I1.0 …; word addresses IW64 → IW66 …; double words as given */
export function chAddr(start: string, i: number): string {
  const s = String(start || '').trim().toUpperCase().replace(/^%/, '');
  const b = /^([IQ])X?(\d+)\.(\d)$/.exec(s); if (b) { const n = +b[2] * 8 + +b[3] + i; return `${b[1]}${Math.floor(n / 8)}.${n % 8}`; }
  const w = /^([IQ])W(\d+)$/.exec(s); if (w) return `${w[1]}W${+w[2] + 2 * i}`;
  const d = /^([IQ])D(\d+)$/.exec(s); if (d) return `${d[1]}D${+d[2] + 4 * i}`;
  return s ? `${s}+${i}` : '';
}
/** the link tag of a channel without its reading suffix ("1A1 speed" → 1A1, "1A1+" → 1A1) */
export const linkTag = (s: any) => String(s ?? '').trim().replace(/\s+(speed|pos|position|rpm|pressure|p|temp)$/i, '').replace(/[+\-−]$/, '').trim();
/** the Link fields of a card kind with their channel label */
export function linkKeys(k: CardKind, v: any): { key: string; ch: string }[] {
  const n = CHANNELS[k]; const out: { key: string; ch: string }[] = [];
  const pre = { di: 'I', dot: 'Q', dor: 'Q', ai: 'AI', ao: 'AQ', temp: 'T', hsc: '', pto: '', cpu: '', safety: '' }[k];
  if (k === 'hsc' || k === 'pto') return String(v?.l0 || '').trim() ? [{ key: 'l0', ch: k.toUpperCase() }] : [];
  for (let i = 0; i < n; i++) { const off = (k === 'ai' || k === 'ao') ? v?.['r' + i] === 'Off' : k === 'temp' ? v?.['s' + i] === 'Off' : false; if (!off && String(v?.['l' + i] || '').trim()) out.push({ key: 'l' + i, ch: pre + i }); }
  return out;
}
