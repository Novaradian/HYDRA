// The user's path: open a sample, press the Simulate button on the designer, let it run ~1.5 s of real time,
// and check that simulation time moved. Uses lib/hydra-core.js from a built app (HYDRA_APP_DIR) like the browser.
import { h, render } from 'preact';
import * as S from '@app/store';
import * as st from '@app/designer/state';
import * as Sim from '@app/designer/sim';
import '@app/engine/coresim';
import '@app/elec/esim';
import { HydDesigner } from '@app/designer/Designer';
import { sampleProject } from '@app/project';
import { primeValves } from '../node/compare';
const fs = (globalThis as any).process ? await import('node:fs') : null as any;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export async function run(api: any) {
  primeValves(api);
  const dir = (globalThis as any).process.env.HYDRA_APP_DIR;
  if (dir) { const src = fs.readFileSync(dir + '/lib/hydra-core.js', 'utf8'); (new Function('window', 'module', src))(globalThis, {}); }
  const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ').slice(0, 400)); };
  window.addEventListener('error', (e: any) => errs.push('window error: ' + (e.error?.stack || e.message)));
  const rows: any[] = []; let failed = 0; const root = document.createElement('div'); document.body.appendChild(root);
  const ids = ((globalThis as any).process.env.SAMPLES || 's_basic_cyl,s_regen,s_meter_out,s_press,s_pneu_recip,s_dol,s_interlock,s_sequence').split(',');
  (globalThis as any).process.on('uncaughtException', (e: any) => { (globalThis as any).process.stderr.write('UNCAUGHT ' + (e.stack || e).toString().slice(0, 1500) + '\n'); });
  for (const sid of ids) {
    (globalThis as any).process.stderr.write('sample ' + sid + '\n');
    S.notes.value = []; S.toasts.value = []; errs.length = 0;
    const p: any = sampleProject(sid); const n: any = Object.values(p.nodes).find((x: any) => x.type === 'sheet' && (x.sheetType === 'hydraulic' || x.sheetType === 'pneumatic')) || Object.values(p.nodes).find((x: any) => x.type === 'sheet');
    S.project.value = p; st.sel.value = { sheet: n.id, ids: [] };
        let err = ''; try { render(h(HydDesigner, { key: sid, tab: { id: 't' + sid, title: 'x', kind: 'designer', nodeId: n.id } as any }), root); await sleep(60); } catch (e: any) { err = 'render: ' + (e.stack || e.message); }
    const btn = root.querySelector('.simbtn') as HTMLElement | null;
    if (btn) { try { btn.click(); } catch (e: any) { err = 'click: ' + (e.stack || e.message); } } else err = err || 'no Simulate button';
    (globalThis as any).process.stderr.write(' clicked ' + err + '\n');
    await sleep(1500);
    // FAIL=1: hydra-core stops on an error mid-run: the run must pause at that time and say so in the notifications
    if ((globalThis as any).process.env.FAIL) { try { (Sim.SIM as any).fail('forced test error'); } catch (e: any) { errs.push('fail: ' + e.message); } await sleep(1500); }
    // CLICK=1: then click box 0 of every directional valve (as on the hydraulic sheet) and run 2 s more
    if ((globalThis as any).process.env.CLICK) { const s0: any = Sim.SIM; const vs = s0 ? s0.els.filter((e: any) => e.kind === 'valve' && typeof e.command === 'function' && (e.boxes || e.nb || 2) >= 2) : [];
      vs.forEach((v: any) => { try { Sim.simClickValve(v.key, 0); } catch (e: any) { errs.push('click ' + v.tag + ': ' + e.message); } }); await sleep(2000); }
    const v = Sim.simView.value; const s: any = Sim.SIM;
    const r = { sid, err, view: v ? { running: v.running, t: +v.t.toFixed(3) } : null, simT: s ? +s.t.toFixed(3) : null, engine: s?.engine || null, halt: s?.halt, coreError: s?.coreError,
      pmaxBar: s ? +(Math.max(0, ...Array.from(s.p as number[])) / 1e5).toFixed(2) : null, acts: s ? s.els.filter((e: any) => e.kind === 'actuator').map((e: any) => e.tag + ' ' + (e.state.x * 1000).toFixed(1) + 'mm') : [], withElec: !!(globalThis as any).__x, elecActive: Sim.ELECSIM.running(), pumps: s ? s.els.filter((e: any) => e.kind === 'pump').map((e: any) => e.tag + ' ' + JSON.stringify(e.read?.(s)?.text)) : [], warns: s ? [...s.warn].slice(0, 4) : [], issues: s ? s.issues.filter((i: any) => /set speed/.test(i.text)).map((i: any) => i.text) : [], notes: S.notes.value.map((x: any) => x.level + ': ' + x.text).slice(0, 4), toasts: S.toasts.value.map((x: any) => x.level + ': ' + x.text).slice(0, 4), errs: errs.slice(0, 4) };
    const failMode = !!(globalThis as any).process.env.FAIL;
    r['ok'] = failMode ? !err && !!s && s.t > 0.2 && !!s.halt && !v?.running && S.notes.value.some((x: any) => /hydra-core stopped at/.test(x.text)) : !err && !!s && s.t > 0.2 && !s.halt; if (!r['ok']) failed++;
    rows.push(r);
    try { Sim.simStop(); } catch { } await sleep(60);
  }
  console.error = oe;
  return { failed, rows, summary: rows.map(r => `${r.sid}: ${r.ok ? 'runs' : 'NOT RUNNING'} t=${r.simT} ${r.engine || ''} pmax=${r.pmaxBar} elec=${r.elecActive} ${r.acts.join(',')} ${r.pumps.join(',')} ${r.err || ''} ${r.coreError || ''} ${[...r.notes, ...r.errs].join(' | ').slice(0, 300)}`) };
}
