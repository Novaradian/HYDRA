// Blocks → Structured Text translator (plc/toST.ts), checked against v0.8.0's PLC runtime: each Blocks program below
// runs on the TypeScript runtime as Blocks, and again as its ST translation on hydra-core's ST VM, with the same input
// script, scan after scan. Compared: every output change (time and value), the analog outputs every scan, the variables
// at the end, and the fault (text kind and time). The signals are the m01 press machine's.
// Also: the press machine's own program translates (0.8; the full run against Blocks is tests/sim08/m01_blocks_vs_st.ts).
import * as P from '@app/machines/prog';
import { buildMachine } from '@app/machines';
import { useCore } from '@app/engine/coresim';
import { signals } from '@app/plc/signals';
import { compile } from '@app/plc/compile';
import { Plc } from '@app/plc/runtime';
import { blocksToST } from '@app/plc/toST';
import * as PS from '@app/plc/state';
import * as S from '@app/store';
import { CoreSim } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { simAdapter } from '@app/plc/link';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;
const blk = (type: string, fields: any = {}, inputs: any = {}) => ({ type, fields, inputs }); const V = (b: any) => ({ block: b });

type Script = (t: number, sim: Record<string, any>, rt: any) => void;
function runProg(pr: any, T: any, script: Script, scans: number) {
  const c = compile(pr, T); if (!c.ok) throw new Error('compile: ' + c.issues.filter(i => i.level === 'err').map(i => i.text).join('; '));
  const aos: string[] = []; const ad: any = { name: 'test', read() { }, write(rt: any) { aos.push(JSON.stringify(Object.keys(rt.aout).sort().map(k => [k, +(+rt.aout[k]).toPrecision(12)]))); } };
  const rt: any = new Plc(pr, c, T, ad); rt.sim = {}; rt.start(); let faultAt: number | null = null;
  for (let i = 0; i < scans; i++) { script(+(i * rt.dt).toFixed(9), rt.sim, rt); rt.scan(); if (rt.state === 'fault' && faultAt == null) faultAt = rt.fault?.t ?? rt.t; }
  return { events: rt.events.map((e: any) => `${e.t.toFixed(4)} ${T.byId.get(e.id)?.tag}=${e.v}`), aos, v: rt.v, faultAt, fault: rt.fault?.text || '', state: rt.state, c, rt };
}

