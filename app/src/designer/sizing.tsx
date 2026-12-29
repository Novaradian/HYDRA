// 0.8 sizing sheets (Automation Studio "sizing"): what a placed part can do with its own values and the circuit's working
// pressure and flow. Every number comes from hydra-core (crates/hydra-physics/src/props/sizing.rs: the same laws the
// simulation uses), so a sizing sheet and a run agree. Shown in Properties under the part's simulation data.
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import * as S from '../store';
import { t } from '../i18n';
import { NumField } from '../ui/common';
import { coreApi, loadCore } from '../engine/coresim';
import { techSettings } from '../engine/export';
import { unitFor, fromBase, toBase, type Qty } from '../units';
import { geomOf, isConn, isAsm, simId, type Geom } from './geom';
import { defaults } from './fields';

export { lerpTable } from './drives';

/** which sizing sheet a part has ('' = none) */
export function sizingKind(g: Geom, v: any = {}): string {
  const pn = g.domain === 'pneumatic'; const id = simId(g);
  switch (g.cls) {
    case 'cylinder': return 'cylinder';
    case 'pump': case 'pumpmotor': return pn ? '' : 'pump';
    case 'motor': return pn ? '' : 'motor';
    case 'accumulator': return id === 'h_accu_spring' || id === 'h_accu_weight' ? '' : 'accumulator';
    case 'valve': return pn || !g.valve ? '' : 'valve';
    case 'connection': return !pn && /hose/.test(id) && String(v.lmodel || '').startsWith('Pipe') ? 'line' : '';
    case 'drive': return id === 'h_engine' ? '' : 'emotor';
    case 'tank': return pn ? '' : 'fluid';
  }
  return '';
}

const sheetComps = (sh: any) => (sh?.components || []).filter((c: any) => !isConn(c.ref) && !isAsm(c.ref)).map((c: any) => { try { const g = geomOf(c.ref); return { c, g, v: { ...defaults(g), ...(c.values || {}) } }; } catch { return null; } }).filter(Boolean) as { c: any; g: Geom; v: any }[];
/** the circuit's working pressure (highest relief setting, else the part's rated pressure) and supply flow (sum of the pumps' Vg · n) */
export function circuitPoint(sh: any, own: any): { p: number; q: number } {
  const cs = sheetComps(sh); const relief = cs.filter(x => x.g.cls === 'pressure' && x.g.domain !== 'pneumatic' && !/reduc|sequence|counter|brake|unload|overcentre/.test(simId(x.g))).map(x => +x.v.set).filter(x => x > 0);
  const pcs = cs.filter(x => x.g.cls === 'pump' && x.g.domain !== 'pneumatic').map(x => +x.v.pc).filter(x => x > 0);
  const p = Math.max(...relief, ...pcs, 0) || +own.prated || 100e5;
  const q = cs.filter(x => (x.g.cls === 'pump' || x.g.cls === 'pumpmotor') && x.g.domain !== 'pneumatic').reduce((s, x) => s + (+x.v.vg || 0) * (+x.v.n || 0) / 60 * (+x.v.disp || 100) / 100 + (simId(x.g) === 'h_double_pump' ? (+x.v.vg2 || 0) * (+x.v.n || 0) / 60 : 0), 0);
  return { p, q: q || 40 / 60000 };
}
/** the run's fluid settings as hydra-core reads them */
export const runSettings = (so: any) => ({ ...techSettings(so), temp: so?.temp ?? 40, nu40: so?.viscosity || 46, rho: so?.density || 870, beta: 1.4e9 });

/** ask hydra-core for a sizing sheet (null while the engine is not loaded) */
export function sizeWith(req: { kind: string; values: any; p?: number; q?: number; T?: number; settings?: any }): any {
  const c: any = coreApi(); if (!c?.sizing) return null;
  try { return c.sizing({ settings: runSettings(S.settings.value.solver), ...req }); } catch { return null; }
}
/** one line on the chosen fluid at the run temperature (Settings › Solver & fluid) */
export function fluidLine(so: any): string {
  const r = sizeWith({ kind: 'fluid', values: {}, p: 100e5, settings: runSettings(so) }); if (!r) return '';
  return `${t('At')} ${Math.round(so?.temp ?? 40)} °C: ν ${(r.nu * 1e6).toFixed(1)} cSt · ρ ${r.rho.toFixed(0)} kg/m³ · K ${(r.K / 1e9).toFixed(2)} GPa · ${t('effective at 100 bar')} ${(r.Be / 1e9).toFixed(2)} GPa`;
}

