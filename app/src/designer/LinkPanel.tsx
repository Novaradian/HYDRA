// Designer panels for the grid ruler / reference lines, link references + cross-references, and connector blockers.
// Link references live in the part's own properties panel (no separate side panel); the reference-line list and the
// cross-reference check are tabs of the bottom dock.
import { h, Fragment } from 'preact';
import { useState } from 'preact/hooks';
import * as S from '../store';
import { t } from '../i18n';
import { Icon, Btn, TextField, NumField, Seg } from '../ui/common';
import * as st from './state';
import * as RL from './ruler';
import * as LR from './linkref';
import { isInfinite, drawArea, contentBB, type Sheet, type Comp, type Blocker } from './model';

// ---------- part properties › Link reference ----------
export function LinkRefSection({ sh, c }: { sh: Sheet; c: Comp }) {
  const p = S.project.value!; const rows = LR.rowsOf(p, sh.id, c); const [q, setQ] = useState(''); const [open, setOpen] = useState(false);
  const cands = open ? LR.candidates(p, sh.id, c, q) : [];
  const add = (pid: string) => { if (LR.addLink(sh.id, c.id, pid)) { setQ(''); setOpen(false); } };
  const enter = () => { const r = LR.resolve(p, q); if (r) add(r.pid); else if (cands.length === 1) add(cands[0].pid); else S.toast(q.trim() ? t('Type a unique ID (e.g. E-0003) or a tag only one part has, or pick from the list') : t('Type a unique ID or a tag'), 'warn'); };
  return <div class="dlinks">
    {rows.length ? <div class="dlinklist">{rows.map(r => <div class={'dlinkrow' + (r.missing ? ' bad' : r.kind === 'tag' ? ' tag' : '')}>
      <span class="dlinkt"><b class="mono">{r.pid || '—'}</b> <b>{r.tag}</b> <span>{r.missing ? t('deleted part') : r.name}</span>
        <small>{r.missing ? t('the linked part no longer exists — delete the link') : `${r.sheetName} ${r.loc}`}{r.kind === 'tag' ? ` · ${t('via tag')}${r.why ? ' (' + r.why + ')' : ''}` : ''}{r.oneWay ? ` · ${t('one-way')}` : ''}</small></span>
      {!r.missing && <Btn kind="tb" icon="external-link" label={t('Go to')} title={t('Open that sheet and centre the part')} onClick={() => LR.goTo(r.sheet, r.comp, st.setSel)} />}
      {r.kind === 'link' && <Btn kind="tb" icon="trash-2" title={t('Delete this link (from both parts)')} onClick={() => LR.removeLink(sh.id, c.id, r.pid)} />}
    </div>)}</div> : <p class="muted small">{t('No linked parts yet. Add the electric part, relay, PLC address or fluid part this part belongs to.')}</p>}
    <div class="dlinkadd"><input class="in" aria-label={t('Add link reference')} placeholder={t('Unique ID or tag — e.g. E-0003, 1Y1')} value={q}
      onFocus={() => setOpen(true)} onInput={(e: any) => { setQ(e.target.value); setOpen(true); }} onKeyDown={(e: any) => { if (e.key === 'Enter') enter(); if (e.key === 'Escape') setOpen(false); }} />
      <Btn icon="plus" label={t('Add')} disabled={!c.pid} onClick={enter} /></div>
    {open && <div class="dlinkpick" role="listbox" aria-label={t('Parts to link')}>{cands.map(r => <button class="dlinkopt" role="option" onClick={() => add(r.pid)}><b class="mono">{r.pid}</b><b>{r.comp.tag}</b><span>{r.g.name}</span><small>{LR.sheetLabel(p, r.sheet)} {LR.locOf(p, r.sheet, r.comp)}</small></button>)}
      {!cands.length && <p class="muted small">{t('No matching parts')}</p>}<button class="link" onClick={() => setOpen(false)}>{t('Close list')}</button></div>}
    <p class="muted small">{t('Links show on both parts. “Via tag” rows come from machine tags (solenoid ↔ coil ↔ PLC, switch ↔ contact).')}</p>
  </div>;
}

