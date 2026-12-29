// 0.8: Blocks → ST for words and bits, shift registers, arrays, TABLE, function blocks and functions. Each Blocks program
// runs on v0.8.0's TypeScript PLC runtime as Blocks, and again as its ST translation on hydra-core's ST VM, with the
// same input script, scan after scan; compared: every output change, the analog outputs every scan, the variables at
// the end and the fault (state and time). Same method as tests/engine/blocks_to_st.ts. Signals: the m01 press machine's.
import * as P from '@app/machines/prog';
import { buildMachine } from '@app/machines';
import { useCore } from '@app/engine/coresim';
import { signals } from '@app/plc/signals';
import { compile } from '@app/plc/compile';
import { Plc } from '@app/plc/runtime';
import { blocksToST } from '@app/plc/toST';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const env = (globalThis as any).process.env;
const blk = (type: string, fields: any = {}, inputs: any = {}, extra: any = {}) => ({ type, fields, inputs, ...extra }); const V = (b: any) => ({ block: b });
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
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok, info: String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 1500) });
  const p: any = buildMachine('m01_press'); const T: any = signals(p);
  const ins = T.sigs.filter((s: any) => s.dir === 'in').map((s: any) => s.id), outs = T.sigs.filter((s: any) => s.dir === 'out').map((s: any) => s.id);
  const ains = T.sigs.filter((s: any) => s.dir === 'ain').map((s: any) => s.id), aouts = T.sigs.filter((s: any) => s.dir === 'aout').map((s: any) => s.id);
  const [i0, i1, i2, i3, i4] = ins, [o0, o1, o2, o3, o4] = outs, a0 = ains[0], q0 = aouts[0];
  const vars = [P.vdef('vb', 'Flag', 'BOOL', 'FALSE'), P.vdef('vi', 'Count', 'INT', '0'), P.vdef('vf', 'Level', 'FLOAT', '1.5'), P.vdef('vg', 'Other', 'FLOAT', '0'),
    P.vdef('vh', 'Third', 'FLOAT', '0'), P.vdef('vk', 'Fourth', 'FLOAT', '0'), P.vdef('vs', 'Name', 'STRING', 'abc')];
  const VN: any = { vb: 'FLAG', vi: 'COUNT', vf: 'LEVEL', vg: 'OTHER', vh: 'THIRD', vk: 'FOURTH', vs: 'NAME' };
  const nb = (x: number) => P.n(x); const scan = V(blk('hy_clock', { WHAT: 'SCANNO' }));
  const ar = (op: string, a: any, b: any) => V(blk('math_arithmetic', { OP: op }, { A: a, B: b })); const mod = (a: any, b: any) => V(blk('hy_mod', {}, { A: a, B: b }));
  const bitop = (op: string, a: any, b: any) => V(blk('hy_bitop', { OP: op }, { A: a, B: b })), wnot = (a: any) => V(blk('hy_wnot', {}, { A: a }));
  const shift = (op: string, a: any, k: any) => V(blk('hy_shift', { OP: op }, { A: a, N: k })), bget = (a: any, k: any) => V(blk('hy_bit_get', {}, { A: a, N: k }));
  const bset = (a: any, k: any, v: any) => V(blk('hy_bit_set', {}, { A: a, N: k, V: v }));
  const onoff = (o: string, c: any) => P.ifElse(c, [P.out(o, true)], [P.out(o, false)]);
  const sbit = (nm: string, i: number) => V(blk('hy_shreg_bit', { NAME: nm }, { I: nb(i) }));
  const aget = (nm: string, i: any) => V(blk('hy_arr_get', { NAME: nm }, { I: i })), aset = (nm: string, i: any, v: any) => blk('hy_arr_set', { NAME: nm }, { I: i, V: v });
  const astat = (nm: string, op: string) => V(blk('hy_arr_stat', { NAME: nm, OP: op }));
  const fbdef = (name: string, insL: string, outsL: string, body: any[]) => ({ type: 'hy_fb_def', x: 900, y: 0, fields: { NAME: name, INS: insL, OUTS: outsL }, inputs: { STACK: { block: P.chain(body) } } });
  const fbcall = (fb: string, inst: string, args: any[]) => blk('hy_fb_call', { FB: fb, INST: inst }, Object.fromEntries(args.map((a, i) => ['IN' + i, a])));
  const fbin = (nm: string) => V(blk('hy_fb_in', { NAME: nm })), fbout = (nm: string, v: any) => blk('hy_fb_out', { NAME: nm }, { V: v }), fbget = (s: string) => V(blk('hy_fb_get', { OUT: s }));
  const timer = (name: string, IN: any, pt: any) => blk('hy_timer', { NAME: name, KIND: 'TON' }, { IN, PT: pt }), tq = (name: string) => V(blk('hy_timer_q', { NAME: name }));
  const progs: { name: string; tops: any[]; script: Script; scans: number; wsVars?: any[] }[] = [
    { name: 'words and bits (AND/OR/XOR, NOT, SHL/SHR/ROL/ROR, bit of word, set bit)', scans: 300,
      tops: [P.hat('hy_main', 0, 0, [
        P.set('vf', bitop('XOR', ar('MULTIPLY', scan, nb(37)), nb(61680))),
        P.set('vg', shift('ROL', ar('MULTIPLY', scan, nb(13)), mod(scan, nb(20)))),
        P.set('vh', ar('ADD', ar('ADD', shift('SHR', P.v('vf'), nb(3)), shift('SHL', P.v('vg'), mod(scan, nb(18)))), shift('ROR', ar('MINUS', nb(0), scan), nb(5)))),
        P.set('vk', ar('ADD', bitop('OR', P.v('vf'), nb(-3)), bitop('AND', nb(70000.7), scan))),
        P.set('vi', bset(ar('MULTIPLY', scan, nb(1000)), mod(scan, nb(34)), bget(scan, nb(2)))),
        P.set('vb', bget(ar('MINUS', nb(0), scan), mod(scan, nb(33)))),
        onoff(o0, bget(P.v('vf'), nb(4))), onoff(o1, P.v('vb')), onoff(o2, bget(bset(nb(-1), nb(31), P.F), nb(31))),
        P.aout(q0, ar('ADD', wnot(scan), shift('SHL', nb(1), nb(16)))),
      ])], script: () => { } },
    { name: 'shift register, arrays (SET, FILL, SUM / AVERAGE / MIN / MAX / index of MAX) and TABLE', scans: 500,
      tops: [blk('hy_array', { NAME: 'BUF', SIZE: 5, INIT: 2.5 }, {}, { x: 600, y: 0 }),
        P.hat('hy_main', 0, 0, [
          blk('hy_shreg', { NAME: 'SR', LEN: 4 }, { IN: P.inp(i0), CLK: P.inp(i1), RESET: P.inp(i2) }),
          onoff(o0, sbit('SR', 0)), onoff(o1, sbit('SR', 3)), onoff(o2, sbit('SR', 7)),
          aset('BUF', ar('ADD', mod(scan, nb(5)), nb(1.9)), P.ain(a0)),
          P.iff(P.inp(i3), [blk('hy_arr_fill', { NAME: 'BUF' }, { V: nb(-1) })]),
          P.set('vf', astat('BUF', 'SUM')), P.set('vg', astat('BUF', 'MAX')), P.set('vh', astat('BUF', 'IMAX')), P.set('vk', ar('ADD', astat('BUF', 'AVG'), astat('BUF', 'MIN'))),
          P.set('vi', aget('BUF', nb(3))),
          P.aout(q0, V(blk('hy_table', { XS: '0, 50, 100, 200', YS: '4, 8, 10, -20' }, { X: P.ain(a0) }))),
          onoff(o3, P.cmp(aget('BUF', ar('ADD', mod(scan, nb(5)), nb(1))), 'GT', nb(100))),
        ])],
      script: (t, s) => { s[a0] = 100 + 120 * Math.sin(t * 1.7); s[i0] = Math.floor(t / 0.17) % 3 === 0; s[i1] = Math.floor(t / 0.05) % 2 === 1; s[i2] = t > 2.0 && t < 2.08; s[i3] = t > 3.0 && t < 3.02; } },
    { name: 'array item outside the array puts the PLC into fault at the same scan', scans: 200,
      tops: [blk('hy_array', { NAME: 'A', SIZE: 5, INIT: 0 }, {}, { x: 600, y: 0 }), P.hat('hy_main', 0, 0, [P.out(o0, true), P.set('vf', aget('A', P.ain(a0))), P.out(o1, true)])],
      script: (t, s) => { s[a0] = t < 1.2 ? 3 : 9; } },
    { name: 'function blocks: two instances with their own timers and counters, an output read before the call, nested instances', scans: 600,
      tops: [
        fbdef('DEB', 'X, T', 'Q, N', [timer('TT', fbin('X'), fbin('T')), fbout('Q', tq('TT')), blk('hy_counter', { NAME: 'CC', KIND: 'CTU' }, { UP: tq('TT'), PV: nb(100) }), fbout('N', V(blk('hy_counter_cv', { NAME: 'CC' })))]),
        { ...fbdef('PULSE', 'X', 'P', [fbout('P', P.edge(fbin('X')))]), y: 300 },
        { ...fbdef('TWO', 'A, B', 'Y', [fbcall('PULSE', 'PA', [fbin('A')]), fbcall('PULSE', 'PB', [fbin('B')]), fbout('Y', P.or(fbget('PA/P'), fbget('PB/P')))]), y: 500 },
        P.hat('hy_main', 0, 0, [
          onoff(o4, fbget('D1/Q')),
          fbcall('DEB', 'D1', [P.inp(i0), nb(0.2)]), fbcall('DEB', 'D2', [P.inp(i1), nb(0.35)]),
          onoff(o0, fbget('D1/Q')), onoff(o1, fbget('D2/Q')), P.set('vf', ar('ADD', fbget('D1/N'), ar('MULTIPLY', nb(10), fbget('D2/N')))),
          fbcall('PULSE', 'P1', [P.inp(i2)]), P.iff(fbget('P1/P'), [P.change('vi', nb(1))]),
          fbcall('TWO', 'T1', [P.inp(i3), P.inp(i4)]), onoff(o2, fbget('T1/Y')), P.iff(fbget('T1/Y'), [P.change('vg', nb(1))]),
        ])],
      script: (t, s) => { s[i0] = Math.floor(t / 0.45) % 2 === 0; s[i1] = Math.floor(t / 0.6) % 3 !== 0; s[i2] = Math.floor(t / 0.13) % 2 === 0; s[i3] = Math.floor(t / 0.21) % 2 === 0; s[i4] = Math.floor(t / 0.34) % 3 === 1; } },
    { name: 'functions: with arguments, nested, with a result', scans: 300,
      wsVars: [{ id: 'pa1', name: 'n' }, { id: 'pa2', name: 'x' }, { id: 'pa3', name: 'on' }],
      tops: [
        { type: 'procedures_defnoreturn', x: 900, y: 0, fields: { NAME: 'bump' }, extraState: { params: [{ name: 'n', id: 'pa1' }] },
          inputs: { STACK: { block: P.chain([P.change('vi', V(blk('variables_get', { VAR: { id: 'pa1' } }))), blk('procedures_callnoreturn', {}, { ARG0: P.cmp(P.v('vi'), 'GT', nb(50)) }, { extraState: { name: 'light', params: ['on'] } })]) } } },
        { type: 'procedures_defnoreturn', x: 900, y: 200, fields: { NAME: 'light' }, extraState: { params: [{ name: 'on', id: 'pa3' }] },
          inputs: { STACK: { block: P.chain([onoff(o3, V(blk('variables_get', { VAR: { id: 'pa3' } })))]) } } },
        { type: 'procedures_defreturn', x: 900, y: 400, fields: { NAME: 'sq' }, extraState: { params: [{ name: 'x', id: 'pa2' }] },
          inputs: { RETURN: ar('MULTIPLY', V(blk('variables_get', { VAR: { id: 'pa2' } })), V(blk('variables_get', { VAR: { id: 'pa2' } }))) } },
        P.hat('hy_main', 0, 0, [
          blk('procedures_callnoreturn', {}, { ARG0: nb(2) }, { extraState: { name: 'bump', params: ['n'] } }),
          P.iff(P.inp(i0), [blk('procedures_callnoreturn', {}, { ARG0: mod(scan, nb(3)) }, { extraState: { name: 'bump', params: ['n'] } })]),
          P.set('vf', ar('ADD', V(blk('procedures_callreturn', {}, { ARG0: P.ain(a0) }, { extraState: { name: 'sq', params: ['x'] } })), V(blk('procedures_callreturn', {}, { ARG0: nb(2) }, { extraState: { name: 'sq', params: ['x'] } })))),
          P.iff(P.cmp(P.v('vi'), 'GT', nb(400)), [P.set('vi', nb(0))]),
        ])],
      script: (t, s) => { s[a0] = 10 * Math.cos(t * 3); s[i0] = Math.floor(t / 0.3) % 2 === 0; } },
  ];
  const ext: any = {};
  for (const g of progs) {
    const blocksProg: any = { id: 'b1', name: 'Test', language: 'Blocks', scanMs: 10, vars, ws: { ...P.ws(g.tops), ...(g.wsVars ? { variables: g.wsVars } : {}) } };
    const tr = blocksToST(blocksProg, T);
    if (!tr.ok) { check(`${g.name}: translates`, false, { missing: tr.missing, problems: tr.problems }); continue; }
    const stProg: any = { id: 's1', name: 'Test ST', language: 'ST', scanMs: 10, code: tr.code, fromBlocks: tr.meta };
    if (env.DUMP) fs.writeFileSync(env.DUMP + '-' + progs.indexOf(g) + '.st', tr.code);
    let A: any, B: any;
    try { A = runProg(blocksProg, T, g.script, g.scans); } catch (e: any) { check(`${g.name}: Blocks runs`, false, e.message); continue; }
    try { B = runProg(stProg, T, g.script, g.scans); } catch (e: any) { check(`${g.name}: ST compiles and runs`, false, { err: e.message }); continue; }
    const firstDiff = (x: string[], y: string[]) => { for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return { i, blocks: x[i], st: y[i] }; return null; };
    check(`${g.name}: same output changes (time and value)`, JSON.stringify(A.events) === JSON.stringify(B.events), { n: [A.events.length, B.events.length], first: firstDiff(A.events, B.events) });
    check(`${g.name}: same analog outputs every scan`, JSON.stringify(A.aos) === JSON.stringify(B.aos), firstDiff(A.aos, B.aos));
    const stv: any = {}; (B.c as any).stVars?.().forEach((x: any) => { stv[x.name] = x.value; });
    const vd = vars.filter(v => { const a = A.v[v.id], b = stv[VN[v.id]]; return typeof a === 'number' ? !(Math.abs(a - +b) <= 1e-9 * Math.max(1, Math.abs(a))) : String(a) !== String(b); });
    check(`${g.name}: same variables at the end`, !vd.length, { blocks: A.v, st: Object.fromEntries(vars.map(v => [v.id, stv[VN[v.id]]])) });
    check(`${g.name}: same fault time`, A.faultAt === B.faultAt && A.state === B.state, { blocks: [A.state, A.faultAt, A.fault], st: [B.state, B.faultAt, B.fault] });
    check(`${g.name}: something happened`, A.events.length > 0 || A.aos.length > 0, A.events.length);
    ext[g.name] = { events: A.events.length, lines: tr.code.split('\n').length, blocksFault: A.fault, stFault: B.fault };
  }
  // refused on purpose: an instance that keeps an EDGE memory, called from two places (ST would give each place its own memory)
  { const tops = [{ type: 'hy_fb_def', x: 900, y: 0, fields: { NAME: 'PULSE', INS: 'X', OUTS: 'P' }, inputs: { STACK: { block: fbout('P', P.edge(fbin('X'))) } } },
      P.hat('hy_main', 0, 0, [fbcall('PULSE', 'P1', [P.inp(i0)]), fbcall('PULSE', 'P1', [P.inp(i1)])])];
    const tr = blocksToST({ id: 'b9', name: 'Twice', language: 'Blocks', scanMs: 10, vars: [], ws: P.ws(tops) } as any, T);
    check('one instance with an EDGE called from two places is refused, with the reason', !tr.ok && tr.missing.some(m => /two places/.test(m)), tr.missing); }
  // the press program still translates completely
  const PS = await import('@app/plc/state'); const pid = PS.activeProgId(p)!; const mp = blocksToST(p.programs[pid], T);
  check('m01 press program still translates completely', mp.ok && !mp.missing.length, [...mp.missing, ...mp.problems]);
  const failed = R.filter(r => !r.ok).length;
  return { summary: { checks: R.length, failed }, rows: R, ext, failed };
}
