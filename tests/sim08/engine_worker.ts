// hydra-core in a background thread (Settings › Solver & fluid). No browser here, so the Web Worker is a Node worker
// thread that runs the same shipped files the browser build puts in its Blob URL (assets/engine/core.js + worker.js).
// Checked on every fluid sample sheet:
//  1. the worker starts, loads the circuit and runs; valve clicks reach it
//  2. the end state matches the same run in the page (actuator strokes, pressures) within 1 % of range
//  3. the page thread spends almost no time per frame while the worker runs
// and: a worker that cannot start leaves the run in the page; a PLC/electric hook on a worker run stops it with a message.
import * as S from '@app/store';
import { CoreSim, useCore, type WorkerLike } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { SAMPLES } from '@app/symbols';
import { valvePositions } from '@app/designer/geom';

const proc = (globalThis as any).process; const fs = proc.getBuiltinModule('node:fs'); const WT = proc.getBuiltinModule('node:worker_threads');
const tick = () => new Promise(r => setTimeout(r, 0));

function nodeWorker(src: string): WorkerLike {
  const boot = `const { parentPort } = require('node:worker_threads'); globalThis.self = globalThis;
self.postMessage = (m, t) => parentPort.postMessage(m, t); parentPort.on('message', d => self.onmessage && self.onmessage({ data: d }));\n` + src;
  const w = new WT.Worker(boot, { eval: true });
  const o: any = { onmessage: null, onerror: null, postMessage: (m: any, t?: any[]) => w.postMessage(m, t), terminate: () => w.terminate() };
  w.on('message', (d: any) => o.onmessage?.({ data: d })); w.on('error', (e: any) => o.onerror?.(e)); return o;
}

