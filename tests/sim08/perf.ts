// 0.8 speed: ms of computer time per simulated second for two samples, run the way the Simulate loop runs them
// (60 frames a second at speed 1: prime movers, hydra-core run, measure() incl. the line networks, and the canvas
// re-render of the running sheet in Preact, rendered at once after every frame). Breakdown:
//   core    hydra-core's run calls (stepping + its state export + JSON.parse in the page)
//   json    of that, the state transfer alone (measured by timing the state export call on the same circuit)
//   apply   copying the state into the page's objects (Sim.apply)
//   flows   hydra-core's flows() call (port flows, capacities) and its parse
//   measure line flows, display filter and limit checks (Sim.measure, without the networks)
//   nets    the line networks (applyLineNets)
//   drives  prime movers (drivesTick)
//   render  the canvas re-render of the running sheet (vnodes diffed per frame too)
//   hooks   the PLC scans run in lock-step (m01 only)
// OUT=<file> writes the numbers; BEFORE=<file> adds the before numbers to the result (ratio after / before).
import { h, render, options } from 'preact';
import * as S from '@app/store';
import * as Sim from '@app/designer/sim';
import * as PS from '@app/plc/state';
import { useCore } from '@app/engine/coresim';
import { HydDesigner } from '@app/designer/Designer';
import { sampleProject } from '@app/project';
import { buildMachine } from '@app/machines';
import { signals } from '@app/plc/signals';
import { primeValves } from '../node/compare';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;
const now = () => performance.now();

