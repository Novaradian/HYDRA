// 0.8 (Dec 28, "keep master library in which three distinguished hydraulic, electric, pneumatic … below it custom library …
// below it imported library"; "dont have to add toggle button of hydraulic/electric/pneumatic"): the Designer's library
// panel is the same on every sheet and the top bar has no domain switch.
//  L1 on a hydraulic, a pneumatic and an electric sheet: Master library (Hydraulic, Electric, Pneumatic), Custom library,
//     Imported library, in that order
//  L2 search looks through all three domains (and custom / imported parts)
//  L3 an electric part placed on a hydraulic sheet gets an IEC tag and no "place it on an electric sheet" warning
//  L4 a custom part shows under Custom library, an imported library's parts under Imported library (not in Master)
//  L5 no Hydraulic / Pneumatic / Electrical switch and no PLC button in the top bar; the Designer toolbar's PLC button opens the PLC program
import { h, render } from 'preact';
import * as S from '@app/store';
import * as st from '@app/designer/state';
import { HydDesigner } from '@app/designer/Designer';
import { Toolbar } from '@app/ui/shell';
import { sampleProject } from '@app/project';
import { duplicateStdToCustom } from '@app/actions';
import { importLibrary } from '@app/library/packs';
import { ruleCheck } from '@app/designer/model';
import JSZip from 'jszip';
import { primeValves } from './compare';

