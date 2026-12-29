// 0.8: (Dec 28) no Hydraulic / Pneumatic / Electrical switch any more; the PLC button opens the active program;
// the Machine tags table on an electric sheet shows + / − / rename and the Program column.
import { h, render } from 'preact';
import * as S from '@app/store';
import * as st from '@app/designer/state';
import { switchWorkspace, syncWorkspace } from '@app/actions';
import { COMMANDS } from '@app/commands';
import { buildMachine } from '@app/machines';
import { HydDesigner } from '@app/designer/Designer';
import { primeValves } from '../node/compare';

const tick = () => new Promise(r => setTimeout(r, 30));
export async function run(api: any) {
  primeValves(api);
  const R: any[] = []; const check = (name: string, ok: any, info: any = '') => R.push({ name, ok: !!ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 600) });
  const p: any = buildMachine('m01_press'); S.project.value = p; S.readOnly.value = false; S.resetHistory(); S.tabs.value = []; S.activeTab.value = 'home';
  const front = () => { const t = S.tabs.value.find(x => x.id === S.activeTab.value); const n = t?.nodeId ? S.project.value!.nodes[t.nodeId] : null; return { tab: t?.id, type: n?.type, sheetType: (n as any)?.sheetType, name: n?.name }; };
  // 0.8 (Dec 28): no Hydraulic / Pneumatic / Electrical switch any more (every sheet takes every part); PLC is code and keeps its command
  const ws = (COMMANDS as any[]).filter(c => /^ws\./.test(c.id)).map(c => c.id);
  check('commands: no Hydraulic / Pneumatic / Electrical workspace commands; "Open PLC program" kept', ws.join() === 'ws.plc', ws);
  const nSheets = Object.values(S.project.value!.nodes).filter((n: any) => n.type === 'sheet').length;
  switchWorkspace('plc'); check('PLC opens the active program', front().type === 'program', front());
  check('no sheet was added', Object.values(S.project.value!.nodes).filter((n: any) => n.type === 'sheet').length === nSheets);
  const el = S.tabs.value.find(t => t.nodeId && (S.project.value!.nodes[t.nodeId] as any)?.sheetType === 'electric') || (() => { const id = Object.values(S.project.value!.nodes).find((n: any) => n.type === 'sheet' && n.sheetType === 'electric')!.id; S.openSheetTab(id); return S.tabs.value.find(t => t.nodeId === id)!; })();
  const pg = S.tabs.value.find(t => t.nodeId && S.project.value!.nodes[t.nodeId]?.type === 'program')!; S.activeTab.value = pg.id; syncWorkspace(); check('opening a program lights the PLC button', S.workspace.value === 'plc', S.workspace.value);
  // read-only: no sheet is added
  // Machine tags table in the Designer dock
  const root = document.createElement('div'); document.body.appendChild(root); const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
  st.dock.value = { open: true, tab: 'mtags' } as any; let err = '';
  try { render(h(HydDesigner, { tab: { id: el.id, title: 'x', kind: 'designer', designer: 'electric', nodeId: el.nodeId } as any }), root); await tick(); await tick(); } catch (e: any) { err = e.stack || e.message; }
  check('electric Designer renders with the Machine tags tab', !err, err.slice(0, 400));
  const btn = (l: string) => [...root.querySelectorAll('button.mini')].filter(b => b.textContent === l);
  check('Machine tags rows have + / − / rename buttons', btn('+').length > 5 && btn('−').length > 5 && btn('✎').length > 5, [btn('+').length, btn('−').length, btn('✎').length]);
  check('Machine tags has the Program column and names the press program', /Program/.test(root.textContent || '') && [...root.querySelectorAll('td')].some(td => /Press/i.test(td.textContent || '')), (root.textContent || '').slice(0, 300));
  check('Position sensor picker with the cylinders', [...root.querySelectorAll('select')].some(s => [...s.querySelectorAll('option')].some(o => o.value === '1A1')));
  // press − on a linked solenoid row through the UI: the confirm dialog opens; answer Remove
  const rows = [...root.querySelectorAll('tr')]; const r = rows.find(tr => /solenoid/.test(tr.textContent || '') && /linked/.test(tr.textContent || ''));
  const tag = r?.querySelector('b')?.textContent || ''; const minus = r ? [...r.querySelectorAll('button.mini')].find(b => b.textContent === '−') as HTMLButtonElement : null;
  if (check('a linked solenoid row with an active − button', minus && !minus.disabled, tag)) {
    minus!.click(); await tick(); const m: any = S.modal.value; check('− asks first (confirm dialog)', m && /Remove link/.test(JSON.stringify(m)), m && JSON.stringify(m).slice(0, 200));
    m?.props?.resolve?.('y') ?? m?.resolve?.('y'); await tick(); await tick();
    const now = [...root.querySelectorAll('tr')].find(tr => tr.querySelector('b')?.textContent === tag);
    check(`after Remove: ${tag} row is open and its + is active`, now && /no coil/.test(now.textContent || '') && !([...now.querySelectorAll('button.mini')].find(b => b.textContent === '+') as HTMLButtonElement)?.disabled, now?.textContent);
    const plus = now && [...now.querySelectorAll('button.mini')].find(b => b.textContent === '+') as HTMLButtonElement; plus?.click(); await tick(); await tick();
    const again = [...root.querySelectorAll('tr')].find(tr => tr.querySelector('b')?.textContent === tag); check(`after +: ${tag} row linked again`, again && /linked/.test(again.textContent || ''), again?.textContent);
    check('a "Tag links — PLC outputs" sheet is now in the project', Object.values(S.project.value!.nodes).some((n: any) => /Tag links — PLC outputs/.test(n.name))); }
  render(null, root); console.error = oe;
  check('no console errors', !errs.length, errs.slice(0, 3));
  const failed = R.filter(x => !x.ok).length; return { summary: { checks: R.length, failed }, rows: R, failed };
}