// ---------- dock › Reference lines ----------
const centre = (sh: Sheet) => { if (!isInfinite(sh)) { const a = drawArea(sh); return [(a[0] + a[2]) / 2, (a[1] + a[3]) / 2]; } const b = contentBB(sh) || [0, 0, 100, 60]; return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; };
export function RefLinesTab({ sh }: { sh: Sheet }) {
  const p = S.project.value!; const rs = RL.rulerOf(p, sh.id); const own = RL.ownerOf(p, sh.id); const shared = RL.sheetsSharing(p, sh.id); const d = RL.dprefs(); const z = RL.zonesOf(p, sh); const sel = RL.refSel.value;
  const g = (n: number) => Math.round(n / st.GRID(sh)) * st.GRID(sh); const [cx, cy] = centre(sh);
  const set = (id: string, patch: Partial<RL.RefLine>, l: string) => RL.setLine(sh.id, id, patch, l);
  return <div class="drefl-tab">
    <div class="drefl-head">
      <span class="muted small">{own.kind === 'node' ? <>{t('Machine')} <b>{p.nodes[own.id]?.name}</b> · {t('shown on')} {shared.length} {t(shared.length === 1 ? 'sheet' : 'sheets')}</> : t('This sheet keeps its own lines (it belongs to no machine)')}</span>
      <div class="grow" />
      <Btn kind="tb" icon="plus" label={t('Vertical')} title={t('Add a vertical reference line (or click the top / bottom ruler)')} onClick={() => { RL.refSel.value = RL.addLine(sh.id, 'v', g(cx)); }} />
      <Btn kind="tb" icon="plus" label={t('Horizontal')} title={t('Add a horizontal reference line (or click the left / right ruler)')} onClick={() => { RL.refSel.value = RL.addLine(sh.id, 'h', g(cy)); }} />
      <Btn kind="tb" icon="eye" label={t('Show all')} disabled={!rs.lines.some(l => !l.on)} onClick={() => RL.setAll(sh.id, true)} />
      <Btn kind="tb" icon="eye-off" label={t('Hide all')} disabled={!rs.lines.some(l => l.on)} onClick={() => RL.setAll(sh.id, false)} />
    </div>
    <div class="drefl-opts checkrow">
      <label><input type="checkbox" checked={d.ruler} onChange={(e: any) => RL.setDPref('ruler', e.target.checked)} />{t('Grid ruler at the canvas edges')}</label>
      <label><input type="checkbox" checked={d.refLines} onChange={(e: any) => RL.setDPref('refLines', e.target.checked)} />{t('Show reference lines')}</label>
      <label><input type="checkbox" checked={d.hideSim} onChange={(e: any) => RL.setDPref('refHideSim', e.target.checked)} />{t('Hide during simulation')}</label>
      <label><input type="checkbox" checked={d.hidePrint} onChange={(e: any) => RL.setDPref('refHidePrint', e.target.checked)} />{t('Hide when printing / exporting')}</label>
      {z.paper ? <span class="drefl-z">{t('Zones')} <input class="in sm" type="number" min={1} max={60} aria-label={t('Columns')} value={z.cols} onChange={(e: any) => RL.setZones(sh.id, { cols: +e.target.value })} /> × <input class="in sm" type="number" min={1} max={40} aria-label={t('Rows')} value={z.rows} onChange={(e: any) => RL.setZones(sh.id, { rows: +e.target.value })} />{(rs.cols || rs.rows) ? <button class="link" onClick={() => RL.setZones(sh.id, { cols: 0, rows: 0 })}>{t('ISO 5457')}</button> : <small class="muted">ISO 5457</small>}</span>
        : <span class="drefl-z">{t('Zone size')} <input class="in sm" type="number" min={5} max={1000} aria-label={t('Zone size (mm)')} value={z.cw} onChange={(e: any) => RL.setZones(sh.id, { zone: +e.target.value })} /> mm</span>}
    </div>
    {rs.lines.length ? <table class="dtable drefl-t"><thead><tr><th>{t('Tag (what the line marks)')}</th><th>{t('Direction')}</th><th>{t('Position')}</th><th>{t('Zone')}</th><th>{t('Type')}</th><th>{t('Weight')}</th><th>{t('Colour')}</th><th>{t('Opacity')}</th><th>{t('Visible')}</th><th /></tr></thead><tbody>
      {rs.lines.map(l => <tr class={sel === l.id ? 'on' : ''} onClick={() => { RL.refSel.value = l.id; }}>
        <td><input class="in sm" value={l.tag} placeholder={t('e.g. Power unit')} aria-label={t('Tag')} onChange={(e: any) => set(l.id, { tag: e.target.value.trim() }, 'Name reference line')} /></td>
        <td><select class="in sm" value={l.dir} aria-label={t('Direction')} onChange={(e: any) => set(l.id, { dir: e.target.value }, 'Reference line direction')}><option value="v">{t('Vertical')}</option><option value="h">{t('Horizontal')}</option></select></td>
        <td><input class="in sm num" type="number" step={st.GRID(sh)} value={l.pos} aria-label={t('Position (mm)')} onChange={(e: any) => set(l.id, { pos: +e.target.value }, 'Move reference line')} /> <small class="muted">mm</small></td>
        <td class="mono">{l.dir === 'v' ? RL.colAt(z, l.pos) : RL.rowAt(z, l.pos)}</td>
        <td><select class="in sm" value={l.style} aria-label={t('Line type')} onChange={(e: any) => set(l.id, { style: e.target.value }, 'Reference line type')}>{RL.STYLES.map(([k, n]) => <option value={k}>{t(n)}</option>)}</select></td>
        <td><select class="in sm" value={String(l.weight || .35)} aria-label={t('Line weight')} onChange={(e: any) => set(l.id, { weight: +e.target.value }, 'Reference line weight')}>{[0.18, 0.25, 0.35, 0.5, 0.7].map(w => <option value={String(w)}>{w.toFixed(2)} mm</option>)}</select></td>
        <td><span class="drefl-sw" role="radiogroup" aria-label={t('Colour')}>{RL.COLORS.map(([c, n]) => <button role="radio" aria-checked={l.color === c} title={t(n)} aria-label={t(n)} class={l.color === c ? 'on' : ''} style={{ background: c }} onClick={(e: any) => { e.stopPropagation(); set(l.id, { color: c }, 'Reference line colour'); }} />)}</span></td>
        <td><input type="range" min={5} max={100} step={5} value={Math.round((l.opacity ?? .6) * 100)} aria-label={t('Opacity')} onChange={(e: any) => set(l.id, { opacity: +e.target.value / 100 }, 'Reference line opacity')} /> <small class="mono">{Math.round((l.opacity ?? .6) * 100)} %</small></td>
        <td><input type="checkbox" checked={l.on} aria-label={t('Visible')} onChange={(e: any) => set(l.id, { on: e.target.checked }, e.target.checked ? 'Show reference line' : 'Hide reference line')} /></td>
        <td><button class="iconbtn" title={t('Delete line')} aria-label={t('Delete line')} onClick={(e: any) => { e.stopPropagation(); RL.deleteLine(sh.id, l.id); }}><Icon name="trash-2" size={13} /></button></td></tr>)}
    </tbody></table> : <p class="muted pad">{t('No reference lines yet. Click the ruler at the top / bottom edge of the canvas for a vertical line, at the left / right edge for a horizontal one. Every sheet of this machine shows them.')}</p>}
  </div>;
}