const fs = (globalThis as any).process.getBuiltinModule('node:fs'); const path = (globalThis as any).process.getBuiltinModule('node:path');
const tick = () => new Promise(r => setTimeout(r, 30));
export async function run(api: any, { appDir }: any) {
  primeValves(api);
  const R: any[] = []; const check = (name: string, ok: any, info: any = '') => { R.push({ name, ok: !!ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 600) }); return !!ok; };
  const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
  const p: any = sampleProject('s_basic_cyl'); S.project.value = p; S.readOnly.value = false; S.resetHistory(); S.tabs.value = [{ id: 'home', title: 'Home', kind: 'home' } as any]; S.activeTab.value = 'home';
  const hydId = Object.values(p.circuits).find((c: any) => c.type === 'hydraulic')!.id as string;
  const pnId = S.addNode('sheet', p.nodes[hydId]?.parent || null, 'pneumatic')!; const elId = Object.values(S.project.value!.circuits).find((c: any) => c.type === 'electric')!.id as string;
  let root = document.createElement('div'); document.body.appendChild(root);
  const show = async (id: string, kind: string) => { render(h(HydDesigner, { tab: { id: 'tab_' + id, title: 'x', kind: 'designer', designer: kind, nodeId: id } as any }), root); await tick(); await tick(); };
  const order = () => [...root.querySelectorAll('.scroll.lib [data-lib]')].map(e => (e as HTMLElement).dataset.lib);
  const secs = () => [...root.querySelectorAll('.scroll.lib [data-libsec]')].map(e => (e as HTMLElement).dataset.libsec);
  // L1
  for (const [id, kind, nm] of [[hydId, 'hydraulic', 'hydraulic'], [pnId, 'hydraulic', 'pneumatic'], [elId, 'electric', 'electric']] as const) {
    await show(id, kind); const o = order(), s = secs();
    check(`L1 ${nm} sheet: Master library (Hydraulic, Electric, Pneumatic), then Custom library, then Imported library`, o.join() === 'master,custom,imported' && s.join() === 'M:hydraulic,M:electrical,M:pneumatic', { o, s }); }
  // L2: search on the hydraulic sheet
  await show(hydId, 'hydraulic'); const inp = root.querySelector('.dleft .searchin input') as HTMLInputElement;
  const search = async (q: string) => { inp.value = q; inp.dispatchEvent(new Event('input', { bubbles: true })); await tick(); await tick();
    const got: Record<string, number> = {}; root.querySelectorAll('.scroll.lib [data-libsec]').forEach(e => { got[(e as HTMLElement).dataset.libsec!] = e.querySelectorAll('.part').length; }); return got; };
  const coil = await search('coil'), cyl = await search('cylinder'), comp = await search('compressor'), valve = await search('valve');
  check('L2 search on a hydraulic sheet finds electric parts (coil), hydraulic parts (cylinder) and pneumatic parts (compressor)', coil['M:electrical'] > 0 && cyl['M:hydraulic'] > 0 && comp['M:pneumatic'] > 0, { coil, cyl, comp });
  check('L2 one search ("valve") shows parts of all three Master sections', valve['M:hydraulic'] > 0 && valve['M:electrical'] > 0 && valve['M:pneumatic'] > 0, valve);
  await search('');
  // L3
  const cid = st.addPart(hydId, 'std:e_coil', 330, 60); const c = (S.project.value!.circuits[hydId] as any).components.find((x: any) => x.id === cid);
  const iss = ruleCheck(S.project.value!.circuits[hydId] as any, S.project.value).filter(i => /electric(al)? (part|sheet)/.test(i.text) && (i.level === 'warn' || i.level === 'err'));
  check('L3 an electric part (relay coil) placed on the hydraulic sheet: IEC tag, no "place it on an electric sheet" warning', !!c && /^\dK\d+$/.test(c.tag) && !iss.length, { tag: c?.tag, iss: iss.map(i => i.text) });
  // L4: custom and imported parts
  const n0 = S.customLib.value.length; const rec: any = duplicateStdToCustom('h_tank'); if (rec && S.customLib.value.length === n0) S.customLib.value = [...S.customLib.value, rec];
  const smp = path.join(appDir, '..', 'library', 'samples', 'electric'); const z = new JSZip(); z.file('manifest.json', fs.readFileSync(path.join(smp, 'manifest.json'), 'utf8')); z.file('library.json', fs.readFileSync(path.join(smp, 'library.json'), 'utf8'));
  const rep = await importLibrary(await z.generateAsync({ type: 'uint8array' }) as any);
  await show(elId, 'electric'); await tick();
  const blk = (k: string) => root.querySelector(`.scroll.lib [data-lib="${k}"]`) as HTMLElement;
  const open = async (k: string) => { blk(k).querySelectorAll('.cathead[aria-expanded="false"]').forEach(b => (b as HTMLElement).click()); await tick(); await tick(); };
  await open('custom'); await open('imported');
  const custN = blk('custom').querySelectorAll('.part').length, impN = blk('imported').querySelectorAll('.part').length;
  const impNames = [...blk('imported').querySelectorAll('.pname')].map(e => e.textContent); await open('master');
  const inMaster = [...blk('master').querySelectorAll('.pname')].filter(e => impNames.includes(e.textContent)).length;
  check('L4 a custom part shows under Custom library; an imported library\'s parts under Imported library, not in Master', custN >= 1 && rep.ok && impN === rep.added && inMaster === 0, { custN, impN, added: rep.added, ok: rep.ok, inMaster, errs: rep.errors });
  // L5: top bar (the designer stays mounted: unmounting it with signal updates queued trips preact under jsdom)
  const tb = document.createElement('div'); document.body.appendChild(tb); render(h(Toolbar, {}), tb); await tick();
  const txt = tb.textContent || ''; const seg = tb.querySelector('[role=radiogroup], .seg');
  const plcTop = [...tb.querySelectorAll('button')].some(b => /PLC/.test(b.textContent || ''));
  const plc = [...root.querySelectorAll('.dtoolbar button')].find(b => /^PLC$/.test((b.textContent || '').trim())) as HTMLButtonElement | undefined;
  plc?.click(); await tick(); await tick(); const at = S.tabs.value.find(x => x.id === S.activeTab.value); const n = at?.nodeId ? S.project.value!.nodes[at.nodeId] : null;
  check('L5 no Hydraulic / Pneumatic / Electrical switch and no PLC button in the top bar; the Designer toolbar PLC button opens the PLC program', !/Hydraulic|Pneumatic|Electrical/.test(txt) && !seg && !plcTop && !!plc && (n?.type === 'program' || at?.designer === 'logic'), { txt: txt.slice(-120), seg: !!seg, plcTop, plc: !!plc, at: at?.id, type: n?.type });
  console.error = oe;
  check('no console errors', !errs.length, errs.slice(0, 3));
  const failed = R.filter(x => !x.ok).length; return { summary: { checks: R.length, failed }, rows: R, failed };
}
