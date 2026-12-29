// Checks for the 0.8.2 fix list (errors found in the 0.8.1 Android APK), in jsdom (no browser, no phone):
//  1  bottom-sheet header no longer covers the sheet (CSS rule order / specificity)
//  4  recovery copy offered on the phone (the startup check and More › Project › Recover unsaved work)
//  5  recovery copy written at once when the app goes to the background (visibilitychange hidden, hydra:pause)
//  6  white text on blue (.primary) buttons in the phone app
//  7  calculator card has its own class and is a block, the home banner stays flex
//  8  a filter without bypass shows unsigned flow / Δp and its clog alarm works either way round
//  9  a file handed over by another app: HYDRA project opens, anything else gets a plain message
// 10  tap / double-tap / long-press wording on the phone, click wording kept on the desktop
//  3  library valve ids renamed (hyv_…): a saved project with an older id of the same symbol opens with the new id
// jsdom computes the cascade but not layout, so 1, 6 and 7 are checked as computed styles, not as pixels.
// Run: node tests/node/run.mjs app tests/mobile/fixes_082.ts out.json
import { h, render } from 'preact';
import * as S from '@app/store';
import * as Sim from '@app/designer/sim';
import * as Run from '@app/engine/run';
import { PhoneApp, view } from '@app/mobile/Phone';
import * as Pj from '@app/project';
import { recoveryT } from '@app/db';
import { t, setTouchWords, touchText } from '@app/i18n';
import { primeValves } from '../node/compare';
import { useCore } from '@app/engine/coresim';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const JSZipMod = await import('jszip'); const JSZip: any = (JSZipMod as any).default || JSZipMod;

