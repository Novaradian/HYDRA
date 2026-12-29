// Structured Text programs (milestone M3). v0.8.0 kept an ST program as text only: opening it turned it into an empty
// Blocks program. Now an ST program runs on hydra-core's Structured Text VM (Rust, inside the WebAssembly file), through
// the same PLC runtime as Blocks programs: same Run / Stop / E-stop, same I/O link to the circuit (either engine), same
// event log and trend. The circuit's tags are visible in the program under ST names (see stName), so a program can use
// them without declaring them; AT %I0.0 / %Q0.0 declarations are connected to the PLC address of the same name.
import type { Compiled, PIssue, Program } from './compile';
import type { SigTable } from './signals';
import { coreHandle } from '../engine/corehandle';
import type { FromBlocks } from './toST';
import { coerce } from './runtime';

/** circuit tag -> ST name: upper case, other characters become _, a leading digit gets a _ in front (1Y1 -> _1Y1) */
export const stName = (tag: string) => { const s = String(tag).toUpperCase().replace(/[^A-Z0-9_]/g, '_'); return /^[0-9]/.test(s) ? '_' + s : s; };
const normAddr = (a: string) => String(a || '').toUpperCase().replace(/^%/, '').replace(/^([IQ])X/, '$1').replace(/^([IQ])W/, '$1W');

export type StIo = { name: string; id: string; kind: 'in' | 'out' | 'ain' | 'aout' | 'cyl'; type: 'BOOL' | 'REAL'; end?: 'p' | 'm'; tag: string; addr?: string };

/** every circuit signal the program can use, with its ST name */
export function stIo(t: SigTable): StIo[] {
  const out: StIo[] = []; const seen = new Set<string>();
  const add = (x: StIo) => { if (!x.name || seen.has(x.name)) return; seen.add(x.name); out.push(x); };
  t.sigs.forEach(s => add({ name: stName(s.tag), id: s.id, kind: s.dir, type: s.dir === 'in' || s.dir === 'out' ? 'BOOL' : 'REAL', tag: s.tag, addr: s.addr }));
  t.cyls.forEach(c => { add({ name: stName(c.tag) + '_PLUS', id: c.id, kind: 'cyl', end: 'p', type: 'BOOL', tag: c.tag + ' +' }); add({ name: stName(c.tag) + '_MINUS', id: c.id, kind: 'cyl', end: 'm', type: 'BOOL', tag: c.tag + ' −' }); });
  return out;
}

