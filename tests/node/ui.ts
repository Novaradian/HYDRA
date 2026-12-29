// Smoke test of the new screens rendered in jsdom (no browser): Part Libraries dialog, Components panel with
// library parts, and the operator picker on a placed library valve (changing an operator changes the part).
import { h, render } from 'preact';
import * as S from '@app/store';
import * as st from '@app/designer/state';
import { ModalHost } from '@app/ui/dialogs';
import { ComponentsPanel } from '@app/ui/panels';
import { HydDesigner } from '@app/designer/Designer';
import { sampleProject } from '@app/project';
import { geomOf } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { initPacks, packItems } from '@app/library/packs';
import { kvSet } from '@app/db';
import { primeValves } from './compare';

const fails: string[] = []; const check = (ok: any, m: string) => { if (!ok) fails.push(m); return !!ok; };
const tick = () => new Promise(r => setTimeout(r, 30));
export async function run(api: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks();
  const out: any = {}; const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
  const root = document.createElement('div'); document.body.appendChild(root);
  // Part Libraries dialog
  S.modal.value = { name: 'packs' }; render(h(ModalHost, {}), root); await tick();
  out.packsDialog = root.textContent!.slice(0, 300); check(/Part Libraries/.test(root.textContent!) && /HYDRA hydraulic library/.test(root.textContent!), 'Part Libraries dialog does not list the built-in library');
  S.modal.value = null; render(null, root);
  // Components panel lists library parts
  render(h(ComponentsPanel, {}), root); await tick();
  const txt = root.textContent!; out.componentsHasLibrary = /Directional valves \(library\)/.test(txt); check(out.componentsHasLibrary, 'Components panel has no library category');
  render(null, root);
  // Designer: select a placed library valve, the operator picker shows, a change swaps the part
  const p: any = sampleProject('s_basic_cyl'); const n: any = Object.values(p.nodes).find((x: any) => x.type === 'sheet' && x.sheetType === 'hydraulic'); const sh = p.circuits[n.id];
  const lv: any = packItems.value.find((x: any) => x.libValve && /4\/3/.test(x.libValve.def.matrix)); const v = sh.components.find((c: any) => c.ref === 'std:v_43_closed');
  v.ref = 'std:' + lv.id; v.values = { ...defaults(geomOf(v.ref)) };
  S.project.value = p; st.sel.value = { sheet: sh.id, ids: [v.id] };
  let err = ''; try { render(h(HydDesigner, { tab: { id: 't1', title: 'x', kind: 'designer', nodeId: n.id } as any }), root); await tick(); await tick(); } catch (e: any) { err = e.stack || e.message; }
  out.designerError = err; check(!err, 'Designer did not render: ' + err.slice(0, 300));
  const t = root.textContent || ''; out.hasOps = /Side a \(left\)/.test(t) && /Side b \(right\)/.test(t); check(out.hasOps, 'operator picker not shown for a library valve');
  const sel = [...root.querySelectorAll('select')].find(s => [...s.querySelectorAll('option')].some(o => o.value === 'pilot')) as HTMLSelectElement | undefined;
  if (check(sel, 'no operator select found')) {
    sel!.value = 'pilot'; sel!.dispatchEvent(new window.Event('change', { bubbles: true })); await tick();
    const nv = S.project.value!.circuits[sh.id].components.find((c: any) => c.id === v.id)!; out.newRef = nv.ref; check(nv.ref.includes('~') && nv.ref.includes('pilot'), 'changing an operator did not change the part: ' + nv.ref);
    const g: any = geomOf(nv.ref); out.newPorts = g.ports.map((q: any) => q.key); check(['A', 'B', 'P', 'T'].every(k => out.newPorts.includes(k)), 'variant lost its ports');
    const kept = S.project.value!.circuits[sh.id].pipes.filter((pp: any) => pp.a?.c === v.id || pp.b?.c === v.id).length; out.pipesKept = kept; check(kept === 4, `lines to the valve after the change: ${kept}`);
  }
  render(null, root); console.error = oe;
  out.consoleErrors = errs.slice(0, 10); check(!errs.some(e => /Error|TypeError/.test(e)), 'console errors: ' + errs.slice(0, 3).join(' | '));
  out.failures = fails; out.failed = fails.length > 0; out.summary = { failures: fails.length, hasOps: out.hasOps, newRef: out.newRef };
  return out;
}
