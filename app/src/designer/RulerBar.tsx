// Grid ruler strips at the edges of the canvas (screen space): zones along the top / bottom (columns 1, 2, 3 …) and
// the left / right (rows A, B, C …), and a pin for every reference line. Clicking a strip drops a pin (a new line),
// dragging a pin moves its line; the Canvas handles the pointer (data-ruler / data-rpin).
import { h } from 'preact';
import { t } from '../i18n';
import * as RL from './ruler';

export const RH = 16; // strip thickness, px
type V = { z: number; px: number; py: number };
export function RulerBar({ z, v, sz, lines, sel, live }: { z: RL.Zones; v: V; sz: { w: number; h: number }; lines: RL.RefLine[]; sel: string | null; live?: { id: string; pos: number } | null }) {
  if (!sz.w || !sz.h) return null;
  const X = (wx: number) => wx * v.z + v.px, Y = (wy: number) => wy * v.z + v.py;
  const wx0 = (RH - v.px) / v.z, wx1 = (sz.w - RH - v.px) / v.z, wy0 = (RH - v.py) / v.z, wy1 = (sz.h - RH - v.py) / v.z;
  const cols = RL.segments(z, 'x', wx0, wx1), rows = RL.segments(z, 'y', wy0, wy1);
  const clipX = (n: number) => Math.max(RH, Math.min(sz.w - RH, n)), clipY = (n: number) => Math.max(RH, Math.min(sz.h - RH, n));
  const lbl = (a: number, b: number) => b - a >= 12; // room for the zone label
  const strip = (side: 'top' | 'bottom' | 'left' | 'right') => {
    const hor = side === 'top' || side === 'bottom'; const o = side === 'top' ? 0 : side === 'bottom' ? sz.h - RH : side === 'left' ? 0 : sz.w - RH;
    return <g class="drstrip" data-ruler={side}>
      <rect class="rbg" x={hor ? 0 : o} y={hor ? o : 0} width={hor ? sz.w : RH} height={hor ? RH : sz.h} />
      {hor ? cols.map(([a, b, l]) => { const sa = clipX(X(a)), sb = clipX(X(b)); if (sb - sa < 1) return null; return <g><line class="rtick" x1={sa} y1={o} x2={sa} y2={o + RH} />{lbl(sa, sb) && <text class="rlab" x={(sa + sb) / 2} y={o + RH / 2 + 3.5} text-anchor="middle">{l}</text>}</g>; })
        : rows.map(([a, b, l]) => { const sa = clipY(Y(a)), sb = clipY(Y(b)); if (sb - sa < 1) return null; return <g><line class="rtick" x1={o} y1={sa} x2={o + RH} y2={sa} />{lbl(sa, sb) && <text class="rlab" x={o + RH / 2} y={(sa + sb) / 2 + 3.5} text-anchor="middle">{l}</text>}</g>; })}
      {lines.filter(l => (l.dir === 'v') === hor).map(l => { const pos = live && live.id === l.id ? live.pos : l.pos; const s = hor ? X(pos) : Y(pos); if (hor ? s < RH || s > sz.w - RH : s < RH || s > sz.h - RH) return null;
        const k = side === 'top' || side === 'left' ? 1 : -1; const base = side === 'top' ? RH : side === 'bottom' ? sz.h - RH : side === 'left' ? RH : sz.w - RH; const tip = 7 * k;
        const d = hor ? `M${s - 5},${base - tip}L${s + 5},${base - tip}L${s},${base}Z` : `M${base - tip},${s - 5}L${base - tip},${s + 5}L${base},${s}Z`;
        return <path class={'rpin' + (sel === l.id ? ' on' : '') + (l.on ? '' : ' off')} data-rpin={l.id} d={d} style={{ fill: l.on ? l.color : 'transparent', stroke: l.color }}><title>{(l.tag || t('Reference line')) + (l.on ? '' : ' · ' + t('hidden')) + ' · ' + t('drag to move, right-click for options')}</title></path>; })}
    </g>;
  };
  return <g class="druler" aria-label={t('Grid ruler')}>
    {strip('top')}{strip('bottom')}{strip('left')}{strip('right')}
    {[[0, 0], [sz.w - RH, 0], [0, sz.h - RH], [sz.w - RH, sz.h - RH]].map(([x, y]) => <rect class="rcorner" x={x} y={y} width={RH} height={RH} />)}
  </g>;
}
