// 0.8 (Dec 28 evening, "add the same capability of live changing and on/off motor feature in complate machine"): a
// whole-machine run (Simulate on the machine sheet: every circuit sheet placed on it runs as one circuit) behaves like a
// single-sheet run. Driven the app's way: Simulate, the Designer rendered in jsdom, pointer presses on the canvas.
//  M1–M7  a small machine built here: machine sheet "M Machine" with two circuit sheets placed as expanded assemblies —
//         sheet A: an unwired motor 2M1 turning pump 2P1 (local motor), sheet B: motor 1M1 started by its contactor 1K1 and
//         Start / Stop buttons on the electric sheet (tag-linked)
//  P1–P5  the 400 kN press sample (machine sheet "0 Machine", collapsed assemblies; motor 0M1 on "1 Power unit" with its
//         electric motor on "E1 Power")
import { h, render } from 'preact';
import * as S from '@app/store';
import * as Sim from '@app/designer/sim';
import * as st from '@app/designer/state';
import { useCore } from '@app/engine/coresim';
import '@app/elec/esim';
import * as EM from '@app/elec/esim';
import * as MS from '@app/designer/motorstart';
import { liveOpen } from '@app/designer/Canvas';
import { HydDesigner } from '@app/designer/Designer';
import { sampleProject } from '@app/project';
import { buildMachine } from '@app/machines';
import { mkNode } from '@app/store';
import { uid } from '@app/util';
import { primeValves } from '../node/compare';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
export async function run(api: any, { appDir }: any) {
  primeValves(api);
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {};
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const R: any[] = []; const check = (name: string, ok: any, info: any = '') => { R.push({ name, ok: !!ok, info: JSON.stringify(info).slice(0, 900) }); return !!ok; };
  const base = S.settings.value; S.settings.value = { ...base, elecSolver: true, solver: { ...base.solver, engineThread: false } } as any;
  const oe = console.error; console.error = () => {};
  g.devicePixelRatio = 1; const ctx2d: any = new Proxy({}, { get: (_t, k) => k === 'measureText' ? () => ({ width: 10 }) : () => {}, set: () => true }); (window as any).HTMLCanvasElement.prototype.getContext = () => ctx2d; // the plot draws on a canvas
  (window as any).Element.prototype.setPointerCapture = function () {}; (window as any).Element.prototype.releasePointerCapture = function () {};
  const tick = () => new Promise(r => setTimeout(r, 0));
  const step = (sec: number) => { const s: any = Sim.SIM; const n = Math.round(sec / 0.02); for (let i = 0; i < n; i++) { Sim.drivesTick(0.02); s.run(0.02, 1e9); } s.measure?.(); };
  const elOf = (key: string): any => (Sim.SIM as any)?.el(key);
  const q = (key: string) => { const e = elOf(key); return e ? +((e.read?.(Sim.SIM)?.val ?? 0) * 60000).toFixed(2) : null; };
  const pOut = (key: string) => { const e = elOf(key); const s: any = Sim.SIM; return e ? +(s.p[e.nodes[1]] / 1e5).toFixed(1) : null; };
  const L = () => (EM as any).ELEC as EM.ElecLink | null;
  const comp = (sh: any, tag: string, ref?: RegExp) => sh.components.find((c: any) => c.tag === tag && (!ref || ref.test(c.ref)));
  // the motors the Simulation tab lists (before this change: the open sheet's own motors only)
  const motorsListed = (p: any, sheet: string) => (MS as any).machineMotors ? (MS as any).machineMotors(p).map((m: any) => ({ tag: m.tag, on: m.on, ctl: m.ctl, sheet: m.sheetName })) : MS.runMotors(p.circuits[sheet].components).map(m => ({ tag: m.tag, on: m.on, ctl: m.ctl }));
  // the Designer of one sheet, rendered in jsdom; a press on a canvas element
  const rootEl = document.createElement('div'); document.body.appendChild(rootEl);
  // (the Designer sits inside a host component, as in the app: preact/hooks runs a component's pending effects inside its
  // parent's render, so a signal read there subscribes the parent, which must not be the bare root of render())
  const Host = ({ tab }: { tab: any }) => tab ? h(HydDesigner, { tab }) : null; const close = async () => { render(h(Host, { tab: null }), rootEl); await tick(); }; // closing the designer (Home)
  const show = async (sheet: string) => { S.openSheetTab(sheet); const tb = S.tabs.value.find(x => x.id === S.activeTab.value)!; let err = ''; try { render(h(Host, { tab: tb }), rootEl); await tick(); await tick(); } catch (e: any) { err = String(e?.stack || e).slice(0, 300); } return err; };
  const pev = (k: 'down' | 'up') => { const svg = rootEl.querySelector('.dcanvas svg'); return svg && 'onpointerdown' in svg ? 'pointer' + k : 'Pointer' + k[0].toUpperCase() + k.slice(1); };
  const press = async (sel: string) => { const el = rootEl.querySelector(sel); if (!el) return false; el.dispatchEvent(new window.MouseEvent(pev('down'), { bubbles: true, button: 0, clientX: 50, clientY: 50 })); await tick();
    rootEl.querySelector('.dcanvas svg')?.dispatchEvent(new window.MouseEvent(pev('up'), { bubbles: true, button: 0, clientX: 50, clientY: 50 })); await tick(); return true; };
  const startRun = (p: any, sheet: string) => { render(h(Host, { tab: null }), rootEl); Sim.simStop(); S.project.value = p; S.readOnly.value = false; S.notes.value = []; S.tabs.value = []; return Sim.simStartSheet(sheet); };

  // ======================= the small machine =======================
  const p: any = sampleProject('s_basic_cyl'); const hB: any = Object.values(p.circuits).find((c: any) => c.type === 'hydraulic');
  const pA: any = sampleProject('s_basic_cyl'); const hA0: any = Object.values(pA.circuits).find((c: any) => c.type === 'hydraulic');
  // sheet A: the same circuit, its own ids and tags (2…), no electric sheet: motor 2M1 is unwired
  let js = JSON.stringify(hA0); const ids = new Set<string>(); [...hA0.components, ...hA0.pipes, ...hA0.junctions, ...(hA0.texts || []), ...(hA0.enclosures || [])].forEach((x: any) => ids.add(x.id));
  ids.forEach(id => { js = js.split('"' + id + '"').join('"A' + id + '"'); }); const hA = JSON.parse(js); hA.id = uid('sh');
  hA.components.forEach((c: any) => { c.tag = String(c.tag).replace(/^1/, '2'); Object.keys(c.values || {}).forEach(k => { const v = c.values[k]; if (typeof v === 'string' && /^1[A-Z]/.test(v)) c.values[k] = v.replace(/^1/, '2'); }); });
  const parent = p.nodes[hB.id].parent; const nA = { ...mkNode('sheet', 'A Unwired motor', parent, { sheetType: 'hydraulic' } as any), id: hA.id }; p.nodes[hA.id] = nA; p.nodes[parent].children.push(hA.id); p.circuits[hA.id] = hA;
  p.nodes[hB.id].name = 'B Wired motor';
  const mId = uid('sh'); const uA = uid('c'), uB = uid('c');
  p.circuits[mId] = { id: mId, type: 'hydraulic', name: 'M Machine', size: 'A3', mode: 'infinite', components: [{ id: uA, ref: 'asmx:' + hA.id, tag: 'U1', x: 0, y: 0, rot: 0, values: { ov: {} } }, { id: uB, ref: 'asmx:' + hB.id, tag: 'U2', x: 450, y: 0, rot: 0, values: { ov: {} } }], pipes: [], junctions: [], texts: [], enclosures: [], scale: 1, circuitNo: 0, designerVersion: 1 };
  p.nodes[mId] = { ...mkNode('sheet', 'M Machine', parent, { sheetType: 'hydraulic' } as any), id: mId }; p.nodes[parent].children.push(mId);
  const mA = comp(hA, '2M1'), pmA = comp(hA, '2P1'), rvA = hA.components.find((c: any) => /h_relief/.test(c.ref)), vA = comp(hA, '2V1'), cyA = comp(hA, '2A1');
  const mB = comp(hB, '1M1', /h_emotor/), pmB = comp(hB, '1P1');
  const kpA = uA + '/' + pmA.id, kpB = uB + '/' + pmB.id, krA = uA + '/' + rvA.id, kvA = uA + '/' + vA.id, kcA = uA + '/' + cyA.id;

  { const ok = startRun(p, mId); step(1.0); const qa = q(kpA), qb = q(kpB);
    const list = motorsListed(p, mId); const inRun = L()?.active && L()!.sheets?.has(Object.values(p.circuits).find((c: any) => c.type === 'electric')!.id as any);
    check('M1 whole machine (machine sheet with two circuit sheets) runs as one: unwired 2M1 runs from Simulate (pump A gives flow), wired 1M1 waits for its circuit (pump B 0), the electric sheet is in the run', ok && qa! > 20 && qb === 0 && inRun, { ok, qa, qb, inRun });
    const a = list.find((m: any) => m.tag === '2M1'), b = list.find((m: any) => m.tag === '1M1');
    check('M2 the Simulation tab lists every motor of the machine with its sheet: 2M1 (by hand, on A) and 1M1 (by its circuit, on B)', a && b && a.ctl === 'local' && b.ctl === 'circuit' && a.sheet === 'A Unwired motor' && b.sheet === 'B Wired motor', list);
    // the Simulation tab, rendered on the machine sheet
    const err = await show(mId); st.dock.value = { open: true, tab: 'sim' }; await tick(); const txt = rootEl.querySelector('.dmotors')?.textContent || rootEl.textContent || '';
    check('M2 … and shows them on the machine sheet\'s Simulation tab with Start / Stop', !err && /2M1/.test(txt) && /1M1/.test(txt) && /A Unwired motor/.test(txt), { err, txt: txt.slice(0, 300) });
    // the machine sheet: a press on motor 2M1 inside expanded instance U1
    const sel = `[data-simm="${uA}/${mA.id}"]`; const found = !!rootEl.querySelector(sel); await press(sel); step(1.0); const off = q(kpA); await press(sel); step(1.0); const on2 = q(kpA);
    check('M3 machine sheet: clicking motor 2M1 inside the expanded assembly stops it (0 L/min) and starts it again', found && off === 0 && on2! > 20, { found, off, on2 });
    // opening circuit sheet A while the machine runs: the run goes on and the sheet shows it
    const err2 = await show(hA.id); const alive = !!Sim.SIM && Sim.simView.value?.sheet === mId; const mRd = rootEl.textContent || '';
    check('M4 opening circuit sheet A while the machine runs keeps the machine running; the sheet shows the run (motor readout, Simulate button shows Pause)', !err2 && alive && /running/.test(mRd) && /Pause/.test(rootEl.querySelector('.dsimctl')?.textContent || ''), { err2, alive, sim: rootEl.querySelector('.dsimctl')?.textContent });
    await press(`[data-hit="c:${mA.id}"]`); step(1.0); const offA = q(kpA); await press(`[data-hit="c:${mA.id}"]`); step(1.0); const onA = q(kpA);
    check('M4 circuit sheet A: clicking motor 2M1 there stops it and starts it again', offA === 0 && onA! > 20, { offA, onA });
    // relief valve on sheet A: click opens the live slider for the machine's key; the slider changes hydra-core's result
    await press(`[data-hit="c:${rvA.id}"]`); const lo = liveOpen.value?.key; st.setSel(hA.id, [rvA.id]); await tick(); const live = rootEl.querySelector('.dright .dlive')?.textContent || '';
    const set0 = (Sim.SIM as any).live.get(krA)?.set?.get(); step(1.5); const p0 = pOut(kpA); Sim.setLive(krA, 'set', set0 * 0.5); step(1.5); const p1 = pOut(kpA); Sim.setLive(krA, 'set', set0);
    check('M5 circuit sheet A: clicking relief valve 2V2 opens its live slider (the machine\'s key), Properties › Live shows it, and halving its setting halves the pump pressure in hydra-core', lo === krA && /LIVE/.test(live) && !/Not simulated/.test(live) && p0! > 20 && Math.abs(p1! - p0! / 2) < p0! * 0.12, { lo, krA, live: live.slice(0, 120), set0, p0, p1 });
    // pump speed on sheet A
    step(1); const n0 = (Sim.SIM as any).live.get(kpA)?.n?.get(); const qa0 = q(kpA); Sim.setLive(kpA, 'n', n0 * 0.5); step(1.0); const qa1 = q(kpA); Sim.setLive(kpA, 'n', n0); step(0.5);
    check('M6 circuit sheet A: the pump speed slider (machine key) halves pump 2P1\'s flow', n0 > 0 && qa0! > 20 && Math.abs(qa1! - qa0! / 2) < qa0! * 0.1, { n0, qa0, qa1 });
    // valve click on sheet A: the valve drawn there is the machine's valve
    const vsel = `[data-simv="${kvA}"]`; const vfound = !!rootEl.querySelector(vsel); const x0 = elOf(kcA)?.state.x; Sim.simClickValve(kvA, 0); step(2.0); const x1 = elOf(kcA)?.state.x; Sim.simClickValve(kvA, 1);
    check('M7 circuit sheet A: valve 2V1 is drawn with the machine\'s key; shifting it moves cylinder 2A1', vfound && x1 - x0 > 0.02, { vfound, x0, x1 });
    // circuit sheet B: the wired motor presses its circuit's Start / Stop
    await show(hB.id); await press(`[data-hit="c:${mB.id}"]`); step(1.5); const onB = q(kpB); const stB = MS.motorState(mB); await press(`[data-hit="c:${mB.id}"]`); step(1.5); const offB = q(kpB);
    check('M8 circuit sheet B: clicking wired motor 1M1 presses Start (1K1 seals in) → pump B flow; clicking again presses Stop → 0', onB! > 20 && offB === 0 && stB?.ctl === 'circuit', { onB, offB, how: stB?.how });
    // the Simulation tab's Start / Stop for a motor on another sheet
    await show(mId); st.dock.value = { open: true, tab: 'sim' }; await tick(); const row = [...rootEl.querySelectorAll('.drule')].find(r => /1M1/.test(r.textContent || '')); const btn = row?.querySelector('button.btn') as HTMLElement | null;
    btn?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(); step(1.5); const onB2 = q(kpB);
    check('M9 machine sheet\'s Simulation tab: Start on 1M1 (drawn on sheet B) runs pump B', !!btn && onB2! > 20, { btn: !!btn, onB2 });
    // Keep these settings: the live change is kept on the machine sheet's instance, from whichever sheet
    Sim.setLive(krA, 'set', set0 * 0.8); await show(hA.id); st.dock.value = { open: true, tab: 'sim' }; await tick(); const keep = [...rootEl.querySelectorAll('button')].find(b => /Keep these settings/.test(b.textContent || '')) as HTMLElement | undefined;
    keep?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(); const ov = S.project.value!.circuits[mId].components.find((c: any) => c.id === uA)?.values?.ov?.[rvA.id];
    check('M10 Keep these settings on circuit sheet A writes the relief setting as the machine instance\'s value', !!keep && ov && Math.abs(ov.set - set0 * 0.8) < 1, { keep: !!keep, ov });
  }

  // a machine with no electric run (Settings › electric simulation off): opening a circuit sheet keeps it running too
  { S.settings.value = { ...S.settings.value, elecSolver: false } as any; const ok = startRun(p, mId); await show(mId); await show(hA.id); const alive = !!Sim.SIM && Sim.simView.value?.sheet === mId && !Sim.ELECSIM.running();
    await show(hB.id); const alive2 = !!Sim.SIM && Sim.simView.value?.sheet === mId; S.tabs.value = []; S.activeTab.value = 'home'; await close(); const gone = !Sim.SIM;
    check('M11 no electric run: going from the machine sheet to its circuit sheets keeps the machine running; closing the designer (Home) stops it as before', ok && alive && alive2 && gone, { ok, alive, alive2, gone });
    S.settings.value = { ...S.settings.value, elecSolver: true } as any; }

  // ======================= the 400 kN press =======================
  { const pp: any = buildMachine('m01_press'); const byName = (n: string) => Object.values(pp.circuits).find((c: any) => pp.nodes[c.id]?.name === n) as any;
    const mach = byName('0 Machine'), pu = byName('1 Power unit'), pc = byName('2 Press cylinder');
    const u0 = mach.components.find((c: any) => c.tag === '=0').id, u1 = mach.components.find((c: any) => c.tag === '=1').id;
    const m0 = comp(pu, '0M1', /h_emotor/), pump = comp(pu, '0P1'), rv = comp(pu, '0V2'), v1 = comp(pc, '1V1');
    const kp = u0 + '/' + pump.id, kr = u0 + '/' + rv.id, kv = u1 + '/' + v1.id;
    const ok = startRun(pp, mach.id); step(1.0); const q0 = q(kp); const list = motorsListed(pp, mach.id);
    check('P1 press, whole machine: the Simulation tab lists motor 0M1 with its sheet', ok && list.some((m: any) => m.tag === '0M1' && (!('sheet' in m) || m.sheet === '1 Power unit')) , { ok, q0, list });
    const err = await show(pu.id); const alive = !!Sim.SIM && Sim.simView.value?.sheet === mach.id;
    const st0 = MS.motorState(m0); await press(`[data-hit="c:${m0.id}"]`); step(1.5); const st1 = MS.motorState(m0); const q1 = q(kp); await press(`[data-hit="c:${m0.id}"]`); step(1.5); const st2 = MS.motorState(m0); const q2 = q(kp);
    check('P2 press: on "1 Power unit" while the machine runs, clicking 0M1 switches it (and its pump) on and off again', !err && alive && st0 && st1 && st2 && st1.on !== st0.on && st2.on === st0.on && (st1.on ? q1! > 5 : q1 === 0) && (st2.on ? q2! > 5 : q2 === 0), { err, alive, st0: st0?.on, st1: st1?.on, st2: st2?.on, q0, q1, q2, how: st1?.how });
    if (!MS.motorState(m0)?.on) { await press(`[data-hit="c:${m0.id}"]`); } step(3.0);
    await press(`[data-hit="c:${rv.id}"]`); const lo = liveOpen.value?.key; const L0 = (Sim.SIM as any).live.get(kr); const prm = L0?.set ? 'set' : Object.keys(L0 || {})[0]; const s0 = L0?.[prm]?.get();
    const pa = pOut(kp); Sim.setLive(kr, prm, s0 * 0.5); step(3.0); const pb = pOut(kp); Sim.setLive(kr, prm, s0); step(1);
    check('P3 press: relief 0V2 on "1 Power unit": the click opens its live slider; halving its setting lowers the pump pressure in hydra-core', lo === kr && pa! > 10 && pb! < pa! * 0.75, { lo, kr, prm, s0, pa, pb });
    const LP = (Sim.SIM as any).live.get(kp) || {}; const pp0 = LP.n ? 'n' : 'disp'; const n0 = LP[pp0]?.get(); const qa = q(kp); Sim.setLive(kp, pp0, n0 * 0.5); step(0.3); const qb = q(kp); const st4 = JSON.stringify(elOf(kp)?.state).slice(0, 200); Sim.setLive(kp, pp0, n0);
    check('P4 press: pump 0P1 ' + pp0 + ' slider (machine key) lowers its flow', n0 > 0 && qa! > 5 && qb! < qa! * 0.75, { live: Object.keys(LP), pp0, n0, qa, qb, st4 });
    await show(pc.id); const vfound = !!rootEl.querySelector(`[data-simv="${kv}"]`); const pos0 = elOf(kv)?.state.target; Sim.simClickValve(kv, 0); step(0.2); const pos1 = elOf(kv)?.state.target;
    check('P5 press: on "2 Press cylinder" valve 1V1 is drawn with the machine\'s key and a click shifts it', vfound && pos1 !== pos0, { vfound, pos0, pos1 });
  }
  render(null, rootEl); Sim.simStop(); S.settings.value = base; console.error = oe;
  const failed = R.filter(x => !x.ok).length; return { summary: { checks: R.length, failed }, rows: R, failed };
}