const fails: string[] = []; const check = (ok: any, m: string) => { if (!ok) fails.push(m); return !!ok; };
const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));
const btn = (root: Element, re: RegExp) => [...root.querySelectorAll('button')].find(b => re.test(((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim())) as HTMLButtonElement | undefined;
const click = async (b?: HTMLElement) => { b?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(); };
const lastToast = () => S.toasts.value[S.toasts.value.length - 1]?.text || '';

export async function run(api: any, { appDir }: any) {
  primeValves(api);
  { const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined); useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm'))); }
  const out: any = {}; const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
  (globalThis as any).devicePixelRatio = 1;
  const ctx2d: any = new Proxy({}, { get: (o: any, k) => k in o ? o[k] : () => { }, set: (o: any, k, v) => { o[k] = v; return true; } }); (window as any).HTMLCanvasElement.prototype.getContext = () => ctx2d;

  // ---------- 10: wording ----------
  setTouchWords(false); out.desktopWord = t('Click a valve box to switch it · it stays until you click another');
  check(out.desktopWord === 'Click a valve box to switch it · it stays until you click another', 'desktop wording changed: ' + out.desktopWord);
  setTouchWords(true); out.phoneWord = t('Click a valve box to switch it · it stays until you click another');
  check(out.phoneWord === 'Tap a valve box to switch it · it stays until you tap another', 'phone wording: ' + out.phoneWord);
  const cases: [string, string][] = [['stopped · click to start', 'stopped · tap to start'], ['tripped · click', 'tripped · tap'], ['stalled · click', 'stalled · tap'],
    ['Right-click a part', 'Long-press a part'], ['right-clicking', 'long-pressing'], ['Double-click empty space', 'Double-tap empty space'], ['double-clicked', 'double-tapped'],
    ['Clicking it', 'Tapping it'], ['two clicks', 'two taps'], ['Shift-click to add', 'Shift-click to add'], ['Clicked', 'Tapped'], ['quickly', 'quickly']];
  out.words = cases.map(([a, want]) => { const got = touchText(a); check(got === want, `wording "${a}" -> "${got}", want "${want}"`); return got; });

  // ---------- phone app ----------
  (window as any).HYDRA_NATIVE = { platform: 'android', invoke: async () => null, version: 'test' };
  const root = document.getElementById('app')!;
  render(h(PhoneApp, {}), root); await tick();
  Pj.startAutosave(); // hooks visibilitychange / hydra:pause (main.tsx calls it at startup)

  // ---------- 1, 6, 7: CSS (computed styles from the shipped stylesheets) ----------
  for (const f of ['styles.css', 'mobile/mobile.css']) { const el = document.createElement('style'); el.textContent = fs.readFileSync(appDir + '/src/' + f, 'utf8'); document.head.appendChild(el); }
  await tick();
  const bsHd = root.querySelector('.m-bs .hd') as HTMLElement | null; check(bsHd, 'bottom sheet header not found');
  if (bsHd) { const cs = getComputedStyle(bsHd); out.bsHeader = { position: cs.position, display: cs.display }; check(cs.position === 'static', 'fix 1: .m-bs .hd is still position ' + cs.position); check(cs.display === 'flex', 'fix 1: .m-bs .hd display ' + cs.display); }
  { const d = document.createElement('div'); d.className = 'hd'; document.body.appendChild(d); out.desktopHd = getComputedStyle(d).position; check(out.desktopHd === 'absolute', 'desktop .hd should stay absolute: ' + out.desktopHd); d.remove(); }

  // open a sample
  const p: any = Pj.sampleProject('s_basic_cyl'); await Pj.setProject(p, { dirty: false, sample: true }); await tick(80);
  await click(btn(root.querySelector('.m-nav')!, /^More/)); await tick();
  const calc = root.querySelector('.m-hero.m-calc') as HTMLElement | null; out.calcCard = !!calc; check(calc, 'fix 7: calculator card has no m-calc class');
  if (calc) { out.calcDisplay = getComputedStyle(calc).display; check(out.calcDisplay === 'block', 'fix 7: calculator card display ' + out.calcDisplay); }
  out.recoverRow = !!btn(root, /Recover unsaved work/); check(out.recoverRow, 'fix 4: More › Project has no Recover unsaved work');

  // ---------- 5: background save ----------
  const marker = 'Recovered after a crash'; S.project.value = { ...S.project.value!, manifest: { ...S.project.value!.manifest, name: marker } } as any; S.dirty.value = true;
  S.stashActive(); S.docs.value = S.docs.value.map(d => d.key === S.activeDoc.value ? { ...d, dirty: true } : d);
  await recoveryT.clear();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new window.Event('visibilitychange'));
  for (let i = 0; i < 40 && !(await recoveryT.all()).length; i++) await tick(25);
  out.copyOnHidden = (await recoveryT.all()).map(r => r.name); check(out.copyOnHidden.length === 1 && out.copyOnHidden[0] === marker, 'fix 5: no recovery copy when the app went to the background: ' + out.copyOnHidden);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  await recoveryT.clear(); window.dispatchEvent(new window.Event('hydra:pause'));
  for (let i = 0; i < 40 && !(await recoveryT.all()).length; i++) await tick(25);
  out.copyOnPause = (await recoveryT.all()).length; check(out.copyOnPause === 1, 'fix 5: no recovery copy on the native pause event: ' + out.copyOnPause);

  // ---------- 4: recovery offered (what main.tsx runs at phone startup), Recover brings the copy back ----------
  // the work after the copy is "lost" (as if Android closed the app): the open project goes back to another name
  S.project.value = { ...S.project.value!, manifest: { ...S.project.value!.manifest, name: 'Lost edit' } } as any; S.stashActive();
  out.count = await Pj.recoveryCount(); check(out.count === 1, 'fix 4: recoveryCount ' + out.count);
  const pr = Pj.checkRecovery(); await tick(80);
  out.prompt = S.modal.value?.props?.title; check(out.prompt === 'Recover unsaved work?', 'fix 4: recovery prompt not shown: ' + out.prompt);
  const recBtn = btn(document.body, /^Recover$/); out.recoverBtn = !!recBtn; check(recBtn, 'fix 4: Recover button not in the prompt');
  if (recBtn) { out.primaryColor = getComputedStyle(recBtn).color; out.primaryHasClass = recBtn.classList.contains('primary'); check(out.primaryHasClass && out.primaryColor === 'rgb(255, 255, 255)', 'fix 6: primary button text is ' + out.primaryColor); }
  await click(recBtn); await pr; await tick(80);
  out.recovered = S.project.value?.manifest.name; check(out.recovered === marker, 'fix 4: Recover did not bring the copy back: ' + out.recovered);

  // ---------- 8: filter readout ----------
  const flt = S.project.value && Object.values(S.project.value.circuits).flatMap((c: any) => c.components || []).find((c: any) => c.tag === '1Z3');
  check(flt, '1Z3 not found in the sample');
  S.settings.value = { ...S.settings.value, elecSolver: false } as any; await tick(200); S.settings.value = { ...S.settings.value, elecSolver: false } as any;
  await click(btn(root.querySelector('.m-nav')!, /^Circuit/));
  const play = btn(root, /^Run|Run$/); await click(play); for (let i = 0; i < 60 && !Sim.simView.value; i++) await tick(50);
  check(Sim.simView.value, 'fix 8: simulation did not start');
  const valve = Run.SIM?.els.find((e: any) => e.kind === 'valve' && e.tag === '1V1') as any; const fe = Run.SIM?.els.find((e: any) => e.tag === '1Z3') as any;
  const reads: string[] = []; const raw: number[] = [];
  for (const box of [0, 2]) { if (!valve) break; Run.simClickValve(valve.key, box); for (let i = 0; i < 25; i++) { await tick(40); if (fe?.read) { reads.push(fe.read(Run.SIM).text); raw.push(fe.state.q); } } }
  out.filterReads = [...new Set(reads)].slice(-6); out.rawSigns = { neg: raw.filter(x => x < -1e-9).length, pos: raw.filter(x => x > 1e-9).length };
  check(reads.length && reads.every(r => !/-\d/.test(r)), 'fix 8: filter shows a negative value: ' + out.filterReads);
  // the clog alarm on |Δp|: put a negative Δp above the limit on the readout of a filter without bypass
  if (fe) { const q0 = fe.state.q, dp0 = fe.state.dp; fe.state.dp = -50e5; fe.state.q = -2e-4; const r = fe.read(Run.SIM); out.clogNeg = r.text; check(/clogged!/.test(r.text) && r.on && !/-\d/.test(r.text), 'fix 8: clog alarm with negative Δp: ' + r.text); fe.state.q = q0; fe.state.dp = dp0; }
  st_stop(); await tick(60);

  // ---------- 9: files from other apps ----------
  const before = S.docs.value.length;
  out.binary = await Pj.openSharedFile(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer, 'Shared project.hydra'); out.binaryMsg = lastToast();
  check(out.binary === false && out.binaryMsg === Pj.NOT_HYDRA_MSG, 'fix 9: random bytes: ' + out.binaryMsg);
  const z = new JSZip(); z.file('readme.txt', 'hello'); const notProj = await z.generateAsync({ type: 'arraybuffer' });
  out.zip = await Pj.openSharedFile(notProj, 'IMG-2026.zip'); out.zipMsg = lastToast(); check(out.zip === false && out.zipMsg === Pj.NOT_HYDRA_MSG, 'fix 9: zip that is not a project: ' + out.zipMsg);
  const good = await Pj.toZip(Pj.sampleProject('s_basic_cyl') as any); out.good = await Pj.openSharedFile(await good.arrayBuffer(), 'Shared project.hydra'); await tick(80);
  out.opened = S.docs.value.length; check(out.good === true && out.opened === before + 1, 'fix 9: a .hydra file from another app did not open: ' + out.opened + ' / ' + lastToast());
  // ---------- 3: renamed library valve ids ----------
  { const OLD = (globalThis as any).process.env.OLD_PREFIX || 'old'; const oldId = OLD + '_V11.5.1_22_01'; // the loader maps any <letters>_<symbol no.> of a library valve
    const sp: any = Pj.sampleProject('s_basic_cyl'); const sh: any = Object.values(sp.circuits)[0];
    sh.components.push({ ...sh.components[0], id: 'libv', ref: 'std:e_V11_5_1_22_01', tag: '1V9', x: (sh.components[0].x || 0) + 60, values: { ...(sh.components[0].values || {}), note: oldId } });
    sp.library = [{ item_id: 'valve_copy', type: 'valve', name: 'copy', definition: { schema: 'hydra.valve/1', id: oldId, name: 'copy' } }];
    const { p: back }: any = await Pj.fromZip(await Pj.toZip(sp));
    const c = (Object.values(back.circuits)[0] as any).components.find((x: any) => x.id === 'libv');
    out.oldIdIn = oldId; out.oldIdOut = [c?.values?.note, back.library[0]?.definition?.id];
    check(out.oldIdOut.every((x: string) => x === 'hyv_V11.5.1_22_01'), 'fix 3: old valve id not mapped: ' + out.oldIdOut);
    const g = (await import('@app/designer/geom')).geomOf('std:e_V11_5_1_22_01'); out.libValveGeom = g?.kind + ' ' + (g as any)?.valve?.id;
    check((g as any)?.valve?.id === 'hyv_V11.5.1_22_01' && g?.kind !== 'missing', 'fix 3: library valve does not resolve: ' + out.libValveGeom);
    check(Pj.valveIdMap('e_V11_5_1_22_01') === 'e_V11_5_1_22_01' && Pj.valveIdMap('hyv_V11.5.1_22_01') === 'hyv_V11.5.1_22_01', 'fix 3: map changed an id it should keep'); }
  void view;

  console.error = oe;
  out.consoleErrors = errs.filter(e => !/Not implemented|Could not parse CSS|wasm|getContext/i.test(e)).slice(0, 5);
  return { summary: { checks: fails.length ? 'FAILED' : 'all passed', fails }, failed: fails.length > 0, out };
  function st_stop() { try { Run.simStop(); } catch { } }
}
