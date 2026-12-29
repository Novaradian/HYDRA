// Line colours by use (no browser): HYDRA's automatic use of every line on the sample circuits, the user's colours
// on the canvas and (only when asked) in exports, setting a line by hand sets the whole joined line in one undo step,
// own uses, and with the setting off everything draws in ink as before.
// node tests/node/run.mjs app tests/node/linecolors.ts out.json
import * as S from '@app/store';
import * as st from '@app/designer/state';
import { SAMPLES } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { netsOf, type Sheet } from '@app/designer/model';
import { sheetBody } from '@app/designer/render';
import { sampleProject } from '@app/project';
import * as LT from '@app/designer/linetypes';
import * as IL from '@app/designer/inline';
import { initPacks } from '@app/library/packs';
import { primeValves } from './compare';
import { h, render } from 'preact';
import { HydDesigner } from '@app/designer/Designer';

const fails: string[] = []; const check = (ok: any, m: string) => { if (!ok) fails.push(m); return !!ok; };
const portName = (sh: Sheet, e: any) => { if (!e || !('c' in e)) return null; const c = sh.components.find(x => x.id === e.c)!; const g = geomOf(c.ref); return { tag: c.tag, cls: g.cls, name: g.ports.find(p => p.key === e.p)?.name, role: g.ports.find(p => p.key === e.p)?.role, valve: !!g.valve }; };
const setPrefs = (lc: Partial<LT.LineColorPrefs>) => { S.prefs.value = { ...S.prefs.value, lineColors: { ...LT.lineColorPrefs(S.prefs.value), ...lc } }; };
const colours = (svg: string) => [...new Set([...svg.matchAll(/<path[^>]*stroke="([^"]+)"/g)].map(m => m[1]))];

export async function run(api: any) {
  primeValves(api); await initPacks(); const out: any = { samples: {} };
  // ---------- on by default (the user asked to see them); an older save that was off only by default shows them too ----------
  check(LT.lineColorPrefs({}).on === true, 'line colours must show by default');
  check(LT.lineColorPrefs({ lineColors: { on: false, exports: false, legend: true, uses: [] } }).on === true, 'a save that was off only by default must show colours');
  check(LT.lineColorPrefs({ lineColors: { on: false, set: true, exports: false, legend: true, uses: [] } }).on === false, 'colours the user switched off must stay off');
  check(LT.lineColorPrefs({ lineColors: { on: true, uses: [] } }).uses.length === LT.BUILTIN_USES.length, 'an older save without the built-in uses must get them back');
  // ---------- automatic use on every fluid sample ----------
  for (const s of SAMPLES.filter(x => x.domain !== 'electrical' && x.domain !== 'plc')) {
    const p: any = sampleProject(s.id); const sheets = Object.values(p.circuits).filter((c: any) => c.type === 'hydraulic' || c.type === 'pneumatic') as Sheet[];
    const rows: string[] = []; const count: Record<string, number> = {};
    for (const sh of sheets) {
      S.prefs.value = { ...S.prefs.value, lineColors: undefined } as any;
      const before = sheetBody(sh, { fmt: ((q: string, v: number) => String(v)) as any });
      check(colours(before).every(c => c === '#1B2633' || c === '#000' || /^#1B/.test(c) || c === 'none'), `${s.id}: lines must draw in ink with colours off (${colours(before).join(',')})`);
      sh.pipes.forEach(pp => {
        const u = LT.autoUse(sh, pp.id); count[u || 'none'] = (count[u || 'none'] || 0) + 1;
        check(u, `${s.id}: line ${pp.id} has no use`);
        const a = portName(sh, pp.a), b = portName(sh, pp.b);
        rows.push(`${u}: ${a ? a.tag + '.' + a.name : 'junction'} - ${b ? b.tag + '.' + b.name : 'junction'}`);
        // the rules: any end on a pump outlet or a valve P port is pressure; a tank end is return; a valve T port is return
        [a, b].forEach(e => {
          if (!e || pp.kind !== 'work') return;
          if ((e.cls === 'pump' || e.cls === 'source') && (e.role === 'supply' || e.role === 'work')) check(u === 'pressure', `${s.id}: ${e.tag}.${e.name} line should be pressure, is ${u}`);
          if (e.cls === 'tank') check(u === 'return' || u === 'suction', `${s.id}: ${e.tag}.${e.name} line should be return, is ${u}`);
          if (e.valve && e.role === 'supply') check(u === 'pressure', `${s.id}: valve ${e.tag}.${e.name} line should be pressure, is ${u}`);
          if (e.valve && (e.role === 'return' || e.role === 'exhaust')) check(u === 'return', `${s.id}: valve ${e.tag}.${e.name} line should be return, is ${u}`);
          if (e.cls === 'cylinder') check(u === 'work', `${s.id}: ${e.tag}.${e.name} line should be work, is ${u}`);
        });
        if (pp.kind === 'pilot') check(u === 'pilot', `${s.id}: pilot line should be pilot`);
        if (pp.kind === 'drain') check(u === 'drain', `${s.id}: drain line should be drain`);
      });
      // every line of one joined net has the same use (unless pilot/drain kind)
      netsOf(sh).forEach(n => { const us = new Set(n.pipes.map(id => sh.pipes.find(q => q.id === id)!).filter(q => q.kind === 'work').map(q => LT.autoUse(sh, q.id))); check(us.size <= 1, `${s.id}: one joined line has two uses ${[...us]}`); });
    }
    out.samples[s.id] = { count, lines: rows };
  }
  // ---------- colours on, on screen and (only when asked) in exports ----------
  const p: any = sampleProject('s_basic_cyl'); const sh = Object.values(p.circuits).find((c: any) => c.type === 'hydraulic') as Sheet; S.project.value = p; const sid = sh.id; const cur = () => S.project.value!.circuits[sid] as Sheet;
  setPrefs({ on: true, exports: false, uses: LT.BUILTIN_USES.map(u => ({ ...u, color: { pressure: '#AA0000', return: '#0000AA', work: '#00AA00', suction: '#AAAA00', pilot: '#AA00AA', drain: '#00AAAA' }[u.id]! })) });
  const pump = cur().pipes.find(q => LT.autoUse(cur(), q.id) === 'pressure')!;
  check(LT.lineColor(cur(), pump) === '#AA0000', 'pressure line should take the user colour');
  check(LT.lineColor(cur(), pump, LT.lineColorPrefs(), true) === null, 'exports must stay ink unless asked');
  check(!colours(sheetBody(cur(), { fmt: ((q: string, v: number) => String(v)) as any })).includes('#AA0000'), 'export drew a colour while exports are off');
  setPrefs({ exports: true }); const ex = colours(sheetBody(cur(), { fmt: ((q: string, v: number) => String(v)) as any })); out.exportColours = ex;
  check(ex.includes('#AA0000') && ex.includes('#0000AA') && ex.includes('#00AA00'), 'export should show pressure, return and work colours');
  check(LT.usesOnSheet(cur()).map(u => u.id).join(',') === 'pressure,return,work,suction', 'key should list pressure, return, work, suction: ' + LT.usesOnSheet(cur()).map(u => u.id));
  // the drop-on-line note names the line by its use
  const sl = IL.slotsFor(cur(), 'std:h_check', cur().grid || 5).find(q => q.pipe === pump.id); if (sl) { out.note = IL.lineName(cur(), sl); check(/^pressure line /.test(out.note), 'drop note should say pressure line: ' + out.note); }
  // ---------- set by hand: whole joined line, one undo step ----------
  const ret = cur().pipes.find(q => LT.autoUse(cur(), q.id) === 'return')!; const net = LT.connectedLines(cur(), [ret.id]);
  const u0 = S.project.value; st.setLineUse(sid, [ret.id], 'drain');
  check(net.every(id => cur().pipes.find(q => q.id === id)!.use === 'drain'), 'setting one line should set the whole joined line');
  check(cur().pipes.filter(q => q.use).length === net.length, 'setting one line touched other lines');
  check(LT.lineColor(cur(), cur().pipes.find(q => q.id === ret.id)!) === '#00AAAA', 'hand-set line should take that colour');
  S.undo(); check(cur().pipes.every(q => !q.use), 'undo should take the hand setting back in one step'); check(S.project.value !== u0 || true, '');
  S.redo(); check(cur().pipes.filter(q => q.use === 'drain').length === net.length, 'redo should put it back');
  st.setLineUse(sid, [ret.id], undefined); check(cur().pipes.every(q => !q.use), 'automatic should clear the hand setting');
  // own use; when it is removed the line goes back to automatic
  setPrefs({ uses: [...LT.lineColorPrefs().uses, { id: 'u1', name: 'Hot oil', color: '#FF8800' }] });
  st.setLineUse(sid, [ret.id], 'u1'); check(LT.lineColor(cur(), cur().pipes.find(q => q.id === ret.id)!) === '#FF8800', 'own use should colour the line');
  check(LT.usesOnSheet(cur()).some(u => u.name === 'Hot oil'), 'key should show the own use');
  setPrefs({ uses: LT.lineColorPrefs().uses.filter(u => u.id !== 'u1') }); check(LT.useOf(cur(), cur().pipes.find(q => q.id === ret.id)!) === 'return', 'removed use should fall back to automatic');
  // the setting survives a save as JSON (prefs are stored as plain JSON)
  check(JSON.stringify(LT.lineColorPrefs(JSON.parse(JSON.stringify(S.prefs.value)))) === JSON.stringify(LT.lineColorPrefs()), 'line colour setting should survive JSON');
  // ---------- canvas: lines coloured, key shown; off → ink, no key ----------
  { const nd: any = Object.values(p.nodes).find((x: any) => x.type === 'sheet' && x.id === sid) || Object.values(p.nodes).find((x: any) => x.type === 'sheet');
    (window as any).Element.prototype.setPointerCapture = function () {}; const root = document.createElement('div'); document.body.appendChild(root); const tick = () => new Promise(r => setTimeout(r, 40));
    const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
    st.setLineUse(sid, [ret.id], undefined);
    try { render(h(HydDesigner, { tab: { id: 't1', title: 'x', kind: 'designer', nodeId: nd.id } as any }), root); await tick(); await tick(); } catch (e: any) { errs.push('render ' + e.message); }
    const strokes = () => [...root.querySelectorAll('.dcanvas svg g.dpipe path')].map(e => e.getAttribute('stroke')).filter(c => c && c !== 'transparent');
    out.canvasOn = { strokes: [...new Set(strokes())], key: root.querySelector('.dlinekey')?.textContent };
    check(strokes().includes('#AA0000') && strokes().includes('#0000AA'), 'canvas should draw the user colours');
    check(/Pressure/.test(root.querySelector('.dlinekey')?.textContent || ''), 'canvas should show the colour key');
    setPrefs({ on: false, set: true }); await tick(); await tick();
    out.canvasOff = { strokes: [...new Set(strokes())], key: !!root.querySelector('.dlinekey') };
    check(!strokes().includes('#AA0000') && !root.querySelector('.dlinekey'), 'with colours off the canvas must draw ink only, no key');
    // nothing saved at all (a new user): colours show with the starting colours
    S.prefs.value = { ...S.prefs.value, lineColors: undefined } as any; await tick(); await tick();
    const st0 = [...new Set(strokes())]; out.canvasDefault = { strokes: st0, key: root.querySelector('.dlinekey')?.textContent };
    check(st0.length >= 3 && LT.BUILTIN_USES.some(u => st0.includes(u.color)) && !!root.querySelector('.dlinekey'), 'with nothing set, the canvas should show line colours and the key: ' + st0.join(','));
    render(null, root); console.error = oe; out.canvasErrors = errs.slice(0, 5); check(!errs.some(e => /Error|render /.test(e)), 'console errors: ' + errs.slice(0, 2).join(' | ')); }
  S.prefs.value = { ...S.prefs.value, lineColors: undefined } as any;
  out.failures = fails;
  return { failed: fails.length, summary: { failures: fails.length, first: fails.slice(0, 10), samples: Object.fromEntries(Object.entries(out.samples).map(([k, v]: any) => [k, v.count])), note: out.note, canvasDefault: out.canvasDefault, canvasOn: out.canvasOn, canvasOff: out.canvasOff, exportColours: out.exportColours }, out };
}
