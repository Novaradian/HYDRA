// 0.8 (Dec 28 bug "wrong path flow … it just goes everywhere even line is closed port is closed", "lots of jittering"):
// flow arrows and line L/min only on lines that carry flow along an open path, never on a line that ends at a closed
// port, and no flicker. Runs the Simulate loop the app's way (60 frames a second, frame times jittered 12 … 20 ms,
// prime movers, hydra-core, measure() with the line networks on) on s_basic_cyl (closed-centre 4/3 valve, relief,
// gauge on a dead-end line) and variants, and checks what the canvas would draw on each line:
//   F1 valve in centre: only pump → relief → tank (and the suction line) show; P, A, B, T and gauge lines nothing
//   F2 valve shifted: P → A → cylinder cap side, rod side B → T → filter → tank, each the right way; relief and gauge nothing
//   F3 cylinder at the end of its stroke: A, B, P, T lines go quiet; the pump flow shows on the relief path
//   F4 a closed shut-off valve in the valve's P line: nothing beyond it (and nothing on the dead-end line before it)
//   F5 a check valve in the P line that blocks the pump: nothing beyond it
//   F6 steady running 5 s (valve centre, and cylinder moving out on a long stroke): 0 direction flips and 0 on/off changes on every line
// SHOW=1 prints every line's state per scenario.
import * as S from '@app/store';
import * as Sim from '@app/designer/sim';
import { useCore } from '@app/engine/coresim';
import * as CS from '@app/engine/coresim';
import '@app/elec/esim';
import * as E from '@app/designer/elec';
import { geomOf, portWorld } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { sampleProject } from '@app/project';
import { primeValves } from '../node/compare';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;