export async function run(api: any, { appDir }: any) {
  primeValves(api); const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {};
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(env.WASM || appDir + '/assets/engine/hydra_core.wasm')));
  // render synchronously so the time of each frame's re-render is measured where it happens
  const RQ: (() => void)[] = []; (options as any).debounceRendering = (cb: () => void) => { RQ.push(cb); }; const flush = () => { let k = 0; while (RQ.length && k++ < 50) RQ.shift()!(); };
  let vn = 0; const byComp = new Map<string, number>(); const od = (options as any).diffed; (options as any).diffed = (v: any) => { vn++; if (env.COMPS && typeof v.type === 'function') byComp.set(v.type.name || '?', (byComp.get(v.type.name || '?') || 0) + 1); od?.(v); };
  const root = document.createElement('div'); document.body.appendChild(root);
  const base = S.settings.value; const results: any = {};
  const SEC = +(env.SECONDS || 8);
  for (const sample of ['s_basic_cyl', 'm01_press']) {
    S.settings.value = { ...base, elecSolver: false } as any;
    let p: any, progId = '', startId = '', rt: any = null;
    if (sample === 'm01_press') { p = buildMachine('m01_press'); S.project.value = p; progId = PS.activeProgId(p)!; const T = signals(p); startId = ([...T.byId.values()].find((s: any) => s.tag === '0S2') as any).id; PS.run(progId); rt = PS.RT.value!.rt; }
    else { p = sampleProject(sample); S.project.value = p; const sh: any = Object.values(p.circuits).find((c: any) => c.type === 'hydraulic'); Sim.simStop(); Sim.simStart(sh.id); }
    const s: any = Sim.SIM; const sheet = Sim.simView.value!.sheet;
    render(h(HydDesigner, { tab: { id: 't-' + sample, title: 'x', kind: 'designer', nodeId: sheet } as any }), root); flush();
    // timers on the engine calls and the page's own steps
    const T: Record<string, number> = { core: 0, json: 0, apply: 0, flows: 0, measure: 0, nets: 0, drives: 0, render: 0, hooks: 0, frame: 0 }; const N: Record<string, number> = { run: 0, flows: 0, frames: 0, vnodes: 0 };
    const c = s.core; const r0 = c.run.bind(c), f0 = c.flows.bind(c), st0 = c.state.bind(c);
    c.run = (dt: number) => { const t0 = now(); const x = r0(dt); T.core += now() - t0; N.run++; return x; };
    c.flows = () => { const t0 = now(); const x = f0(); T.flows += now() - t0; N.flows++; return x; };
    if (typeof c.runLite === 'function') { const q0 = c.runLite.bind(c); c.runLite = (...a: any[]) => { const t0 = now(); const x = q0(...a); T.core += now() - t0; N.run++; if (a[3]) N.quiet = (N.quiet || 0) + 1; return x; }; }
    const ap = s.apply.bind(s); s.apply = (x: any) => { const t0 = now(); ap(x); T.apply += now() - t0; };
    if (typeof s.applyLite === 'function') { const al = s.applyLite.bind(s); s.applyLite = (x: any) => { const t0 = now(); al(x); T.apply += now() - t0; }; }
    s.hooks = s.hooks.map((f: any) => { const w: any = (ss: any) => { const t0 = now(); f(ss); T.hooks += now() - t0; }; if (f.nextAt) w.nextAt = f.nextAt; if (f.onlyAt) w.onlyAt = f.onlyAt; return w; });
    const D: any = (Sim as any).DRV; if (D) { const u0 = D.update.bind(D); D.update = (...a: any[]) => { const t0 = now(); const x = u0(...a); T.drives += now() - t0; return x; }; }
    const ms0 = s.measure.bind(s); s.measure = () => { const nb = nnMs(); const t1 = now(); ms0(); const dm = now() - t1; const dn = nnMs() - nb; T.measure += dm - dn; T.nets += dn; };
    const nnMs = () => (s.nnLines?.stats?.ms || 0);
    const press = (on: boolean) => PS.setInput(progId, startId, on);
    const wall = 1 / 60; let phase = 0; let tPress = -1; const tStart = s.t;
    const frameFn: any = (Sim as any).frameStep; // the app's own frame (when the build has one)
    while (s.t - tStart < SEC && !s.coreError) {
      const fr0 = now();
      if (sample === 'm01_press') { // homing, then the automatic cycle
        if (phase === 0 && s.t > 0.5) { rt.v.v_mode = 2; press(true); tPress = s.t; phase = 1; }
        else if (phase === 1 && s.t - tPress > 0.2) { press(false); phase = 2; }
        else if (phase === 2 && rt.v.v_homed) { rt.v.v_mode = 0; press(true); tPress = s.t; phase = 3; }
        else if (phase === 3 && s.t - tPress > 0.2) { press(false); phase = 4; }
      } else { // shift the valve every second: 1 s out, 1 s back
        const v = s.els.find((e: any) => e.kind === 'valve' && typeof e.command === 'function'); const k = Math.floor((s.t - tStart) / 1); const want = k % 2 === 0 ? 0 : 2;
        if (v && v.__b !== want) { v.__b = want; v.command(want, s); }
      }
      if (frameFn) frameFn(wall); // the app's frame: prime movers, engine, measure (render below)
      else { Sim.drivesTick(wall); s.run(wall, 18); s.measure(); }
      const t2 = now(); const v0 = vn; Sim.simFrame.value++; flush(); T.render += now() - t2; N.vnodes += vn - v0;
      T.frame += now() - fr0; N.frames++;
    }
    // the state transfer on its own: time the state export of this circuit (same size as each run's answer; the compact
    // export when the build has it: a zero-length runLite steps nothing and returns it)
    { const k = 40; const lite = (c as any).stateLite ? () => (c as any).stateLite(1e9, false) : null; const t0 = now(); for (let i = 0; i < k; i++) (lite || st0)(); const per = (now() - t0) / k; T.json = per * (N.run - (N.quiet || 0)); T.core = Math.max(T.core, T.json); }
    const simSec = s.t - tStart; const per = (x: number) => +(x / simSec).toFixed(2);
    results[sample] = { simSec: +simSec.toFixed(3), frames: N.frames, engineRunCalls: N.run, quietCalls: N.quiet || 0, flowsCalls: N.flows, vnodesPerFrame: Math.round(N.vnodes / Math.max(1, N.frames)), error: s.coreError || '',
      msPerSimSecond: { total: per(T.frame), core: per(T.core), jsonInCore: per(T.json), apply: per(T.apply), flows: per(T.flows), measure: per(T.measure), nets: per(T.nets), drives: per(T.drives), render: per(T.render), hooks: per(T.hooks) },
      pumpFlowEnd: (() => { const pm = s.els.find((e: any) => e.kind === 'pump'); try { return pm?.read?.(s)?.text || ''; } catch { return ''; } })() };
    if (env.COMPS) { results[sample].comps = Object.fromEntries([...byComp.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => [k, Math.round(v / Math.max(1, N.frames))])); byComp.clear(); }
    render(null, root);
    if (sample === 'm01_press') PS.stop?.(); Sim.simStop();
  }
  // results do not depend on the transfer: the press run 3 s in fixed pieces, once with the compact state and once with the
  // full state export, must give bit-identical pressures and part states
  const ident: any = {};
  { const snapOf = (useLite: boolean) => { S.settings.value = { ...base, elecSolver: false } as any; const p = buildMachine('m01_press'); S.project.value = p; const pid = PS.activeProgId(p)!; PS.run(pid); const s: any = Sim.SIM;
      if (!useLite) s.core.runLite = undefined; const rt2 = PS.RT.value!.rt; const T = signals(p); const sid = ([...T.byId.values()].find((x: any) => x.tag === '0S2') as any).id;
      for (let i = 0; i < 150; i++) { if (i === 25) { rt2.v.v_mode = 2; PS.setInput(pid, sid, true); } if (i === 35) PS.setInput(pid, sid, false); s.run(0.02, 1e9); }
      const o = { t: s.t, p: Array.from(s.p), st: s.els.map((e: any) => e.state ? JSON.stringify(e.state) : '') , lite: typeof s.core.runLite === 'function' }; PS.stop?.(); Sim.simStop(); return o; };
    const a = snapOf(true), b = snapOf(false); ident.liteUsed = a.lite; ident.t = [a.t, b.t]; ident.pSame = a.p.every((x: number, i: number) => Object.is(x, b.p[i])); ident.statesSame = a.st.every((x: string, i: number) => x === b.st[i]);
    ident.ok = a.t === b.t && ident.pSame && ident.statesSame; }
  S.settings.value = base;
  const out: any = { results, identical: ident };
  if (env.BEFORE && fs.existsSync(env.BEFORE)) { const b = JSON.parse(fs.readFileSync(env.BEFORE, 'utf8')).results; out.before = b;
    out.ratio = Object.fromEntries(Object.keys(results).map(k => [k, +(results[k].msPerSimSecond.total / b[k].msPerSimSecond.total).toFixed(3)])); }
  if (env.OUT) fs.writeFileSync(env.OUT, JSON.stringify(out, null, 1));
  const failed = Object.values(results).filter((r: any) => r.error).length + (ident.ok ? 0 : 1);
  return { summary: { ...Object.fromEntries(Object.entries(results).map(([k, r]: any) => [k, { total: r.msPerSimSecond.total, core: r.msPerSimSecond.core, render: r.msPerSimSecond.render, vnodes: r.vnodesPerFrame }])), ratio: out.ratio, identical: ident }, ...out, failed };
}
