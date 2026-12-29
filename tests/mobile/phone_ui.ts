// Phone UI v3 smoke test in jsdom (no browser, no phone): home screen, open a sample, the bottom bar (Circuit · Code · + · Run · More),
// 0.8: no domain switch (every sheet takes every part), one library (Master / Custom / Imported), the Wire button on a
// hydraulic sheet, tapping a motor to start / stop it while running, the sheet list over all sheets, Run tabs, Properties (parts and sheet), full screen, edit mode,
// placing a part with a touch drag and the Place button, simulation pill, alarms, bottom sheets, Android back.
import { h, render } from 'preact';
import * as S from '@app/store';
import * as st from '@app/designer/state';
import * as Sim from '@app/designer/sim';
import { PhoneApp, view, editing, runTab, full, sheet } from '@app/mobile/Phone';
import * as E from '@app/designer/elec';
import * as MS from '@app/designer/motorstart';
import { sampleProject, setProject } from '@app/project';
import { primeValves } from '../node/compare';
import { useCore } from '@app/engine/coresim';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');

const fails: string[] = []; const check = (ok: any, m: string) => { if (!ok) fails.push(m); return !!ok; };
const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));
const btn = (root: Element, re: RegExp) => [...root.querySelectorAll('button')].find(b => re.test(((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim())) as HTMLButtonElement | undefined;
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 0.8 library: the groups inside a section start closed; tap the first one open
const openGroup = async (bs: Element | null) => { const ch = bs?.querySelector('.cathead[aria-expanded="false"]') as HTMLElement | null; if (ch) await click(ch); };
const click = async (b?: HTMLElement) => { b?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(); };
// jsdom has no pointer events, so Preact listens for 'PointerDown' there (a real browser uses 'pointerdown')
const PN: Record<string, string> = { pointerdown: 'PointerDown', pointermove: 'PointerMove', pointerup: 'PointerUp' };
function ptr(type: string, el: Element, x: number, y: number, id = 1) { const e: any = new window.MouseEvent('onpointerdown' in el ? type : PN[type], { bubbles: true, clientX: x, clientY: y, button: 0 }); Object.defineProperty(e, 'pointerType', { value: 'touch' }); Object.defineProperty(e, 'pointerId', { value: id }); el.dispatchEvent(e); }
export async function run(api: any, { appDir }: any) {
  primeValves(api);
  // 0.8: hydra-core is the only engine, so the test loads it like the app does
  { const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined); useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm'))); }
  const out: any = {}; const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
  (globalThis as any).devicePixelRatio = 1; // jsdom keeps it on window only
  const ctx2d: any = new Proxy({}, { get: (o: any, k) => k in o ? o[k] : () => { }, set: (o: any, k, v) => { o[k] = v; return true; } }); (window as any).HTMLCanvasElement.prototype.getContext = () => ctx2d; // no canvas drawing in jsdom
  (window as any).HYDRA_NATIVE = { platform: 'android', invoke: async () => null, version: 'test' };
  const root = document.getElementById('app')!;
  let err = ''; try { render(h(PhoneApp, {}), root); await tick(); } catch (e: any) { err = e.stack || String(e); }
  check(!err, 'phone app did not render: ' + err.slice(0, 300));
  out.home = /New project/.test(root.textContent!) && /Samples/.test(root.textContent!); check(out.home, 'home screen missing New project / Samples');
  check(document.documentElement.classList.contains('m-phone') && st.phone.value, 'phone flag not set');
  // open a sample: the circuit shows with the phone bars
  const p: any = sampleProject('s_basic_cyl'); await setProject(p, { dirty: false, sample: true }); await tick(80);
  out.nav = [...root.querySelectorAll('.m-nav button')].map(b => b.textContent); check(out.nav.length === 5, 'bottom navigation should have 5 buttons: ' + out.nav);
  check(root.querySelector('.hd.phone .dcanvas svg'), 'canvas not shown in phone layout');
  check(!root.querySelector('.hd.phone .dleft') && !root.querySelector('.dtoolbar'), 'desktop panels shown on the phone');
  check(root.querySelector('.m-bar .m-ttlb'), 'sheet title button missing'); out.noDomainSwitch = !root.querySelector('.m-dom') && !root.querySelector('[aria-label="Circuit type"]'); check(out.noDomainSwitch, 'the Hydraulic / Pneumatic / Electric switch is still shown'); check(root.querySelector('.m-ctl'), 'simulation pill missing');
  out.title = root.querySelector('.m-ttl b')?.textContent; check((out.title || '').length > 0, 'title bar does not show the sheet');
  S.settings.value = { ...S.settings.value, elecSolver: false } as any; // jsdom cannot load the hydra-core WASM that the electric simulation needs
  // simulation: Play, the status line says RUNNING, Stop
  await tick(300); S.settings.value = { ...S.settings.value, elecSolver: false } as any; // again: saved settings may load after the first change
  await click(btn(root, /^Run|Run$/)); for (let i = 0; i < 60 && !Sim.simView.value; i++) await tick(50); await tick(100); out.simOn = !!Sim.simView.value; check(out.simOn, 'Play did not start the simulation');
  out.status = root.querySelector('.m-stl')?.textContent; check(/RUNNING|PAUSED/.test(out.status || ''), 'status line not updated: ' + out.status);
  // the bottom bar: Circuit · Code · + · Run · More
  check(/Circuit/.test(out.nav[0]) && /Code/.test(out.nav[1]) && /Add/.test(out.nav[2]) && /Run/.test(out.nav[3]) && /More/.test(out.nav[4]), 'bottom bar order is not Circuit, Code, +, Run, More: ' + out.nav);
  // Run: Panel | Graphs | Alarms; each one's body must not be cut to the 26 px desktop .in box
  await click(btn(root.querySelector('.m-nav')!, /^Run/)); check(view.value === 'run', 'Run tab did not open');
  for (const [k, re] of [['panel', /EMERG|START/], ['graphs', /Signals|Graphs/], ['alarms', /Rule check/]] as const) {
    await click(btn(root.querySelector('.m-run .m-seg')!, new RegExp(k, 'i'))); await tick(); const ok = runTab.value === k && re.test(root.querySelector('.m-runbody')?.textContent || ''); out['run_' + k] = ok; check(ok, 'run tab ' + k + ' did not show');
  }
  out.cardBodiesNotDesktopIn = !root.querySelector('.m-card > .in'); check(out.cardBodiesNotDesktopIn, 'a phone card body still uses the desktop .in class (26 px high)');
  await click(btn(root.querySelector('.m-run .m-seg')!, /graphs/i)); await tick(200); out.graphTraces = Sim.traces.list.length; check(out.graphTraces > 0, 'Graphs did not plot anything while the simulation runs');
  // Code: program editor or the chooser to make one
  await click(btn(root.querySelector('.m-nav')!, /^Code/)); await tick(); out.code = view.value === 'code' && /PLC program|Blocks program|Structured Text|STOPPED|RUN/i.test(root.querySelector('.m-code')?.textContent || ''); check(out.code, 'Code tab did not show');
  // More: calculators and the part library at the top
  await click(btn(root.querySelector('.m-nav')!, /^More/)); await tick(); const mt = root.querySelector('.m-view.on.m-scroll')?.textContent || '';
  out.more = view.value === 'more' && /Calculator/.test(mt) && /Part library/.test(mt) && /Drawing sheet while working/.test(mt); check(out.more, 'More did not show Calculator / Part library / drawing sheet switch');
  await click(btn(root, /Part library/)); await tick(); await openGroup(root.querySelector('.m-bs.on')); out.librarySheet = root.querySelectorAll('.m-bs.on .part').length; check(out.librarySheet > 20, 'Part library sheet shows few parts: ' + out.librarySheet);
  { const bs = root.querySelector('.m-bs.on')!; out.libTitles = [...bs.querySelectorAll('.libtitle')].map(x => (x.textContent || '').trim()); out.libSections = [...bs.querySelectorAll('.libhead')].map(x => (x.textContent || '').replace(/\d+$/, '').trim());
    check(/Master library/.test(out.libTitles[0] || '') && /Custom library/.test(out.libTitles[1] || '') && /Imported library/.test(out.libTitles[2] || ''), 'library is not Master / Custom / Imported: ' + out.libTitles);
    check(['Hydraulic', 'Electric', 'Pneumatic'].every(k => out.libSections.some((x: string) => x.startsWith(k))), 'Master library sections Hydraulic / Electric / Pneumatic missing: ' + out.libSections);
    check(!bs.querySelector('.chips button[aria-pressed]') || ![...bs.querySelectorAll('.chips button')].some(b => /^(Hydraulic|Pneumatic|Electrical)$/.test((b.textContent || '').trim())), 'library still filters by domain'); }
  sheet.value = null; await tick();
  await click(btn(root, /Error log/)); await tick(); check(root.querySelector('.m-bs.on') && /No errors|Share log/.test(root.querySelector('.m-bs.on')!.textContent || ''), 'Error log did not open'); sheet.value = null; await tick();
  await click(btn(root.querySelector('.m-nav')!, /circuit/i));
  // Properties on the rail with nothing selected: the sheet's properties
  { const cs = S.tabs.value.find(t => t.id === S.activeTab.value); if (cs?.nodeId) st.setSel(S.project.value!.circuits[cs.nodeId].id, []); } await tick();
  await click(btn(root.querySelector('.m-rail')!, /^Properties$/)); await tick(); out.sheetProps = /Paper size|Canvas/.test(root.querySelector('.m-bs.on')?.textContent || ''); check(out.sheetProps, 'Properties with nothing selected did not show the sheet properties'); sheet.value = null; await tick();
  // phone: no drawing frame while working (exports still have it)
  out.noFrameOnPhone = !root.querySelector('.hd.phone .dframe'); check(out.noFrameOnPhone, 'drawing frame shown on the phone canvas');
  st.setPhoneSheet(true); await tick(); out.frameWhenAsked = !!root.querySelector('.hd.phone .dframe'); check(out.frameWhenAsked, 'Drawing sheet while working did not show the frame'); st.setPhoneSheet(false); await tick();
  // sheet list: every sheet (hydraulic and electric) is listed and opens on the Circuit tab, no switch needed
  { const tn = () => S.project.value!.nodes[S.tabs.value.find(t => t.id === S.activeTab.value)!.nodeId!]; const nodes = Object.values(S.project.value!.nodes).filter((n: any) => n.type === 'sheet') as any[];
    const en = nodes.find(n => n.sheetType === 'electric'), hn = nodes.find(n => n.sheetType !== 'electric');
    await click(btn(root.querySelector('.m-rail')!, /^Sheets$/)); await tick(); out.sheetList = [...root.querySelectorAll('.m-bs.on .m-li')].map(x => x.textContent || '');
    check(nodes.every(n => out.sheetList.some((x: string) => x.includes(n.name))), 'sheet list does not show every sheet: ' + out.sheetList);
    if (en) { await click(btn(root.querySelector('.m-bs.on')!, new RegExp(esc(en.name)))); await tick(80); out.elecSheet = tn().sheetType === 'electric' && !!root.querySelector('.hd.phone .dcanvas svg'); check(out.elecSheet, 'the electric sheet did not open from the sheet list'); }
    sheet.value = 'sheets'; await tick(); await click(btn(root.querySelector('.m-bs.on')!, new RegExp(esc(hn.name)))); await tick(); await tick(80); check(tn().sheetType !== 'electric' && root.querySelector('.hd.phone .dcanvas svg'), 'the hydraulic sheet did not open from the sheet list'); sheet.value = null; await tick(); }
  // v3: the sim pill's scope chip opens What runs; Machine map & tags opens from More
  await click(root.querySelector('.m-ctl .m-scope') as HTMLElement); await tick(); out.runOpts = /This sheet only/.test(root.querySelector('.m-bs.on')?.textContent || '') && /Whole machine/.test(root.querySelector('.m-bs.on')?.textContent || ''); check(out.runOpts, 'scope chip did not open the run options'); sheet.value = null; await tick();
  sheet.value = 'machine'; await tick(); out.machineMap = /Machine tags/.test(root.querySelector('.m-bs.on')?.textContent || '') && root.querySelectorAll('.m-bs.on .m-li').length > 0; check(out.machineMap, 'Machine map did not list sheets and tags'); sheet.value = null; await tick();
  // full screen hides the bars; back leaves it
  await click(btn(root.querySelector('.m-bar')!, /Full screen/)); await tick(); out.full = full.value && !!root.querySelector('.m-app.full') && !!root.querySelector('.m-fsx'); check(out.full, 'Full screen did not turn on');
  window.dispatchEvent(new window.Event('hydra:back', { cancelable: true })); await tick(); check(!full.value, 'back did not leave full screen');
  // edit mode stops the simulation and shows the edit bar
  await click(btn(root, /Edit circuit/)); await tick(); out.editing = editing.value && !Sim.simView.value; check(out.editing, 'Edit did not stop the simulation / enter editing');
  check(root.querySelector('.m-app.editing .m-ebar'), 'edit bar missing');
  // 0.8: a hydraulic sheet has a Wire button beside Line (electric parts sit on the same sheet)
  { const wb = btn(root.querySelector('.m-ebar')!, /^Wire$/); out.wireButton = !!wb && !!btn(root.querySelector('.m-ebar')!, /^Line$/); check(out.wireButton, 'Wire button missing on the hydraulic sheet edit bar');
    await click(wb); await tick(); out.wireTool = st.tool.value; check(st.tool.value === 'wire' && /Draw a wire/.test(root.querySelector('.m-pbar')?.textContent || ''), 'Wire button did not start a wire: ' + st.tool.value);
    st.D.value?.setTool('select' as any); await tick(); }
  // Add part sheet lists parts; picking one starts placing and closes the sheet
  await click(btn(root, /Add part/)); await tick(); await openGroup(root.querySelector('.m-bs.on')); const tile = root.querySelector('.m-bs.on .part') as HTMLElement | null; out.partsInSheet = root.querySelectorAll('.m-bs.on .part').length; check(out.partsInSheet > 20, 'Add part sheet shows few parts: ' + out.partsInSheet);
  await click(tile!); await tick(); check(st.placing.value && !root.querySelector('.m-bs.on'), 'picking a part did not start placing');
  check(root.querySelector('.m-pbar'), 'placement bar missing');
  // touch drag positions the ghost; Place puts the part down
  const shId = S.project.value!.nodes[S.tabs.value.find(t => t.id === S.activeTab.value)!.nodeId!].id; const n0 = S.project.value!.circuits[shId].components.length;
  const svg = root.querySelector('.hd.phone .dcanvas svg')!; ptr('pointerdown', svg, 400, 300); ptr('pointermove', svg, 420, 320); ptr('pointerup', svg, 420, 320); await tick();
  out.ghost = st.ghostOn.value; check(out.ghost, 'touch did not show the ghost'); check(S.project.value!.circuits[shId].components.length === n0, 'a touch placed the part without Place');
  await click(btn(root, /^Place$/)); await tick(); out.placed = S.project.value!.circuits[shId].components.length - n0; check(out.placed === 1, 'Place did not add the part: ' + out.placed);
  // selection card + details sheet
  const last = S.project.value!.circuits[shId].components.at(-1)!; st.setSel(shId, [last.id]); await tick();
  check(root.querySelector('.m-selcard'), 'selection card missing'); await click(btn(root.querySelector('.m-selcard')!, /^Properties$/)); await tick(); out.details = !!root.querySelector('.m-bs.on .m-props'); check(out.details, 'Properties sheet did not open');
  // Android back closes the sheet, then leaves editing
  window.dispatchEvent(new window.Event('hydra:back', { cancelable: true })); await tick(); check(!root.querySelector('.m-bs.on'), 'back did not close the sheet');
  st.setSel(shId, []); window.dispatchEvent(new window.Event('hydra:back', { cancelable: true })); await tick(); check(!editing.value, 'back did not leave editing');
  // long press on a part opens its menu (rotate, mirror, copy, delete …)
  const hitEl = root.querySelector(`[data-hit="c:${last.id}"]`); out.longPressTarget = !!hitEl;
  if (hitEl) { // not editing: a finger on a part pans the view and never moves or edits the part
    const c0 = JSON.stringify(S.project.value!.circuits[shId].components.at(-1)); ptr('pointerdown', hitEl, 410, 310, 4); await tick(650); out.viewLongPressMenu = /Rotate 90/.test(document.body.textContent || ''); ptr('pointermove', svg, 470, 350, 4); ptr('pointerup', svg, 470, 350, 4); await tick();
    out.viewDragKeptPart = JSON.stringify(S.project.value!.circuits[shId].components.at(-1)) === c0; check(!out.viewLongPressMenu, 'long press opened the edit menu while not editing'); check(out.viewDragKeptPart, 'a finger drag moved a part while not editing');
    await click(btn(root, /Edit circuit/)); await tick(); }
  if (check(hitEl, 'placed part has no hit element')) { ptr('pointerdown', hitEl!, 410, 310, 3); await tick(650); out.longPressMenu = /Rotate 90/.test(document.body.textContent || ''); ptr('pointerup', hitEl!, 410, 310, 3); check(out.longPressMenu, 'long press did not open the part menu'); document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await tick(); }
  // two-finger pinch zooms
  const v0 = { ...(st.views.get(shId) || { z: 2 }) }; ptr('pointerdown', svg, 100, 100, 7); ptr('pointerdown', svg, 200, 100, 8); ptr('pointermove', svg, 300, 100, 8); ptr('pointerup', svg, 300, 100, 8); ptr('pointerup', svg, 100, 100, 7); await tick();
  out.zoom = [v0.z, st.views.get(shId)?.z]; check((st.views.get(shId)?.z || 0) > (v0.z || 0) * 1.5, 'pinch did not zoom: ' + out.zoom);
  // 0.8: a motor drawn on the hydraulic sheet (no electric sheet) starts and stops with a tap while the circuit runs
  { await click(btn(root, /^Done$/)); await tick(); const p2: any = sampleProject('s_basic_cyl'); E.elecSheets(p2).forEach((sh: any) => { delete p2.circuits[sh.id]; Object.values(p2.nodes).forEach((x: any) => { x.children = (x.children || []).filter((c: string) => c !== sh.id); }); delete p2.nodes[sh.id]; });
    await setProject(p2, { dirty: false, sample: true }); await tick(120); editing.value = false; view.value = 'circuit'; await tick();
    const h2 = E.fluidSheets(S.project.value)[0]; const m = h2.components.find((c: any) => c.tag === '1M1')!;
    await click(btn(root, /^Run|Run$/)); for (let i = 0; i < 60 && !Sim.simView.value; i++) await tick(50); await tick(100);
    const s0 = MS.motorState(m); const hm = () => root.querySelector(`[data-hit="c:${m.id}"]`)!; const svg2 = root.querySelector('.hd.phone .dcanvas svg')!;
    const tap = async (id: number) => { ptr('pointerdown', hm(), 300, 200, id); ptr('pointerup', svg2, 300, 200, id); await tick(60); };
    out.motorHit = !!root.querySelector(`[data-hit="c:${m.id}"]`);
    if (check(out.motorHit && s0, 'motor 1M1 not shown / not running: ' + JSON.stringify(s0))) { await tap(11); const s1 = MS.motorState(m); await tap(12); const s2 = MS.motorState(m);
      out.motorTap = [s0!.on, s1?.on, s2?.on]; check(s0!.on && s1 && !s1.on && s2?.on, 'tapping the motor did not stop / start it: ' + out.motorTap);
      out.motorLiveCard = (() => { view.value = 'run'; runTab.value = 'panel'; return true; })(); await tick(80); const lc = root.querySelector('.m-lrow.m-motor'); check(lc && /Stop|Start/.test(lc.textContent || ''), 'Run › Live card has no motor Start / Stop row'); view.value = 'circuit'; await tick(); }
    st.D.value?.simStop(); await tick(); }
  render(null, root); console.error = oe;
  out.consoleErrors = errs.slice(0, 10); check(!errs.some(e => /Error|TypeError/.test(e)), 'console errors: ' + errs.slice(0, 3).join(' | '));
  out.failures = fails; out.failed = fails.length > 0; out.summary = { failures: fails, placed: out.placed, zoom: out.zoom };
  return out;
}
