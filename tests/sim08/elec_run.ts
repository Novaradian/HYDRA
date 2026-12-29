// 0.8 (Dec 18): electric sheets run like hydraulic ones. Starts a run from the electric sheet of an electric-only
// project (s_dol motor starter) and of an electro-hydraulic one, presses Start / Stop / E-stop as the operator would,
// and checks the contactor, lamp and motor, the live node voltages (wire colours) and the event log.
import * as S from '@app/store';
import * as SimMod from '@app/designer/sim';
import { useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import * as ES from '@app/elec/esim';
import * as E from '@app/designer/elec';
import { h, render } from 'preact';
import * as st from '@app/designer/state';
import { HydDesigner } from '@app/designer/Designer';
import { primeValves } from '../node/compare';
const tick = () => new Promise(r => setTimeout(r, 30));
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
export async function run(api: any, ctx: { appDir: string }) {
  primeValves(api);
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => { };
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(ctx.appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(ctx.appDir + '/assets/engine/hydra_core.wasm')));
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok: !!ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 700) });
  const base = S.settings.value;
  for (const engine of ['hydra-core'] as const) {
    S.settings.value = { ...base, elecSolver: true, solver: { ...base.solver } } as any;
    const p: any = sampleProject('s_dol'); S.project.value = p; const esh: any = Object.values(p.circuits).find((s: any) => s.type === 'electric');
    const ok = SimMod.simStart(esh.id); const L: any = ES.ELEC; const sim: any = SimMod.SIM;
    check(`${engine}: a run starts from the electric sheet of an electric-only project`, ok && !!L?.active && !!sim, { ok, L: !!L, sim: !!sim, view: SimMod.simView.value?.sheet === esh.id });
    if (!L || !sim) continue;
    const step = (s: number) => { const t0 = sim.t; while (sim.t - t0 < s) sim.run(0.02, 1e9); L.sync(sim.t); };
    const comp = (tag: string, ref: string) => esh.components.find((c: any) => c.tag === tag && c.ref === ref);
    const k1 = comp('1K1', 'std:e_coil'), h1 = comp('1H1', 'std:e_lamp'), m1 = comp('1M1', 'std:e_motor3'), start = comp('1S3', 'std:e_pb_no'), stop = comp('1S2', 'std:e_pb_nc'), es = comp('1S1', 'std:e_estop');
    step(0.2); check(`${engine}: idle: coil, lamp, motor off`, !L.part(k1.id)?.on && !L.part(h1.id)?.on && !(L.part(m1.id)?.speed > 0.01), [L.part(k1.id), L.part(h1.id), L.part(m1.id)]);
    L.operate(start.id, true); step(0.1); L.operate(start.id, false); step(1.0);
    check(`${engine}: Start pressed and let go: 1K1 pulls in and seals in`, !!L.part(k1.id)?.on, L.part(k1.id));
    check(`${engine}: run lamp 1H1 on`, !!L.part(h1.id)?.on, L.part(h1.id));
    check(`${engine}: motor 1M1 runs up`, (L.part(m1.id)?.speed || 0) > 0.9, L.part(m1.id));
    // live voltages on the nets: a wire of the energised coil reads about 24 V
    const nm = L.b.nodeOf as Map<string, number>; const st = L.st;
    check(`${engine}: solver returns node voltages`, Array.isArray(st?.v) && st.v.length === L.b.net.nodes, { len: st?.v?.length, nodes: L.b.net.nodes });
    const wv = (w: any) => { const n = L.wireNode(esh.id, w.id); return n == null ? null : st.v[n]; };
    const live = esh.pipes.map((w: any) => wv(w)).filter((v: any) => v != null);
    check(`${engine}: wires map to nets, some live at 24 V and some at 0 V`, live.length >= esh.pipes.length * 0.8 && live.some((v: number) => Math.abs(v - 24) < 1) && live.some((v: number) => Math.abs(v) < 0.5), { mapped: live.length, of: esh.pipes.length, sample: live.slice(0, 12) });
    L.operate(stop.id, true); step(0.1); L.operate(stop.id, false); step(0.5);
    check(`${engine}: Stop drops 1K1, lamp off`, !L.part(k1.id)?.on && !L.part(h1.id)?.on, [L.part(k1.id), L.part(h1.id)]);
    L.operate(start.id, true); step(0.1); L.operate(start.id, false); step(0.5); const again = !!L.part(k1.id)?.on;
    L.operate(es.id); step(0.3); const esOff = !L.part(k1.id)?.on; L.operate(start.id, true); step(0.1); L.operate(start.id, false); step(0.3); const blocked = !L.part(k1.id)?.on;
    L.operate(es.id); step(0.2);
    check(`${engine}: E-stop drops 1K1 and blocks Start until released`, again && esOff && blocked, { again, esOff, blocked });
    check(`${engine}: event log has the pull-in and drop-out`, L.events.length >= 2, L.events.slice(0, 6));
    check(`${engine}: running flag set for the toolbar (ELECSIM.running)`, SimMod.ELECSIM.running());
    SimMod.simStop(); check(`${engine}: Stop ends the electric run`, !ES.ELEC && !SimMod.simView.value);
  }
  // electro-hydraulic: run from the electric sheet drives the valve
  S.settings.value = { ...base, elecSolver: true, solver: { ...base.solver, engine: 'hydra-core' } } as any;
  const p2: any = sampleProject('s_basic_cyl');
  if (p2 && Object.values(p2.circuits).some((s: any) => s.type === 'electric') && Object.values(p2.circuits).some((s: any) => s.type !== 'electric')) {
    S.project.value = p2; const esh2: any = Object.values(p2.circuits).find((s: any) => s.type === 'electric');
    const ok2 = SimMod.simStart((E.fluidSheets(p2)[0] as any).id); check('electro-hydraulic: run starts with the electric side', ok2 && !!ES.ELEC?.active, ok2); SimMod.simStop(); void esh2;
  }
  // the Designer of an electric sheet: Simulate button in the toolbar, Simulation tab, live wire colours, live readouts
  {
    S.settings.value = { ...base, elecSolver: true, solver: { ...base.solver, engine: 'hydra-core' } } as any;
    const p: any = sampleProject('s_dol'); S.project.value = p; S.readOnly.value = false; const n: any = Object.values(p.nodes).find((x: any) => x.type === 'sheet' && x.sheetType === 'electric'); const esh: any = p.circuits[n.id];
    const root = document.createElement('div'); document.body.appendChild(root); const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
    st.dock.value = { open: true, tab: 'rules' } as any; let err = '';
    try { render(h(HydDesigner, { tab: { id: 'te', title: 'x', kind: 'designer', designer: 'electric', nodeId: n.id } as any }), root); await tick(); await tick(); } catch (e: any) { err = e.stack || e.message; }
    check('UI: electric Designer renders', !err, err.slice(0, 300));
    const simBtn = () => [...root.querySelectorAll('.dtoolbar button')].find(b => /^(Simulate|Pause|Resume)$/.test((b.textContent || '').trim())) as HTMLButtonElement | undefined;
    check('UI: electric sheet toolbar has a Simulate button (like hydraulic sheets)', simBtn()?.textContent?.trim() === 'Simulate', [...root.querySelectorAll('.dtoolbar button')].map(b => b.textContent).filter(Boolean).slice(-8));
    simBtn()?.click(); await tick(); await tick();
    check('UI: Simulate on the electric sheet starts the electric run', !!ES.ELEC?.active, { view: SimMod.simView.value });
    check('UI: button turns into Pause with Stop and time beside it', simBtn()?.textContent?.trim() === 'Pause' && [...root.querySelectorAll('.dtoolbar button')].some(b => /Stop/.test(b.textContent || '')));
    const tabs = [...root.querySelectorAll('.dtabs [role=tab]')].map(b => b.textContent || '');
    check('UI: dock opens on the Simulation tab', tabs.some(x => /^Simulation/.test(x)) && st.dock.value.tab === 'sim', tabs);
    const L: any = ES.ELEC; const sim: any = SimMod.SIM;
    const startC = esh.components.find((c: any) => c.tag === '1S3' && c.ref === 'std:e_pb_no');
    const opBtn = [...root.querySelectorAll('.elecpanel button')].find(b => (b.textContent || '').trim() === '1S3') as HTMLButtonElement | undefined;
    check('UI: Simulation tab lists the operator buttons', !!opBtn, [...root.querySelectorAll('.elecpanel button')].map(b => b.textContent));
    if (L && sim) { L.operate(startC.id, true); sim.run(0.1, 1e9); L.operate(startC.id, false); sim.run(1, 1e9); L.sync(sim.t); SimMod.simFrame.value++; await tick(); await tick(); }
    const strokes = [...root.querySelectorAll('.dpipe path')].map(x => x.getAttribute('stroke'));
    check('UI: live wires drawn orange (24 V) and blue (0 V) while running', strokes.includes('#D9480F') && strokes.includes('#1D4ED8'), [...new Set(strokes)]);
    check('UI: wire tooltip gives the wire number and voltage', [...root.querySelectorAll('.dpipe title')].some(x => /^Wire \S+: 24\.0 V$/.test(x.textContent || '')), [...root.querySelectorAll('.dpipe title')].slice(0, 3).map(x => x.textContent));
    const txt = root.querySelector('.dsimdock')?.textContent || '';
    check('UI: Simulation tab shows 1K1 ON and 1M1 running', /1K1.*ON/.test(txt) && /run 100 %/.test(txt), txt.slice(0, 400));
    check('UI: canvas readout under 1K1 coil says ON', [...root.querySelectorAll('.dpart text')].some(x => x.textContent === 'ON'));
    SimMod.simStop(); await tick(); render(null, root); console.error = oe;
    check('UI: no console errors', !errs.some(e => /Error|TypeError/.test(e)), errs.slice(0, 3));
  }
  S.settings.value = base;
  const fails = R.filter(r => !r.ok);
  return { summary: { checks: R.length, failed: fails.length }, rows: R, failed: fails.length > 0 };
}