const UQ: Record<string, Qty> = { Pa: 'pressure', 'm³/s': 'flow', N: 'force', m: 'length', 'm/s': 'speed', W: 'power', 'N·m': 'torque', 'm³': 'volume', 'm²': 'area', s: 'time' };
function fmt(v: number, unit: string): string {
  if (!Number.isFinite(v)) return v > 0 ? '∞' : '—';
  const q = UQ[unit]; const sys = S.prefs.value.unitSystem;
  if (q) { const u = q === 'volume' && Math.abs(v) < 1e-2 ? 'L' : q === 'power' ? 'kW' : q === 'area' ? 'cm²' : q === 'time' ? 's' : unitFor(sys, q as any); const x = fromBase(q, u, v); return `${Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(3)} ${u}`; }
  if (unit === 'm²/s') return `${(v * 1e6).toFixed(2)} cSt`; if (unit === 'm³/Pa') return `${(v * 1e5 * 1e6).toPrecision(3)} cm³/bar`;
  if (unit === '' && v > 0 && v <= 1.0001 && !Number.isInteger(v)) return `${(v * 100).toFixed(1)} %`;
  return `${Math.abs(v) >= 100 ? v.toFixed(0) : v.toPrecision(4)} ${unit}`.trim();
}

/** the sizing sheet of a placed part, for Properties (CompProps) */
export function SizingSheet({ sh, c, g }: { sh: any; c: any; g: Geom }) {
  const v = { ...defaults(g), ...(c.values || {}) }; const kind = sizingKind(g, v);
  const [, redraw] = useState(0); const [ov, setOv] = useState<{ p?: number; q?: number }>({});
  useEffect(() => { if (!coreApi()) loadCore().then(() => redraw(x => x + 1)); }, []);
  if (!kind) return null;
  const pt = circuitPoint(sh, v); const p = ov.p ?? pt.p, q = ov.q ?? (kind === 'line' || kind === 'valve' || kind === 'cylinder' || kind === 'motor' ? pt.q : pt.q);
  // the electric motor's sizing needs the torque of the pumps on this sheet at the working pressure
  const T = kind === 'emotor' ? sheetComps(sh).filter(x => (x.g.cls === 'pump' || x.g.cls === 'pumpmotor') && x.g.domain !== 'pneumatic').reduce((s, x) => s + (+(sizeWith({ kind: 'pump', values: x.v, p })?.T) || 0), 0) : undefined;
  const r = sizeWith({ kind, values: v, p, q, T });
  const sys = S.prefs.value.unitSystem; const pu = unitFor(sys, 'pressure'), qu = unitFor(sys, 'flow');
  return <details class="dsizing" open><summary class="dsec"><span>≡</span> // {t('Sizing').toUpperCase()}</summary>
    <div class="dfgrid">
      {kind !== 'accumulator' && kind !== 'fluid' && <NumField label={t('Working pressure')} qty="pressure" value={fromBase('pressure', pu, p)} unit={pu} min={0} onCommit={(x, u) => setOv({ ...ov, p: toBase('pressure', u, x) })} />}
      {(kind === 'cylinder' || kind === 'motor' || kind === 'line' || kind === 'valve') && <NumField label={t('Flow')} qty="flow" value={fromBase('flow', qu, q)} unit={qu} min={0} onCommit={(x, u) => setOv({ ...ov, q: toBase('flow', u, x) })} />}
    </div>
    {!r ? <p class="muted small">{t('The sizing sheet needs the hydra-core engine; it is loading.')}</p>
      : <table class="dsizetab"><tbody>{(r.rows || []).map((x: any) => x.note ? <tr><td colSpan={2} class="muted small">{t(x.note)}</td></tr>
        : <tr class={x.ok === false ? 'bad' : x.ok === true ? 'ok' : ''}><td>{t(x.label)}</td><td class="mono">{fmt(x.v, x.unit)}{x.ok === false ? ' ✕' : x.ok === true ? ' ✓' : ''}</td></tr>)}</tbody></table>}
    <p class="muted small">{t('Working pressure: the highest relief / compensator setting on this sheet; flow: the pumps’ Vg × n. Change them here to size for another point. Same laws as the simulation (hydra-core).')}</p>
  </details>;
}