// ---------- dock › Cross-references ----------
export function XrefTab() {
  const p = S.project.value!; const list = LR.check(p); const nLinks = Object.values(p.circuits).reduce((n: number, c: any) => n + (c.components || []).reduce((m: number, x: Comp) => m + (x.xref?.length || 0), 0), 0) as number;
  return <div class="drules">
    <p class="muted small pad0">{t('Link references')}: {nLinks / 2 | 0} · {t('every valve solenoid and fluid switch is checked for its electric part (by link or machine tag)')} · {t('show cross-reference text on the drawing')}: <label class="checkrow inl"><input type="checkbox" checked={RL.dprefs().xrefText} onChange={(e: any) => RL.setDPref('xrefText', e.target.checked)} />{t('on')}</label></p>
    {list.map(i => <button class={'drule ' + i.level} disabled={!i.go} onClick={() => i.go && LR.goTo(i.go.sheet, i.go.comp, st.setSel)}><span class={'dot ' + (i.level === 'ok' ? 'ok' : i.level)} /><span>{i.text}</span></button>)}
  </div>;
}
export const xrefCount = (p: any) => LR.check(p).filter(i => i.level === 'err' || i.level === 'warn').length;

// ---------- connector blocker properties ----------
export function BlockerProps({ sh, b }: { sh: Sheet; b: Blocker }) {
  const set = (l: string, fn: (x: Blocker) => void) => st.setBlocker(sh.id, b.id, l, fn);
  return <div class="insp"><h3 class="dtitle">{t('Connector blocker')}{b.name ? ' · ' + b.name : ''}</h3>
    <div class="muted">{t('An invisible point: auto connect never draws a line that ends at it or runs across it. It takes no space and never prints.')}</div>
    <TextField label={t('Name')} value={b.name || ''} placeholder={t('e.g. keep 1V1 P open')} onCommit={v => set('Blocker name', x => { if (v.trim()) x.name = v.trim(); else delete x.name; })} />
    <TextField label={t('Note')} value={b.note || ''} placeholder={t('why auto connect stops here')} onCommit={v => set('Blocker note', x => { if (v.trim()) x.note = v.trim(); else delete x.note; })} />
    <label class="fld"><span class="lbl">{t('Blocks auto connect')}</span><Seg value={b.off ? 'off' : 'on'} options={[['on', t('On')], ['off', t('Off')]]} onChange={v => set(v === 'on' ? 'Blocker on' : 'Blocker off', x => { if (v === 'on') delete x.off; else x.off = true; })} /></label>
    <div class="dfgrid"><NumField label="X" qty="none" value={b.x} unit="mm" units={['mm']} onCommit={v => set('Move blocker', x => { x.x = Math.round(v * 100) / 100; })} /><NumField label="Y" qty="none" value={b.y} unit="mm" units={['mm']} onCommit={v => set('Move blocker', x => { x.y = Math.round(v * 100) / 100; })} /></div>
    <div class="row-end"><Btn kind="danger" icon="trash-2" label={t('Delete')} onClick={() => st.deleteIds(sh.id, [b.id])} /></div></div>;
}