export async function run(_api: any, ctx: { appDir: string }) {
  const { appDir } = ctx;
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 900) });
  const p: any = buildMachine('m01_press'); const T: any = signals(p);
  const ins = T.sigs.filter((s: any) => s.dir === 'in').map((s: any) => s.id), outs = T.sigs.filter((s: any) => s.dir === 'out').map((s: any) => s.id);
  const ains = T.sigs.filter((s: any) => s.dir === 'ain').map((s: any) => s.id), aouts = T.sigs.filter((s: any) => s.dir === 'aout').map((s: any) => s.id);
  const cyl = T.cyls[0]?.id;
  check('signals for the test exist', ins.length >= 5 && outs.length >= 5 && ains.length >= 1 && aouts.length >= 1 && !!cyl, { ins: ins.length, outs: outs.length, ains: ains.length, aouts: aouts.length, cyl });
  const [i0, i1, i2, i3, i4] = ins, [o0, o1, o2, o3, o4] = outs, a0 = ains[0], q0 = aouts[0];
  const vars = [P.vdef('vb', 'Flag', 'BOOL', 'FALSE'), P.vdef('vi', 'Count', 'INT', '0'), P.vdef('vf', 'Level', 'FLOAT', '1.5'), P.vdef('vg', 'Other', 'FLOAT', '0'), P.vdef('vs', 'Name', 'STRING', 'abc')];
  const nb = (x: number) => P.n(x);
  const timerB = (name: string, kind: string, IN: any, pt: number) => blk('hy_timer', { NAME: name, KIND: kind }, { IN, PT: nb(pt) });
  const tq = (name: string) => V(blk('hy_timer_q', { NAME: name })), tet = (name: string) => V(blk('hy_timer_et', { NAME: name }));
  const cq = (name: string) => V(blk('hy_counter_q', { NAME: name }));
  const delay = (s: number) => blk('hy_delay', {}, { S: nb(s) }); const wait = (c: any) => blk('hy_wait', {}, { COND: c });
  const repeat = (n: number, body: any[]) => blk('controls_repeat_ext', {}, { TIMES: nb(n), DO: { block: P.chain(body) } });
  const whileU = (mode: 'WHILE' | 'UNTIL', c: any, body: any[]) => blk('controls_whileUntil', { MODE: mode }, { BOOL: c, DO: { block: P.chain(body) } });
  const ar = (op: string, a: any, b: any) => V(blk('math_arithmetic', { OP: op }, { A: a, B: b }));
  const single = (op: string, a: any) => V(blk('math_single', { OP: op }, { NUM: a })), round = (op: string, a: any) => V(blk('math_round', { OP: op }, { NUM: a }));
  const sel = (g: any, a: any, b: any) => V(blk('hy_sel', {}, { G: g, A: a, B: b })), xor = (a: any, b: any) => V(blk('hy_xor', {}, { A: a, B: b }));
  const between = (v: any, lo: any, hi: any) => V(blk('hy_between', {}, { V: v, MIN: lo, MAX: hi })), modb = (a: any, b: any) => V(blk('hy_mod', {}, { A: a, B: b }));
  const scale = (v: any) => V(blk('hy_scale', {}, { V: v, IMIN: nb(0), IMAX: nb(200), OMIN: nb(4), OMAX: nb(20) }));
  const dband = (v: any, d: number) => V(blk('hy_deadband', {}, { V: v, D: nb(d) })), filt = (v: any, tt: number) => V(blk('hy_filter', {}, { V: v, T: nb(tt) }));
  const clock = (w: string) => V(blk('hy_clock', { WHAT: w })), ostate = (id: string) => V(blk('hy_out_state', { SIG: id }));
  const edgeF = (x: any) => V(blk('hy_edge', { EDGE: 'FALLING' }, { IN: x }));
  const latch = (vid: string, s: any, r: any, mode: string) => blk('hy_latch', { VAR: vid, MODE: mode }, { S: s, R: r });
  const ctr = (name: string, kind: string, up: any, dn: any, pv: number, rs?: any) => blk('hy_counter', { NAME: name, KIND: kind }, { ...(up ? { UP: up } : {}), ...(dn ? { DOWN: dn } : {}), PV: nb(pv), ...(rs ? { RESET: rs } : {}) });
  const progs: { name: string; tops: any[]; script: Script; scans: number }[] = [
    { name: 'waits, delays, loops and ACTIVATE', scans: 700,
      tops: [P.hat('hy_start', 0, 0, [P.out(o0, true), delay(0.3), P.out(o0, false), P.set('vi', nb(2.7))]),
        P.hat('hy_main', 0, 200, [P.act(o4), P.iff(P.v('vb'), [P.act(o3)]), wait(P.inp(i0)), P.out(o2, true), delay(0.5),
          P.ifElse(P.and(P.inp(i1), P.forS(P.inp(i2), 0.2)), [P.out(o3, true)], [P.out(o3, false)]),
          repeat(3, [P.change('vi', nb(1)), delay(0.05), P.iff(P.inp(i3), [wait(P.not(P.inp(i3)))])]),
          wait(P.not(P.inp(i0))), P.out(o2, false), P.set('vb', P.not(P.v('vb')))]),
        P.hat('hy_estop', 400, 0, [P.allOff()])],
      script: (t, s) => { s[i0] = (t >= 0.5 && t < 2.2) || (t >= 3.0 && t < 4.9); s[i1] = t >= 0.8; s[i2] = (t >= 0.9 && t < 1.05) || t >= 1.2; s[i3] = t >= 1.6 && t < 1.75; } },
    { name: 'expressions, timers, counters, RAMP, FILTER, HYSTERESIS, BLINK', scans: 600,
      tops: [P.hat('hy_main', 0, 0, [
        P.aout(q0, P.limit(P.ramp(P.ain(a0), 50), 0, 80)),
        P.set('vf', filt(P.ain(a0), 0.3)),
        P.set('vg', ar('ADD', ar('MULTIPLY', scale(P.ain(a0)), nb(1.5)), ar('POWER', nb(2), nb(0.5)))),
        P.set('vi', ar('MINUS', round('ROUND', ar('DIVIDE', P.ain(a0), nb(7))), round('ROUNDDOWN', single('NEG', nb(2.5))))),
        P.ifElse(P.hyst(P.ain(a0), 120, 60), [P.out(o0, true)], [P.out(o0, false)]),
        P.ifElse(P.and(P.blink(0.3, 0.2), P.inp(i4)), [P.out(o1, true)], [P.out(o1, false)]),
        ctr('C1', 'CTU', P.edge(P.inp(i0)), null, 3, P.inp(i3)),
        timerB('T1', 'TON', P.inp(i1), 0.25), timerB('T2', 'TOF', P.inp(i1), 0.4), timerB('T3', 'TP', P.inp(i2), 0.15),
        P.ifElse(P.or(cq('C1'), tq('T1')), [P.out(o2, true)], [P.out(o2, false)]),
        P.ifElse(xor(tq('T2'), tq('T3')), [P.out(o3, true)], [P.out(o3, false)]),
        P.ifElse(P.and(between(tet('T1'), nb(0.1), nb(0.2)), P.within(P.ain(a0), nb(100), nb(15))), [P.out(o4, true)], [P.out(o4, false)]),
        P.set('vb', P.cmp(modb(clock('SCANNO'), nb(7)), 'EQ', nb(3))),
        P.iff(P.cmp(dband(ar('MINUS', P.ain(a0), nb(100)), 20), 'NEQ', nb(0)), [P.change('vg', single('ABS', ar('MINUS', P.max(P.ain(a0), nb(90)), single('ROOT', nb(16)))))]),
        P.set('vs', sel(P.v('vb'), P.txt('yes'), P.txt('no'))),
      ])],
      script: (t, s) => { s[a0] = 100 + 90 * Math.sin(t * 2.3); s[i0] = Math.floor(t / 0.37) % 2 === 1; s[i1] = (t > 0.5 && t < 1.4) || (t > 2.0 && t < 2.1) || t > 3.3; s[i2] = Math.floor(t / 0.55) % 3 === 0; s[i3] = t > 4.0 && t < 4.05; s[i4] = t > 1; } },
    { name: 'AND / OR evaluate the right side only when needed (TRUE FOR, EDGE)', scans: 500,
      tops: [P.hat('hy_main', 0, 0, [
        P.ifElse(P.and(P.inp(i0), P.forS(P.inp(i1), 0.1)), [P.out(o0, true)], [P.out(o0, false)]),
        P.iff(P.or(P.inp(i2), P.edge(P.inp(i3))), [P.change('vi', nb(1))]),
        P.ifElse(sel(P.inp(i4), P.forS(P.inp(i1), 0.3), edgeF(P.inp(i3))), [P.out(o1, true)], [P.out(o1, false)]),
        P.ifElse(ostate(o0), [P.out(o2, true)], [P.out(o2, false)]),
      ])],
      script: (t, s) => { s[i0] = Math.floor(t / 0.45) % 2 === 0; s[i1] = Math.floor(t / 0.23) % 3 !== 0; s[i2] = Math.floor(t / 0.6) % 4 === 1; s[i3] = Math.floor(t / 0.13) % 2 === 0; s[i4] = t > 2; } },
    { name: 'MAIN LOOP + TASK, E-STOP with ALL OUTPUTS OFF, then RESET', scans: 600,
      tops: [P.hat('hy_main', 0, 0, [P.out(o0, true), delay(0.4), P.out(o0, false), delay(0.2), P.change('vi', nb(1))]),
        P.hat('hy_task', 0, 300, [wait(P.inp(i0)), P.out(o1, true), P.aout(q0, nb(42)), wait(P.not(P.inp(i0))), P.out(o1, false), P.aout(q0, nb(7))]),
        P.hat('hy_estop', 400, 0, [P.allOff()]), P.hat('hy_reset', 400, 200, []), P.hat('hy_fault', 400, 300, [])],
      script: (t, s, rt) => { s[i0] = (t > 0.3 && t < 0.9) || (t > 1.25 && t < 2.6) || t > 3.5; if (Math.abs(t - 1.5) < 1e-9) rt.estopCmd = true; if (Math.abs(t - 2.0) < 1e-9) rt.estopCmd = false; if (Math.abs(t - 2.2) < 1e-9) rt.reset(); } },
    { name: 'LATCH, CTD with RESET COUNTER, REPEAT WHILE / UNTIL', scans: 400,
      tops: [P.hat('hy_main', 0, 0, [
        latch('vb', P.inp(i0), P.inp(i1), 'SET'),
        ctr('CD', 'CTD', null, P.inp(i2), 4),
        P.iff(P.inp(i3), [blk('hy_counter_reset', { NAME: 'CD' })]),
        P.set('vf', nb(0)), whileU('WHILE', P.cmp(P.v('vf'), 'LT', nb(5)), [P.change('vf', nb(1.25))]),
        P.set('vg', nb(10)), whileU('UNTIL', P.cmp(P.v('vg'), 'LTE', nb(3)), [P.change('vg', nb(-2))]),
        P.ifElse(P.v('vb'), [P.out(o0, true)], [P.out(o0, false)]), P.ifElse(cq('CD'), [P.out(o1, true)], [P.out(o1, false)]),
        P.set('vi', V(blk('hy_counter_cv', { NAME: 'CD' }))),
      ])],
      script: (t, s) => { s[i0] = Math.floor(t / 0.5) % 3 === 0; s[i1] = Math.floor(t / 0.35) % 4 === 3 || (t > 1 && t < 1.2); s[i2] = Math.floor(t / 0.11) % 2 === 1; s[i3] = t > 2.5 && t < 2.55; } },
    { name: 'division by zero puts the PLC into fault at the same scan', scans: 200,
      tops: [P.hat('hy_main', 0, 0, [P.set('vf', ar('DIVIDE', nb(10), P.ain(a0))), P.out(o0, true)])],
      script: (t, s) => { s[a0] = t < 1.2 ? 5 : 0; } },
  ];
  const ext: any = {};
  for (const g of progs) {
    const blocksProg: any = { id: 'b1', name: 'Test', language: 'Blocks', scanMs: 10, vars, ws: P.ws(g.tops) };
    const tr = blocksToST(blocksProg, T);
    if (!tr.ok) { check(`${g.name}: translates`, false, { missing: tr.missing, problems: tr.problems }); continue; }
    const stProg: any = { id: 's1', name: 'Test ST', language: 'ST', scanMs: 10, code: tr.code, fromBlocks: tr.meta };
    let A: any, B: any;
    try { A = runProg(blocksProg, T, g.script, g.scans); } catch (e: any) { check(`${g.name}: Blocks runs`, false, e.message); continue; }
    try { B = runProg(stProg, T, g.script, g.scans); } catch (e: any) { check(`${g.name}: ST compiles and runs`, false, { err: e.message, code: tr.code.slice(0, 3000) }); if (env.DUMP) fs.writeFileSync(env.DUMP + '.st', tr.code); continue; }
    if (env.DUMP) fs.writeFileSync(env.DUMP + '-' + progs.indexOf(g) + '.st', tr.code);
    const firstDiff = (x: string[], y: string[]) => { for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return { i, blocks: x[i], st: y[i] }; return null; };
    check(`${g.name}: same output changes (time and value)`, JSON.stringify(A.events) === JSON.stringify(B.events), { n: [A.events.length, B.events.length], first: firstDiff(A.events, B.events) });
    check(`${g.name}: same analog outputs every scan`, JSON.stringify(A.aos) === JSON.stringify(B.aos), firstDiff(A.aos, B.aos));
    const stv: any = {}; (B.c as any).stVars?.().forEach((x: any) => { stv[x.name] = x.value; });
    const name = (id: string) => ({ vb: 'FLAG', vi: 'COUNT', vf: 'LEVEL', vg: 'OTHER', vs: 'NAME' } as any)[id];
    const vd = vars.filter(v => { const a = A.v[v.id], b = stv[name(v.id)]; return typeof a === 'number' ? !(Math.abs(a - +b) <= 1e-9 * Math.max(1, Math.abs(a))) : String(a) !== String(b); });
    check(`${g.name}: same variables at the end`, !vd.length, { blocks: A.v, st: Object.fromEntries(vars.map(v => [v.id, stv[name(v.id)]])) });
    check(`${g.name}: same fault time`, A.faultAt === B.faultAt && A.state === B.state, { blocks: [A.state, A.faultAt, A.fault], st: [B.state, B.faultAt, B.fault] });
    check(`${g.name}: something happened`, A.events.length > 0, A.events.length);
    ext[g.name] = { events: A.events.length, lines: tr.code.split('\n').length, blocksFault: A.fault, stFault: B.fault };
  }
  // linked to a circuit: s_basic_cyl on both engines, a Blocks program that waits for the cylinder, and its translation
  { const sp: any = sampleProject('s_basic_cyl'); const sheet = (Object.values(sp.circuits) as any[]).find(x => x.type === 'hydraulic').id; const ST2: any = signals(sp);
    const s1 = ST2.sigs.find((x: any) => x.tag === '1S1'), y1 = ST2.sigs.find((x: any) => x.tag === '1Y1'), y2 = ST2.sigs.find((x: any) => x.tag === '1Y2'), m1 = ST2.sigs.find((x: any) => x.tag === '1M1'), c1 = ST2.cyls[0];
    const bp: any = { id: 'b2', name: 'Cycle', language: 'Blocks', scanMs: 10, vars: [], ws: P.ws([P.hat('hy_start', 0, 0, [P.out(m1.id, true)]), P.hat('hy_main', 0, 100, [wait(P.inp(s1.id)), P.out(y1.id, true), wait(P.at(c1.id, '+')), delay(0.2), P.out(y1.id, false), P.out(y2.id, true), wait(P.at(c1.id, '-')), P.out(y2.id, false), delay(0.3)])]) };
    const tr = blocksToST(bp, ST2); const sp2: any = { id: 's2', name: 'Cycle ST', language: 'ST', scanMs: 10, code: tr.code, fromBlocks: tr.meta };
    const so = S.settings.value.solver as any;
    const linked = (pr: any, engine: string) => { const c = compile(pr, ST2); if (!c.ok) throw new Error(c.issues.map(i => i.text).join('; '));
      const sim: any = new CoreSim(sp, sheet, { beta: 1.4e9, rho: 870, pilotAuto: true }, so); void engine;
      const ad: any = simAdapter(sp, pr, c, sim, ST2); const rt: any = new Plc(pr, c, ST2, ad); rt.sim = {}; rt.start();
      const hook: any = (st: any) => { let k = 0; while (ad.tBase + rt.t <= st.t + 1e-9 && k < 20) { rt.sim[s1.id] = rt.t >= 0.1 - 1e-9; rt.scan(); k++; } };
      hook.nextAt = () => ad.tBase + rt.t; sim.hooks.push(hook); while (sim.t < 9 - 1e-9) sim.run(0.02, 1e9);
      return rt.events.map((e: any) => `${e.t.toFixed(4)} ${ST2.byId.get(e.id)?.tag}=${e.v}`); };
    check('s_basic_cyl cycle program translates', tr.ok, tr.missing);
    for (const eng of ['core']) { try { const a = linked(bp, eng), b = linked(sp2, eng); check(`s_basic_cyl on ${eng}: Blocks and ST give the same output changes`, a.length >= 8 && JSON.stringify(a) === JSON.stringify(b), { blocks: a, st: b }); ext['linked ' + eng] = a; }
      catch (e: any) { check(`s_basic_cyl on ${eng}: runs`, false, e.message); } } }
  // the press machine's own program
  const pid = PS.activeProgId(p)!; const mp = blocksToST(p.programs[pid], T);
  check('m01 press program translates completely (0.8), nothing missing', mp.ok && !mp.missing.length && !mp.problems.length, [...mp.missing, ...mp.problems]);
  // translation does not touch the Blocks program
  const before = JSON.stringify(p.programs[pid]); blocksToST(p.programs[pid], T); check('translating leaves the Blocks program unchanged', JSON.stringify(p.programs[pid]) === before);
  const failed = R.filter(r => !r.ok).length;
  return { summary: { checks: R.length, failed, pressMissing: mp.missing }, rows: R, ext, failed };
}