export async function run(_api: any, { appDir }: any) {
  const coreSrc = fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'), workerSrc = fs.readFileSync(appDir + '/assets/engine/worker.js', 'utf8');
  const wasm = fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm');
  const holder: any = {}; new Function('self', 'module', coreSrc)(holder, undefined);
  const core = await holder.HydraCore.load(wasm); useCore(core);
  (globalThis as any).HYDRA_CORE_WASM_BYTES = new Uint8Array(wasm);
  const make = () => nodeWorker(coreSrc + '\n' + workerSrc);
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => { R.push({ name, ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 400) }); };
  check('worker file is the one in hydra-core/js', fs.readFileSync(appDir + '/../hydra-core/js/worker.js', 'utf8') === workerSrc);
  const so = S.settings.value.solver as any; const o = { beta: 1.4e9, rho: 870, pilotAuto: true };
  const sheets: { nm: string; p: any; id: string }[] = [];
  for (const smp of SAMPLES.filter((x: any) => /^s_/.test(x.id))) { const p: any = sampleProject(smp.id);
    for (const sh of Object.values(p.circuits) as any[]) if (sh.type === 'hydraulic' || sh.type === 'pneumatic') sheets.push({ nm: `${smp.id}/${sh.name}`, p, id: sh.id }); }
  const T_CMD = 0.3, T_END = 3, PIECE = 0.01; const pageMs: number[] = [], localMs: number[] = [];
  // the script: rest until 0.3 s, then the first valve to its first box, run to 3 s
  async function script(cs: CoreSim, remote: boolean) {
    const valve = cs.els.find((e: any) => e.kind === 'valve') as any; let cmd = false; let guard = 0;
    while (cs.t < T_END - 1e-9 && guard++ < 200000) {
      if (!cmd && cs.t >= T_CMD - 1e-9) { cmd = true; if (valve) valve.command(0, cs); }
      const step = Math.min(PIECE, (cmd ? T_END : T_CMD) - cs.t);
      const t0 = performance.now(); cs.run(step, 1e9); const ms = performance.now() - t0; (remote ? pageMs : localMs).push(ms);
      if (remote) { const rc: any = (cs as any).remote; let k = 0; while ((rc.busy || rc.owed > 1e-12) && !rc.error && k++ < 20000) { await tick(); if (!rc.busy && rc.owed > 1e-12) rc.request(0); } cs.run(0, 1e9); }
      if (cs.coreError) break;
    }
  }
  let shown = 0;
  for (const s of sheets) {
    let local: CoreSim, remote: CoreSim;
    try { local = new CoreSim(s.p, s.id, o, so); remote = new CoreSim(s.p, s.id, o, so); } catch (e: any) { check(s.nm + ': builds', false, e.message); continue; }
    const r = await remote.goRemote(make); check(s.nm + ': worker starts and loads the circuit', r.ok && !!remote.remote, r.why);
    if (!r.ok) continue;
    await script(local, false); await script(remote, true);
    check(s.nm + ': worker run reaches 3 s without an error', !remote.coreError && Math.abs(remote.t - T_END) < 1e-6, remote.coreError || `t=${remote.t}`);
    const acts = local.els.filter((e: any) => e.kind === 'actuator') as any[]; let worst = 0; const why: string[] = [];
    acts.forEach(a => { const b: any = remote.el(a.key); const d = Math.abs(a.state.x - b.state.x); if (d > worst) worst = d; if (d > 0.01) why.push(`${a.key} x ${a.state.x.toFixed(4)} / ${b.state.x.toFixed(4)}`); });
    let pr = 0; for (let i = 0; i < local.n; i++) pr = Math.max(pr, Math.abs(local.p[i])); let pd = 0; for (let i = 0; i < local.n; i++) pd = Math.max(pd, Math.abs(local.p[i] - remote.p[i]));
    if (pd > 0.01 * pr + 1e3) why.push(`pressure differs by ${(pd / 1e5).toFixed(3)} bar of ${(pr / 1e5).toFixed(1)} bar`);
    check(s.nm + ': same end state as the run in the page (strokes, pressures, 1 % of range)', !why.length, why.join('; ') || `stroke diff ${worst.toExponential(1)}, pressure diff ${(pd / 1e5).toFixed(4)} bar`);
    if (acts.length && remote.els.some((e: any) => e.kind === 'valve')) check(s.nm + ': a valve click moved something in the worker', acts.some(a => Math.abs((remote.el(a.key) as any).state.x) > 1e-4) || acts.every(a => Math.abs(a.state.x) < 1e-4), acts.map(a => (remote.el(a.key) as any).state.x));
    local.destroy(); remote.destroy(); shown++;
  }
  check('sheets tried', shown >= 5, shown);
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  check('page thread time per call while the worker runs is small (under 0.5 ms average)', avg(pageMs) < 0.5, `worker ${avg(pageMs).toFixed(3)} ms, in page ${avg(localMs).toFixed(3)} ms`);
  // a worker that cannot start: the run stays in the page
  { const s = sheets[0]; const cs = new CoreSim(s.p, s.id, o, so);
    const bad = () => nodeWorker('throw new Error("no worker here");');
    const r = await cs.goRemote(bad); check('a worker that cannot start leaves the run in the page, with the reason', !r.ok && !cs.remote && !!r.why, r.why);
    let err = ''; try { cs.run(0.5, 1e9); } catch (e: any) { err = e.message; } check('… and the page run goes on', !err && !cs.coreError && cs.t > 0.49, err || cs.coreError || cs.t); cs.destroy(); }
  // a hook (PLC or electric) on a worker run: stopped with a message, not silently out of step
  { const s = sheets[0]; const cs = new CoreSim(s.p, s.id, o, so); const r = await cs.goRemote(make);
    if (r.ok) { cs.hooks.push(() => {}); cs.run(0.1, 1e9); check('a PLC or electric link on a worker run stops it with a message', cs.halt && /PLC or electric link/.test(cs.coreError), cs.coreError); }
    else check('a PLC or electric link on a worker run stops it with a message', false, r.why);
    cs.destroy(); }
  { const s = sheets[0]; const cs = new CoreSim(s.p, s.id, o, so); cs.hooks.push(() => {}); const r = await cs.goRemote(make);
    check('a run that already has a PLC or electric link is not moved to the worker', !r.ok && !cs.remote, r.why); cs.destroy(); }
  const failed = R.filter(x => !x.ok).length;
  return { summary: { checks: R.length, failed, sheets: shown, pageMsAvg: +avg(pageMs).toFixed(4), localMsAvg: +avg(localMs).toFixed(4) }, rows: R, failed };
}