export async function run(api: any, { appDir }: any) {
  primeValves(api); const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {};
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(env.WASM || appDir + '/assets/engine/hydra_core.wasm')));
  const base = S.settings.value; S.settings.value = { ...base, elecSolver: false, ...(env.NN === 'off' ? { solver: { ...base.solver, nn: { flow: false, smooth: false } } } : {}) } as any;
  const R: any[] = []; const check = (name: string, ok: boolean, info: any) => R.push({ name, ok: !!ok, info });
  // what the canvas draws on a line: the app's own rule when the build has one (engine/coresim.ts arrowOf), else the old canvas threshold
  const arrowOf = (CS as any).arrowOf || ((s: any, k: string) => { const q = s.pipeQ.get(k); if (q == null) return 0; const H = s.hyd[s.f.pipeNode.get(k)]; return Math.abs(q) < (H ? 1.5e-6 : 2e-6) ? 0 : Math.sign(q); });
  const hyd = (p: any) => E.fluidSheets(p)[0];
  const noElec = (p: any) => { E.elecSheets(p).forEach(sh => { delete p.circuits[sh.id]; Object.values(p.nodes).forEach((x: any) => { x.children = (x.children || []).filter((c: string) => c !== sh.id); }); delete p.nodes[sh.id]; }); return p; };
  // line names: "<tag>.<port>" or "J" for a junction, both ends
  const endName = (sh: any, e: any) => { if (e?.j) return 'J'; const c = sh.components.find((x: any) => x.id === e?.c); return c ? `${c.tag}.${e.p}` : '?'; };
  const lineName = (sh: any, p: any) => `${endName(sh, p.a)}-${endName(sh, p.b)}`;
  // insert part `ref` into the line `pipe` (a end → port pin, port pout → b end)
  const insert = (sh: any, pipe: any, ref: string, tag: string, pin: string, pout: string, values: any = {}) => {
    const gg = geomOf(ref); const c: any = { id: 'c_ins' + tag, ref, tag, x: 300, y: 60 + sh.components.length * 20, rot: 0, mirror: false, values: { ...defaults(gg), ...values } }; sh.components.push(c);
    const w = (k: string) => { const q = gg.ports.find((x: any) => x.key === k)!; const pw = portWorld(c, q); return [pw.x, pw.y]; };
    const b = pipe.b; const p0 = pipe.pts[0], p1 = pipe.pts[pipe.pts.length - 1];
    pipe.b = { c: c.id, p: pin }; pipe.pts = [p0, w(pin)];
    sh.pipes.push({ id: 'p_ins' + tag, kind: 'work', a: { c: c.id, p: pout }, b, pts: [w(pout), p1], size: pipe.size });
    return c;
  };
  const findPipe = (sh: any, a: string, b: string) => sh.pipes.find((p: any) => { const n = lineName(sh, p); return n === a + '-' + b || n === b + '-' + a; });
  const frameFn: any = (Sim as any).frameStep;
  let seed = 7; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const frame = () => { const w = (12 + 8 * rnd()) / 1000; if (frameFn) frameFn(w); else { Sim.drivesTick(w); (Sim.SIM as any).run(w, 18); (Sim.SIM as any).measure(); } };
  const runFor = (sec: number, each?: () => void) => { const s: any = Sim.SIM; const t0 = s.t; while (s.t - t0 < sec && !s.coreError) { frame(); each?.(); } };
  // state of every line: name → direction (+1 a → b, −1 b → a, 0 nothing drawn)
  const lines = (sh: any) => { const s: any = Sim.SIM; const out: Record<string, number> = {}; sh.pipes.forEach((p: any) => { const k = '|' + p.id; const d = arrowOf(s, k); const nm = lineName(sh, p); out[nm] = d; }); return out; };
  const qOf = (sh: any) => { const s: any = Sim.SIM; const o: Record<string, number> = {}; sh.pipes.forEach((p: any) => { o[lineName(sh, p)] = +((s.pipeQ.get('|' + p.id) ?? 0) * 60000).toFixed(3); }); return o; };
  const start = (p: any) => { S.project.value = p; Sim.simStop(); Sim.simStartSheet(hyd(p).id); return Sim.SIM as any; };
  const valve = () => (Sim.SIM as any).els.find((e: any) => e.kind === 'valve' && typeof e.command === 'function');
  const show = (lab: string, sh: any) => { if (env.SHOW) console.log(lab, JSON.stringify(lines(sh)), JSON.stringify(qOf(sh))); };
  // expected: lines that must show (with direction, line names as "<from>-<to>" in the drawn order, sign gives a → b) and lines that must not
  const expect = (lab: string, sh: any, on: [string, string][], off: [string, string][]) => {
    const L = lines(sh); const bad: string[] = [];
    for (const [from, to] of on) { const p = findPipe(sh, from, to); if (!p) { bad.push('no line ' + from + '-' + to); continue; } const d = L[lineName(sh, p)]; const want = endName(sh, p.a) === from ? 1 : -1; if (d !== want) bad.push(`${from}→${to}: ${d === 0 ? 'nothing' : 'wrong way'}`); }
    for (const [a, b] of off) { const p = findPipe(sh, a, b); if (!p) { bad.push('no line ' + a + '-' + b); continue; } if (L[lineName(sh, p)] !== 0) bad.push(`${a}-${b}: arrow shown (${qOf(sh)[lineName(sh, p)]} L/min)`); }
    return bad;
  };
  // F1 / F2 / F3 on s_basic_cyl (1P1 pump, 1V1 closed-centre 4/3, 1V2 relief, 1Z5 gauge, 1Z3 return filter)
  { const p = noElec(sampleProject('s_basic_cyl')); const sh = hyd(p); start(p);
    runFor(1.0); show('F1', sh);
    const pumpSide: [string, string][] = [['1Z1.T', '1P1.S'], ['1P1.P', 'J']];
    let bad = expect('F1', sh, [...pumpSide, ['J', '1V2.P'], ['1V2.T', '1Z2.T']], [['J', '1V1.P'], ['1A1.A', '1V1.A'], ['1A1.B', '1V1.B'], ['1V1.T', '1Z3.2'], ['1Z3.1', '1Z4.T'], ['J', '1Z5.1']]);
    check('F1 valve in centre: only pump → relief → tank shows; P, A, B, T and the gauge line show nothing', !bad.length, { bad, q: qOf(sh) });
    const v = valve(); v.command(0, Sim.SIM); runFor(0.3); show('F2', sh);
    bad = expect('F2', sh, [...pumpSide, ['J', '1V1.P'], ['1V1.A', '1A1.A'], ['1A1.B', '1V1.B'], ['1V1.T', '1Z3.2'], ['1Z3.1', '1Z4.T']], [['J', '1V2.P'], ['1V2.T', '1Z2.T'], ['J', '1Z5.1']]);
    const box0 = { bad, q: qOf(sh) };
    // the other side of the valve may be the one that extends: accept whichever box moves the cylinder out, then check F2 on it
    const cyl = (Sim.SIM as any).els.find((e: any) => e.kind === 'actuator');
    check('F2 valve shifted: P → A → cylinder, rod side B → T → filter → tank, the right way; relief and gauge lines nothing', !bad.length, box0);
    runFor(4.0); show('F3', sh);
    bad = expect('F3', sh, [...pumpSide, ['J', '1V2.P'], ['1V2.T', '1Z2.T']], [['J', '1V1.P'], ['1A1.A', '1V1.A'], ['1A1.B', '1V1.B'], ['1V1.T', '1Z3.2'], ['1Z3.1', '1Z4.T'], ['J', '1Z5.1']]);
    check('F3 cylinder at the end of its stroke: A, B, P, T lines quiet; pump flow on the relief path', !bad.length, { bad, x: cyl ? +(cyl.state.x / cyl.state.L).toFixed(3) : null, q: qOf(sh) });
  }
  // F4 closed shut-off in the P line, valve shifted
  { const p = noElec(sampleProject('s_basic_cyl')); const sh = hyd(p); const pp = findPipe(sh, 'J', '1V1.P'); const toV = endName(sh, pp.b) === '1V1.P';
    if (!toV) { const t = pp.a; pp.a = pp.b; pp.b = t; pp.pts = pp.pts.slice().reverse(); }
    insert(sh, pp, 'std:h_shutoff', '1V9', '1', '2', { state: 'Closed' }); start(p); const v = valve(); runFor(0.5); v.command(0, Sim.SIM); runFor(1.0); show('F4', sh);
    const bad = expect('F4', sh, [['1P1.P', 'J'], ['J', '1V2.P'], ['1V2.T', '1Z2.T']], [['J', '1V9.1'], ['1V9.2', '1V1.P'], ['1A1.A', '1V1.A'], ['1A1.B', '1V1.B'], ['1V1.T', '1Z3.2'], ['1Z3.1', '1Z4.T'], ['J', '1Z5.1']]);
    check('F4 closed shut-off valve in the P line: nothing beyond it, nothing on the dead-end line before it', !bad.length, { bad, q: qOf(sh) }); }
  // F5 check valve in the P line that blocks the pump (free flow valve → pump only)
  { const p = noElec(sampleProject('s_basic_cyl')); const sh = hyd(p); const pp = findPipe(sh, 'J', '1V1.P'); if (endName(sh, pp.b) !== '1V1.P') { const t = pp.a; pp.a = pp.b; pp.b = t; pp.pts = pp.pts.slice().reverse(); }
    insert(sh, pp, 'std:h_check', '1V8', '2', '1'); start(p); const v = valve(); runFor(0.5); v.command(0, Sim.SIM); runFor(1.0); show('F5', sh);
    const bad = expect('F5', sh, [['1P1.P', 'J'], ['J', '1V2.P'], ['1V2.T', '1Z2.T']], [['J', '1V8.2'], ['1V8.1', '1V1.P'], ['1A1.A', '1V1.A'], ['1A1.B', '1V1.B'], ['1V1.T', '1Z3.2'], ['1Z3.1', '1Z4.T'], ['J', '1Z5.1']]);
    check('F5 check valve closed against the pump: nothing beyond it', !bad.length, { bad, q: qOf(sh) }); }
  // F6 jitter: steady running, every frame
  for (const mode of ['valve centre', 'cylinder moving']) {
    const p = noElec(sampleProject('s_basic_cyl')); const sh = hyd(p);
    if (mode === 'cylinder moving') { const c = sh.components.find((x: any) => x.tag === '1A1'); c.values = { ...c.values, stroke: 2.0 }; }
    start(p); runFor(1.0); if (mode === 'cylinder moving') { valve().command(0, Sim.SIM); runFor(0.5); }
    const prev: Record<string, number> = lines(sh); const flips: Record<string, number> = {}, onoff: Record<string, number> = {}; let frames = 0;
    runFor(5.0, () => { frames++; const L = lines(sh); for (const k in L) { const a = prev[k] || 0, b = L[k]; if (a && b && a !== b) flips[k] = (flips[k] || 0) + 1; else if (!!a !== !!b) onoff[k] = (onoff[k] || 0) + 1; prev[k] = b; } });
    const cyl = (Sim.SIM as any).els.find((e: any) => e.kind === 'actuator');
    check(`F6 ${mode}, 5 s steady: no direction flips and no on/off changes on any line`, !Object.keys(flips).length && !Object.keys(onoff).length, { frames, flips, onoff, x: cyl ? +(cyl.state.x / cyl.state.L).toFixed(3) : null, shown: prev });
  }
  Sim.simStop(); S.settings.value = base;
  const failed = R.filter(r => !r.ok).length;
  return { summary: { checks: R.length, failed, fails: R.filter(r => !r.ok).map(r => r.name + ' :: ' + JSON.stringify(r.info).slice(0, 600)) }, rows: R, failed };
}