const words = (src: string) => { const w = new Set<string>(); String(src).replace(/\(\*[\s\S]*?\*\)|\/\/.*$/gm, ' ').replace(/'[^']*'/g, ' ').replace(/[A-Za-z_][A-Za-z0-9_]*/g, m => { w.add(m.toUpperCase()); return m; }); return w; };

type Conn = { io: StIo; key: string }; // key = the name the VM knows it by (an ST name or an %address)

/** compile an ST program into the object the PLC runtime runs (same shape as a Blocks program) */
export function compileST(prog: Program, t: SigTable): Compiled {
  const issues: PIssue[] = []; const used = new Set<string>(); const src = prog.code || '';
  const fail = (text: string, level: PIssue['level'] = 'err'): Compiled => { issues.push({ level, text }); return { ok: false, issues, js: '', fn: null, hats: {}, conds: {}, seqs: [], timers: [], counters: [], used, stmts: 0 }; };
  const core = coreHandle.core;
  if (!core?.vm) { coreHandle.load?.(); return fail('Structured Text runs on the new engine, which is still loading — check again in a moment.', 'info'); }
  if (!src.trim()) return fail('The program is empty.');
  const io = stIo(t); const w = words(src);
  const ext = io.filter(x => w.has(x.name));
  let vars: any[] = [];
  try { const vm = core.vm(src, ext.map(x => [x.name, x.type] as [string, string])); vars = vm.vars0; vm.free(); }
  catch (e: any) { String(e?.message || e).split('\n').filter(Boolean).forEach(x => issues.push({ level: 'err', text: x })); return { ok: false, issues, js: '', fn: null, hats: {}, conds: {}, seqs: [], timers: [], counters: [], used, stmts: 0 }; }
  const conns: Conn[] = [];
  const glob = new Set(vars.filter(v => v.prog === '').map(v => v.name));
  ext.forEach(x => {
    const shadow = vars.find(v => v.prog !== '' && v.name === x.name);
    if (shadow) issues.push({ level: 'warn', text: `${x.name} is declared inside ${shadow.prog}, so it is a plain variable there and not the circuit's ${x.tag}` });
    if (glob.has(x.name)) { conns.push({ io: x, key: x.name }); used.add(x.id); }
  });
  // AT %I… / %Q… declarations: connect to the signal with that PLC address
  vars.filter(v => v.at).forEach(v => {
    const a = normAddr(v.at); const x = io.find(s => s.addr && normAddr(s.addr) === a && s.kind !== 'cyl');
    if (!x) { issues.push({ level: 'warn', text: `${v.name} AT ${v.at}: no circuit signal has the address ${a}` }); return; }
    if ((x.kind === 'out' || x.kind === 'aout') !== /^Q/.test(a)) issues.push({ level: 'warn', text: `${v.name} AT ${v.at}: ${x.tag} is ${x.kind === 'out' || x.kind === 'aout' ? 'an output' : 'an input'}` });
    conns.push({ io: x, key: v.at }); used.add(x.id);
  });
  const outs = conns.filter(c => c.io.kind === 'out' || c.io.kind === 'aout');
  const ins = conns.filter(c => !(c.io.kind === 'out' || c.io.kind === 'aout'));
  const twice = outs.map(c => c.io.id).filter((id, i, a) => a.indexOf(id) !== i);
  twice.forEach(id => issues.push({ level: 'warn', text: `${t.byId.get(id)?.tag || id} is connected to two variables — the last one wins` }));
  const stmts = (src.match(/;/g) || []).length;
  issues.unshift({ level: 'ok', text: `Structured Text compiled: ${vars.filter(v => v.prog !== '').length} variables, ${conns.length} connected to the circuit` });
  const fbw = ((prog as any).fromBlocks?.aouts || []) as string[]; // translated from Blocks: an analog output is written only once the program has set it
  const getKeys = [...outs.map(c => c.key), ...fbw.map(n => '__W_' + n)];
  let live: any = null; // the VM of the current run (a new one, with fresh memory, at every Run)
  const fn = ($: any) => {
    try { live?.free(); } catch { /* already gone */ }
    const vm = live = core.vm!(src, ext.map(x => [x.name, x.type] as [string, string]));
    const read = (c: Conn) => c.io.kind === 'in' ? $.i(c.io.id) : c.io.kind === 'cyl' ? !!$.cyl(c.io.id, c.io.end) : $.a(c.io.id);
    let marks = '';
    const breaks = () => { const l = $.stLines ? $.stLines() : []; const k = l.join(','); if (k !== marks && vm.setBreaks) { vm.setBreaks(l); marks = k; } };
    // a program translated from Blocks (plc/toST.ts) gets the runtime's time, scan number and scan period every scan,
    // switches its outputs off on E-STOP when the Blocks program did, and starts its MAIN LOOP stacks again after a reset
    const fb = (prog as any).fromBlocks as FromBlocks | undefined;
    let restart = false, clear = false;
    function* main() {
      const set: Record<string, any> = {}; ins.forEach(c => { set[c.key] = read(c); });
      if (fb) { set.__T = $.t; set.__N = $.scanNo; set.__DT = $.dt;
        if (restart) { fb.pcs.filter(p => p.startsWith('__M')).forEach(p => { set[p] = 0; }); restart = false; }
        if (clear) { fb.stores.forEach(n => { set['__S_' + n] = false; set['__A_' + n] = false; }); fb.aouts.forEach(n => { set[n] = 0; }); clear = false; } }
      breaks();
      let r = vm.scan($.t, set, getKeys);
      // a breakpoint: the VM stops mid-scan, the runtime pauses (and with it the machine, at this scan's time);
      // on resume the scan goes on from the same statement and its outputs are written as usual
      while (r.paused && !r.fault) { $.stAt?.(r.paused.line); yield 1; $.stAt?.(null); breaks(); r = vm.resume(getKeys); }
      if (r.fault) throw new Error(r.fault);
      outs.forEach(c => { const v = r.get[c.key]; if (fb && c.io.kind === 'aout' && fbw.includes(c.key) && !r.get['__W_' + c.key]) return; if (c.io.kind === 'out') $.set(c.io.id, !!v, 'st'); else $.aset(c.io.id, typeof v === 'number' ? v : +v || 0); });
    }
    if (!fb) return { hy_main: [main] };
    if (fb.v === 2) return v2($, vm, fb as FromBlocks, read, ins, outs, breaks);
    return { hy_main: [main], hy_reset: [function* () { if ($.state === 'estop' || $.state === 'fault') restart = true; }], ...(fb.estopOff ? { hy_estop: [function* () { $.allOff(); clear = true; }] } : {}) };
  };
  const fbm = (prog as any).fromBlocks as FromBlocks | undefined;
  const c: Compiled & { stVars?: () => any[] } = { ok: true, issues, js: '', fn, hats: {}, conds: {}, seqs: fbm?.v === 2 ? fbm.seqs || [] : [], timers: [], counters: [], used, stmts };
  c.stVars = () => { try { return live ? live.vars() : vars; } catch { return vars; } };
  return c;
}

// ---------- a program translated from Blocks by the 0.8 translator (FromBlocks v: 2) ----------
// The ST VM runs the program; the runtime stays the one that owns outputs, alarms, the message, the mode and the state the
// Watch, the operator panel and the machine strip show. Before each VM scan the runtime passes in time, variables, mode and
// the alarm list as the program can see it; after it, everything the program changed is copied back (alarms replayed in the
// order they happened). E-STOP, RESET and FAULT run as one extra VM scan with __HAT = 1, 2, 3, when the runtime raises them.
function v2($: any, vm: any, fb: FromBlocks, read: (c: Conn) => any, ins: Conn[], outs: Conn[], breaks: () => void) {
  const rt = $._rt; const idOf = new Map(outs.map(c => [c.key, c.io.id])); const sig = (n: string) => idOf.get(n);
  const codes = fb.codes || [], vars = fb.vars || [];
  const known = new Set(codes);
  const keys: string[] = ['__EV', '__MSG', '__MSGN', '__MODE'];
  fb.stores.forEach(n => keys.push('__S_' + n, '__A_' + n, '__AO_' + n, '__WC_' + n));
  fb.aouts.forEach(n => keys.push(n, '__W_' + n));
  vars.forEach(v => keys.push(v.name));
  (fb.seqv || []).forEach(q => keys.push(q.v + '_EX', q.v + '_CUR', q.v + '_T0', q.v + '_INI', q.v + '_CH'));
  (fb.pids || []).forEach(p => keys.push(...['EX', 'I', 'PV1', 'OK', 'OUT', 'E', 'SP', 'PV'].map(x => p.v + '_' + x)));
  (fb.timers || []).forEach(x => keys.push(...['IN', 'Q', 'ET', 'T0', 'SC', 'PT'].map(y => x.v + '_' + y)));
  (fb.counters || []).forEach(x => keys.push(...['CV', 'PV', 'Q', 'UP', 'DN', 'NEW'].map(y => x.v + '_' + y)));
  (fb.waits || []).forEach(w => keys.push(w.v + '_SI'));
  let msgN = 0;
  const vmVal = (type: string, x: any) => type === 'BOOL' ? !!x : type === 'INT' ? Math.trunc(typeof x === 'boolean' ? +x : +x || 0) : type === 'STRING' ? String(x ?? '') : (typeof x === 'boolean' ? +x : +x || 0);
  // "written twice in one scan" works like the Blocks runtime's write map: it starts empty at every fresh scan, so the VM's
  // write flags are cleared when the last VM run belonged to an earlier scan (Reset runs between scans and sees the last one)
  let wcScan = -1;
  const setFor = (hat: number) => {
    const own = hat === 2 ? $.scanNo - 1 : $.scanNo; const clr = wcScan !== own; wcScan = own;
    const set: Record<string, any> = { __T: $.t, __N: $.scanNo, __DT: $.dt, __HAT: hat, __MODE: rt.mode, __WCLR: clr };
    if (hat === 0) ins.forEach(c => { set[c.key] = read(c); });
    vars.forEach(v => { if (rt.v[v.id] !== undefined) set[v.name] = vmVal(v.type, rt.v[v.id]); });
    codes.forEach((c, j) => { let act = false, un = false, f = false; rt.alarms.forEach((a: any) => { if (a.code !== c) return; if (a.active) { act = true; f = a.sev === 'F'; } if (!a.acked) un = true; }); set['__AC' + j] = act; set['__AU' + j] = un; set['__AF' + j] = f; });
    (fb.queries || []).forEach(q => { const o = rt.alarms.filter((a: any) => !known.has(a.code) && a.code.startsWith(q.p));
      set[q.v] = q.w === 'COUNT' ? o.filter((a: any) => a.active).length : q.w === 'UNACK' ? o.some((a: any) => !a.acked) : o.some((a: any) => a.active && (q.w !== 'FAULT' || a.sev === 'F')); });
    return set;
  };
  const apply = (g: Record<string, any>, partial: boolean) => {
    fb.stores.forEach(n => { const id = sig(n); if (!id) return; if (id in rt.store || g['__WC_' + n]) rt.store[id] = !!g['__S_' + n]; if (g[(partial ? '__A_' : '__AO_') + n]) rt.nAct.add(id); });
    fb.aouts.forEach(n => { const id = sig(n); if (id && g['__W_' + n]) rt.aout[id] = typeof g[n] === 'number' ? g[n] : +g[n] || 0; });
    vars.forEach(v => { if (v.name in g) rt.v[v.id] = coerce(v as any, g[v.name]); });
    if (typeof g.__MODE === 'string') rt.mode = g.__MODE;
    if (g.__MSGN !== msgN) { msgN = g.__MSGN; rt.message = g.__MSG; }
    String(g.__EV || '').split(';').filter(Boolean).forEach(e => { const k = +e.slice(1);
      switch (e[0]) {
        case 'a': { const s = fb.sites![k]; rt.addAlarm(s.code, s.sev, s.text); break; }
        case 'c': rt.clearAlarm(fb.sites![k].code); break;
        case 's': { const w = fb.waits![k]; rt.addAlarm('W-STALL:' + w.id, 'W', `Stalled ${Math.round(rt.t - (+g[w.v + '_SI'] || 0))} s waiting for ${w.cond}`); break; }
        case 'z': rt.clearAlarm('W-STALL:' + fb.waits![k].id); break;
        case 'w': { const id = sig(fb.w2w![k]); if (id) { rt.multiWrite.add(id); rt.addAlarm('W-2W:' + id, 'W', `${rt.sigs.byId.get(id)?.tag || id} is written twice in one scan — the last write wins`); } break; }
        case 'k': rt.alarms.forEach((a: any) => { if (a.code.startsWith(fb.acks![k])) a.acked = true; }); break;
      } });
    (fb.seqv || []).forEach(q => { if (!g[q.v + '_EX']) { delete rt.seqs[q.name]; return; } const nm = (i: number) => i === 0 ? '__END' : q.steps[i - 1] ?? '';
      rt.seqs[q.name] = { cur: nm(g[q.v + '_CUR']), nxt: null, t0: g[q.v + '_T0'], init: nm(g[q.v + '_INI']), changed: g[q.v + '_CH'] }; });
    (fb.pids || []).forEach(p => { if (!g[p.v + '_EX']) { delete rt.pids[p.name]; return; } const G = (x: string) => g[p.v + '_' + x];
      rt.pids[p.name] = { i: G('I'), pv1: G('OK') ? G('PV1') : NaN, out: G('OUT'), e: G('E'), sp: G('SP'), pv: G('PV') }; });
    (fb.timers || []).forEach(x => { const G = (y: string) => g[x.v + '_' + y]; if (!(G('SC') >= 0)) return; rt.timers[x.name] = { kind: x.kind, IN: !!G('IN'), Q: !!G('Q'), ET: G('ET'), PT: G('PT'), t0: G('T0'), sc: G('SC') }; });
    (fb.counters || []).forEach(x => { const G = (y: string) => g[x.v + '_' + y]; if (G('NEW')) return; rt.counters[x.name] = { kind: x.kind, CV: G('CV'), PV: G('PV'), Q: !!G('Q'), QD: G('CV') <= 0, up: !!G('UP'), dn: !!G('DN') }; });
  };
  // one VM scan for an event (E-STOP, RESET, FAULT): runs to the end
  const event = (hat: number, extra?: Record<string, any>) => function* () {
    const r = vm.scan($.t, { ...setFor(hat), ...(extra || {}) }, keys, true);
    apply(r.get || {}, !!r.fault); if (r.fault) throw new Error(r.fault);
  };
  function* main() {
    breaks();
    let r = vm.scan($.t, setFor(0), keys, true);
    while (r.paused && !r.fault) { $.stAt?.(r.paused.line); yield 1; $.stAt?.(null); breaks(); r = vm.resume(keys); }
    if (r.fault) { apply(r.get || {}, true); throw new Error(r.fault); }
    apply(r.get || {}, false);
  }
  return {
    hy_main: [main],
    hy_estop: [event(1)],
    // after an E-stop or a fault the MAIN LOOP / TASK stacks start again from the top
    hy_reset: [function* () { const restart = $.state === 'estop' || $.state === 'fault'; const x: Record<string, any> = {}; if (restart) fb.pcs.filter(p => p.startsWith('__M')).forEach(p => { x[p] = 0; }); yield* event(2, x)(); }],
    hy_fault: [event(3)]
  } as any;
}
