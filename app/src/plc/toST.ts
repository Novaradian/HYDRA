// Blocks → Structured Text (retry loop after M6). The spec asks that every Blocks program can be shown as ST and run on
// hydra-core's ST VM. This first version translates the blocks below; a program that uses any other block is not
// translated, and the list says which blocks are missing. Nothing changes the Blocks program: the translation is a new
// ST program next to it, so the user keeps the Blocks version and chooses which one runs.
//
// How the meaning is kept (v0.8.0's PLC runtime, plc/runtime.ts, is the reference):
// - ON START runs first, scan after scan, until it ends; then every MAIN LOOP / TASK stack runs once per scan.
//   A stack that waits (WAIT UNTIL, DELAY) keeps its place: each stack becomes a small state machine (CASE on a step
//   number) that stops at a wait and goes on from there at the next scan, as the Blocks generators do.
// - Program time, scan number and scan period come from the runtime every scan (__T, __N, __DT), so timers, TRUE FOR,
//   DELAY, RAMP, FILTER and BLINK use exactly the runtime's numbers.
// - Blocks math is floating point: numbers are LREAL; an INT variable stores the value cut toward zero, as Blocks does.
// - AND / OR only evaluate the right side when needed (Blocks uses JavaScript && and ||), which matters for TRUE FOR and
//   EDGE blocks inside them. Division and MOD by zero, and the root of a negative number, put the PLC into fault.
// - Outputs: SET OUTPUT keeps the value; ACTIVATE turns the output on for this scan only, as in Blocks.
// - ON E-STOP may hold ALL OUTPUTS OFF (or nothing); ON RESET and ON FAULT must be empty. After a reset the MAIN LOOP
//   stacks start again from the top, as in Blocks.
import type { Program, Var, SeqInfo } from './compile';
import type { SigTable } from './signals';
import { HUMAN, compile as compileBlocks, listOf, FB_IO } from './compile';
import { stName } from './st';

// v: 2 = the 0.8 translation (sequences, PID, alarms, messages, modes and E-STOP / RESET / FAULT bodies); the runtime
// mirrors the program's state into the Watch, panel and machine strip through the lists below.
export type FromBlocks = { prog: string; estopOff: boolean; pcs: string[]; stores: string[]; aouts: string[]; v?: 2;
  vars?: { id: string; name: string; type: string }[]; codes?: string[]; sites?: { code: string; sev: string; text: string }[]; acks?: string[];
  queries?: { p: string; w: string; v: string }[]; waits?: { id: string; cond: string; v: string }[]; seqs?: SeqInfo[]; seqv?: { name: string; v: string; steps: string[] }[];
  pids?: { name: string; v: string }[]; timers?: { name: string; v: string; kind: string }[]; counters?: { name: string; v: string; kind: string }[]; w2w?: string[] };
export type ToST = { ok: boolean; code: string; missing: string[]; problems: string[]; meta: FromBlocks };

const kid = (b: any, name: string) => b?.inputs?.[name]?.block || b?.inputs?.[name]?.shadow || null;
const fld = (b: any, name: string) => { const v = b?.fields?.[name]; return v && typeof v === 'object' ? v.id ?? v.name : v; };
const lit = (x: number) => { if (!isFinite(x)) return '0.0'; const s = String(x); return /[.eE]/.test(s) ? (s.includes('e') && !s.includes('.') ? s.replace(/e/, '.0E') : s.toUpperCase()) : s + '.0'; };
const strLit = (s: string) => "'" + String(s).replace(/\$/g, '$$$$').replace(/'/g, "$$'").replace(/\n/g, '$N') + "'";
const RESERVED = new Set('ABS ACOS AND ARRAY ASIN AT ATAN BOOL BY CASE CONCAT CONSTANT COS CTD CTU CTUD DINT DO ELSE ELSIF END_CASE END_FOR END_FUNCTION END_FUNCTION_BLOCK END_IF END_PROGRAM END_REPEAT END_VAR END_WHILE EXIT EXP F_TRIG FALSE FOR FUNCTION FUNCTION_BLOCK IF INT LEN LIMIT LN LOG LREAL MAX MIN MOD NOT OF OR PID PROGRAM PT1 R_TRIG RAMP REAL REPEAT RETURN ROUND RS SEL SIN SINT SQRT SR STRING THEN TIME TO TOF TON TP TRUE TRUNC UDINT UINT UNTIL USINT VAR VAR_GLOBAL VAR_INPUT VAR_IN_OUT VAR_OUTPUT VAR_TEMP WHILE WORD XOR'.split(' '));

export const STMT_OK = ['controls_if', 'controls_repeat_ext', 'controls_whileUntil', 'hy_wait', 'hy_delay', 'hy_out', 'hy_act', 'hy_aout', 'hy_var_set', 'hy_var_change', 'hy_latch', 'hy_timer', 'hy_tonr', 'hy_counter', 'hy_counter_reset', 'hy_comment',
  'hy_outs_off', 'hy_seq', 'hy_goto', 'hy_seq_reset', 'hy_seq_hold', 'hy_par', 'hy_pid', 'hy_message', 'hy_alarm', 'hy_alarm_ack', 'hy_mode_sel', 'hy_mode_set',
  'hy_shreg', 'hy_array', 'hy_arr_set', 'hy_arr_fill', 'hy_fb_call', 'hy_fb_out', 'procedures_callnoreturn'];
export const EXPR_OK = ['text', 'logic_boolean', 'logic_negate', 'logic_operation', 'hy_xor', 'logic_compare', 'hy_between', 'math_number', 'math_arithmetic', 'math_single', 'math_round', 'hy_mod', 'hy_minmax', 'hy_scale', 'hy_limit', 'hy_normx', 'hy_scalex', 'hy_var_get', 'hy_in', 'hy_out_state', 'hy_cyl', 'hy_analog', 'hy_timer_q', 'hy_timer_et', 'hy_counter_q', 'hy_counter_cv', 'hy_for', 'hy_edge', 'hy_clock', 'hy_window', 'hy_hyst', 'hy_deadband', 'hy_sel', 'hy_ramp', 'hy_filter', 'hy_blink',
  'hy_step_active', 'hy_step_time', 'hy_seq_done', 'hy_par_done', 'hy_pid_out', 'hy_alarm_group', 'hy_alarm_count', 'hy_mode_is',
  'hy_bitop', 'hy_wnot', 'hy_shift', 'hy_bit_get', 'hy_bit_set', 'hy_shreg_bit', 'hy_arr_get', 'hy_arr_stat', 'hy_table', 'hy_fb_in', 'hy_fb_get', 'procedures_callreturn', 'variables_get'];
const HAT_OK = ['hy_start', 'hy_main', 'hy_task', 'hy_estop', 'hy_reset', 'hy_fault'];

type E = { pre: string; v: string; ty: 'b' | 'n' | 's' };

/** the Structured Text program made from a Blocks program (Export > Structured Text copy): it keeps the E-stop input, the stall
 *  time, the loop limit, the sheet it runs with and the variables (the operator panel reads them by id) */
export function stProgramFrom(pr: Program, r: ToST, id: string, name: string): Program {
  return { id, name, language: 'ST', code: r.code, scanMs: pr.scanMs || 10, fromBlocks: r.meta, ...(pr.vars ? { vars: JSON.parse(JSON.stringify(pr.vars)) } : {}),
    ...(pr.estop ? { estop: pr.estop, estopNc: pr.estopNc } : {}), ...(pr.stall != null ? { stall: pr.stall } : {}), ...(pr.loopLimit != null ? { loopLimit: pr.loopLimit } : {}), ...(pr.sheet ? { sheet: pr.sheet } : {}) };
}
export function blocksToST(prog: Program, t: SigTable): ToST {
  const missing = new Set<string>(), problems: string[] = [];
  const meta: FromBlocks = { prog: prog.id, estopOff: false, pcs: [], stores: [], aouts: [], v: 2, vars: [], codes: [], sites: [], acks: [], queries: [], waits: [], seqs: [], seqv: [], pids: [], timers: [], counters: [], w2w: [] };
  const bc = (() => { try { return compileBlocks(prog, t); } catch { return null; } })(); // the Blocks compiler's view: wait texts and the sequence list for the Watch
  const tops: any[] = prog.ws?.blocks?.blocks || [];
  const decl: string[] = []; const declared = new Set<string>();
  const D = (name: string, type: string, init?: string) => { if (declared.has(name)) return name; declared.add(name); decl.push(`    ${name} : ${type}${init != null ? ' := ' + init : ''};`); return name; };
  let k = 0; const nk = () => ++k;
  // ---- names ----
  const used = new Set<string>(); const ioName = new Map<string, string>(); t.sigs.forEach(s => used.add(stName(s.tag))); t.cyls.forEach(c => { used.add(stName(c.tag) + '_PLUS'); used.add(stName(c.tag) + '_MINUS'); });
  const varName = new Map<string, string>(); const vars = new Map<string, Var>((prog.vars || []).map(v => [v.id, v]));
  (prog.vars || []).forEach(v => { let n = String(v.name).toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^(?=[0-9])/, 'V_').replace(/^_+/, 'V_'); if (!n) n = 'V'; let m = n, i = 1; while (used.has(m) || RESERVED.has(m)) m = n + '_' + (++i); used.add(m); varName.set(v.id, m);
    const ty = v.type === 'BOOL' ? 'BOOL' : v.type === 'INT' ? 'DINT' : v.type === 'STRING' ? 'STRING' : 'LREAL';
    const init = v.type === 'BOOL' ? (/^(true|1)$/i.test(String(v.init).trim()) ? 'TRUE' : 'FALSE') : v.type === 'STRING' ? strLit(v.init ?? '') : v.type === 'INT' ? String(Math.trunc(+v.init || 0)) : lit(+v.init || 0);
    D(m, ty, init); meta.vars!.push({ id: v.id, name: m, type: v.type }); });
  const sig = (id: string, dirs: string[], what: string) => { const s = t.byId.get(id); if (!s || !dirs.includes(s.dir)) { problems.push(`${what}: no such ${dirs.join('/')} signal`); return null; } const n = stName(s.tag); ioName.set(id, n); return n; };
  const store = (n: string) => { if (!meta.stores.includes(n)) { meta.stores.push(n); D('__S_' + n, 'BOOL', 'FALSE'); D('__A_' + n, 'BOOL', 'FALSE'); D('__AO_' + n, 'BOOL', 'FALSE'); D('__WC_' + n, 'BOOL', 'FALSE'); D('__MW_' + n, 'BOOL', 'FALSE'); } return n; };
  // ---- alarms: the runtime's alarm list stays the reference. Before every scan the runtime tells the program, for each alarm
  // code the program can meet, whether an entry is active, unacknowledged and a fault; the program keeps that up to date
  // inside the scan (so Alarm group / Number of alarms see an alarm raised earlier in the same scan, as in Blocks) and
  // records each raise / clear in __EV, which the runtime replays in order after the scan.
  D('__EV', 'STRING', "''"); D('__MSG', 'STRING', "''"); D('__MSGN', 'DINT', '0'); D('__MODE', 'STRING', "'OFF'"); D('__NOP', 'BOOL', 'FALSE');
  const acode = (c: string) => { let j = meta.codes!.indexOf(c); if (j < 0) { j = meta.codes!.length; meta.codes!.push(c); D(`__AC${j}`, 'BOOL', 'FALSE'); D(`__AU${j}`, 'BOOL', 'FALSE'); D(`__AF${j}`, 'BOOL', 'FALSE'); } return j; };
  const ev = (e: string) => `__EV := CONCAT(__EV, '${e};');`;
  const raise = (j: number, f: boolean, e: string) => `IF NOT __AC${j} THEN __AC${j} := TRUE; __AU${j} := TRUE; __AF${j} := ${f ? 'TRUE' : 'FALSE'}; END_IF; ${ev(e)}\n`;
  const drop = (j: number, e: string) => `__AC${j} := FALSE; ${ev(e)}\n`;
  const aout = (n: string) => { if (!meta.aouts.includes(n)) { meta.aouts.push(n); D('__W_' + n, 'BOOL', 'FALSE'); } return n; }; // __W_: set once the program has written it (Blocks writes no value before that)
  const timers = new Set<string>(), counters = new Set<string>();
  const tName = (n: string) => '__TI_' + String(n).replace(/[^\w]/g, '_') + '_' + [...String(n)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
  const cName = (n: string) => '__CO_' + String(n).replace(/[^\w]/g, '_') + '_' + [...String(n)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
  const timer = (n0: string) => { const n = ipfx + n0; const b = tName(n); if (!timers.has(n)) { timers.add(n); D(b + '_IN', 'BOOL', 'FALSE'); D(b + '_Q', 'BOOL', 'FALSE'); D(b + '_ET', 'LREAL', '0.0'); D(b + '_T0', 'LREAL', '0.0'); D(b + '_SC', 'LREAL', '-9.0'); D(b + '_PT', 'LREAL', '0.0'); } return b; };
  const counter = (n0: string) => { const n = ipfx + n0; const b = cName(n); if (!counters.has(n)) { counters.add(n); D(b + '_CV', 'DINT', '0'); D(b + '_PV', 'DINT', '0'); D(b + '_Q', 'BOOL', 'FALSE'); D(b + '_UP', 'BOOL', 'FALSE'); D(b + '_DN', 'BOOL', 'FALSE'); D(b + '_NEW', 'BOOL', 'TRUE'); } return b; };
  // ---- sequences, parallel branches, PID (names checked by the Blocks compiler) ----
  const seqDefs = new Map<string, string[]>(); const parDefs = new Map<string, string[]>();
  tops.forEach(tb => { const w = (b: any) => { if (!b) return;
    if (b.type === 'hy_seq') { const n = String(fld(b, 'NAME') || '').trim() || 'SEQ'; const l: string[] = []; let st = kid(b, 'STEPS'); while (st) { if (st.type === 'hy_step') l.push(String(fld(st, 'ID') || '').trim()); st = st.next?.block; } if (!seqDefs.has(n)) seqDefs.set(n, l); }
    if (b.type === 'hy_par') { const n = String(fld(b, 'NAME') || '').trim(); const l: string[] = []; ['B1', 'B2', 'B3'].forEach(k => { const x = (y: any) => { if (!y) return; if (y.type === 'hy_seq') l.push(String(fld(y, 'NAME') || '').trim()); Object.values(y.inputs || {}).forEach((i: any) => x(i.block)); x(y.next?.block); }; x(kid(b, k)); }); parDefs.set(n, l); }
    Object.values(b.inputs || {}).forEach((i: any) => w(i.block)); w(b.next?.block); }; w(tb); });
  const seqv = new Map<string, string>();
  const sq = (n: string) => { let v = seqv.get(n); if (v) return v; v = '__Q' + (seqv.size + 1); seqv.set(n, v); meta.seqv!.push({ name: n, v, steps: seqDefs.get(n) || [] });
    D(v + '_EX', 'BOOL', 'FALSE'); D(v + '_CUR', 'DINT', '0'); D(v + '_NXT', 'DINT', '-1'); D(v + '_T0', 'LREAL', '0.0'); D(v + '_INI', 'DINT', '0'); D(v + '_HLD', 'LREAL', '-9.0'); D(v + '_CH', 'LREAL', '0.0'); return v; };
  const stepNo = (n: string, st: string) => { if (st === '__END' || st.toUpperCase() === 'END') return 0; const i = (seqDefs.get(n) || []).indexOf(st); if (i < 0) { problems.push(`Sequence ${n}: no step ${st}`); return 0; } return i + 1; };
  let curSeq: string | null = null;
  const pidv = new Map<string, string>();
  const pid = (n0: string) => { const n = ipfx + n0; let v = pidv.get(n); if (v) return v; v = '__PI' + (pidv.size + 1); pidv.set(n, v); meta.pids!.push({ name: n, v });
    ['I', 'PV1', 'OUT', 'E', 'SP', 'PV', 'PV_', 'SP_', 'KP', 'TI', 'TD', 'LO', 'HI', 'X', 'DPV', 'IN', 'U'].forEach(x => D(`${v}_${x}`, 'LREAL', '0.0')); D(v + '_EX', 'BOOL', 'FALSE'); D(v + '_OK', 'BOOL', 'FALSE'); D(v + '_EN', 'BOOL', 'FALSE'); return v; };
  // ---- 0.8: arrays, shift registers, function blocks and functions. v0.8.0's runtime keeps the timers, counters, PIDs and
  // shift registers used inside a function block per instance (K(): the instance path in front of the name); the
  // translation does the same with ipfx. A function block call and a function call are written out in place (inlined). ----
  let ipfx = '';
  const sid = (x: string) => String(x).replace(/[^\w]/g, '_');
  const hname = (pfx: string, n: string) => pfx + sid(n) + '_' + [...String(n)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
  const arrays = new Map<string, { size: number; init: number; v: string }>(); const sregLen = new Map<string, number>();
  const fbDefs = new Map<string, { ins: string[]; outs: string[]; block: any }>(); const procDefs = new Map<string, any>();
  const bvars = new Map<string, string>((prog.ws?.variables || []).map((v: any) => [v.id, v.name]));
  tops.forEach(tb => { const w = (b: any) => { if (!b) return;
    if (b.type === 'hy_array') { const n = String(fld(b, 'NAME') || '').trim(); if (n && !arrays.has(n)) arrays.set(n, { size: Math.max(1, Math.min(10000, Math.trunc(+fld(b, 'SIZE') || 1))), init: +fld(b, 'INIT') || 0, v: hname('__AR_', n) }); }
    if (b.type === 'hy_shreg') { const n = String(fld(b, 'NAME') || '').trim(); if (!sregLen.has(n)) sregLen.set(n, Math.max(1, Math.min(256, Math.trunc(+fld(b, 'LEN') || 8)))); }
    Object.values(b.inputs || {}).forEach((i: any) => w(i.block)); w(b.next?.block); }; w(tb); });
  tops.forEach(b => { if (b.type === 'hy_fb_def') { const nm = String(fld(b, 'NAME') || '').trim(); if (!fbDefs.has(nm)) fbDefs.set(nm, { ins: listOf(fld(b, 'INS')).slice(0, FB_IO), outs: listOf(fld(b, 'OUTS')), block: b }); }
    if (b.type === 'procedures_defnoreturn' || b.type === 'procedures_defreturn') { const nm = String(fld(b, 'NAME')); if (!procDefs.has(nm)) procDefs.set(nm, b); } });
  const sreg = (base: string) => { const len = sregLen.get(base) || 8; const v = hname('__SR_', ipfx + base); D(v + '_B', `ARRAY [0..${len - 1}] OF BOOL`); D(v + '_C', 'BOOL', 'FALSE'); return { v, len }; };
  const arr = (n: string) => { const a = arrays.get(n); if (!a) { problems.push(`Array ${n || '?'} does not exist`); return null; } D(a.v, `ARRAY [1..${a.size}] OF LREAL`); return a; };
  let fbCtx: { base: string; ins: string[]; outs: string[] } | null = null; const fbStack: string[] = [], procStack: string[] = []; let procEnv = new Map<string, E>();
  const fbBase = (key: string) => hname('__FB_', key);
  // blocks that keep memory by block (not by name): a function or instance written out in two places would get two memories
  const STATEFUL = ['hy_edge', 'hy_for', 'hy_hyst', 'hy_ramp', 'hy_filter'];
  const NOT_IN_FB = ['hy_seq', 'hy_par', 'hy_goto', 'hy_seq_reset', 'hy_seq_hold', 'hy_step_active', 'hy_step_time', 'hy_seq_done', 'hy_par_done'];
  const has = (b: any, types: string[]): boolean => { let f = false; const w = (x: any) => { if (!x || f) return; if (types.includes(x.type)) { f = true; return; } Object.values(x.inputs || {}).forEach((i: any) => w(i.block)); w(x.next?.block); }; w(b); return f; };
  const expand = new Map<string, { n: number; body: any; what: string }>();
  const counted = (key: string, body: any, what: string) => { const e = expand.get(key); if (e) e.n++; else expand.set(key, { n: 1, body, what }); };
  const onlyComments = (b: any) => { while (b) { if (b.type !== 'hy_comment') return false; b = b.next?.block; } return true; };
  const L = (x: number) => `(${lit(x)})`;
  const query = (p: string, w: string) => { const q = '__AQ' + (meta.queries!.length + 1); meta.queries!.push({ p, w, v: q }); D(q, w === 'COUNT' ? 'DINT' : 'BOOL', w === 'COUNT' ? '0' : 'FALSE'); return q; };
  // every alarm code the program can meet is known before the first query is written
  ['F-001', 'F-900'].forEach(acode);
  tops.forEach(tb => { const w = (b: any) => { if (!b) return; if (b.type === 'hy_alarm') acode(String(fld(b, 'CODE') || '')); if (b.type === 'hy_wait') acode('W-STALL:' + b.id); if (b.type === 'hy_out') { const s0 = t.byId.get(fld(b, 'SIG')); if (s0 && s0.dir === 'out') acode('W-2W:' + s0.id); }
    Object.values(b.inputs || {}).forEach((i: any) => w(i.block)); w(b.next?.block); }; w(tb); });
  // ---- expressions ----
  const B = (e: E) => e.ty === 'b' ? e.v : e.ty === 's' ? `(LEN(${e.v}) > 0)` : `(${e.v} <> 0.0)`;
  const N = (e: E) => e.ty === 'n' ? e.v : e.ty === 'b' ? `SEL(${e.v}, 0.0, 1.0)` : '0.0';
  const tmp = (ty: 'b' | 'n' | 's') => D('__X' + nk(), ty === 'b' ? 'BOOL' : ty === 's' ? 'STRING' : 'LREAL', ty === 'b' ? 'FALSE' : ty === 's' ? "''" : '0.0');
  const fault = (cond: string, why: string) => { D('__ZERO', 'DINT', '0'); D('__FAULT', 'DINT', '0'); return `IF ${cond} THEN __FAULT := 1 / __ZERO; (* ${why} *) END_IF;\n`; };
  const V = (b: any, name: string, def: 'b' | 'n' | 's'): E => { const c = kid(b, name); return c ? X(c) : { pre: '', v: def === 'b' ? 'FALSE' : def === 's' ? "''" : '0.0', ty: def }; };
  // a function call written out in place: arguments into fresh variables, then the body (no WAIT / DELAY / early return)
  const inlineProc = (b: any): { pre: string; ret: E | null } | null => {
    const nm = b.extraState?.name || ''; const def = procDefs.get(nm); if (!def) { problems.push(`Function ${nm} does not exist`); return null; }
    if (procStack.includes(nm)) { missing.add('a function that calls itself'); return null; }
    const body = kid(def, 'STACK'); if (hasWait(body)) { missing.add('WAIT UNTIL / DELAY inside a function'); return null; }
    if (fbCtx && has(body, NOT_IN_FB)) { missing.add('a SEQUENCE or PARALLEL inside a FUNCTION BLOCK'); return null; }
    const params: string[] = (def.extraState?.params || []).map((x: any) => x.name); const nArgs = (b.extraState?.params || []).length;
    let pre = ''; const env = new Map<string, E>();
    params.forEach((p, i) => { const e: E = i < nArgs && kid(b, 'ARG' + i) ? X(kid(b, 'ARG' + i)) : { pre: '', v: '0.0', ty: 'n' }; const t0 = tmp(e.ty); pre += `${e.pre}${t0} := ${e.ty === 'n' ? N(e) : e.v};\n`; env.set(p, { pre: '', v: t0, ty: e.ty }); });
    const was = procEnv; procEnv = env; procStack.push(nm); counted(ipfx + '|fn:' + nm, body, `function ${nm}`);
    let ret: E | null = null;
    if (def.type === 'procedures_defreturn') { // only a function whose result is computed in the RESULT socket: a body with blocks could change values the caller has already read
      if (!onlyComments(body)) missing.add('a function with a result that also has blocks in its body');
      const r = kid(def, 'RETURN'); if (!r) missing.add('a function with a result that returns nothing'); else ret = X(r); }
    else pre += plain(body);
    procEnv = was; procStack.pop(); return { pre: pre + (ret?.pre || ''), ret };
  };
  const X = (b: any): E => {
    if (!EXPR_OK.includes(b.type)) { missing.add(b.type); return { pre: '', v: '0.0', ty: 'n' }; }
    switch (b.type) {
      case 'logic_boolean': return { pre: '', v: fld(b, 'BOOL') === 'TRUE' ? 'TRUE' : 'FALSE', ty: 'b' };
      case 'logic_negate': { const a = V(b, 'BOOL', 'b'); return { pre: a.pre, v: `NOT ${B(a)}`, ty: 'b' }; }
      case 'logic_operation': { const a = V(b, 'A', 'b'), c = V(b, 'B', 'b'); const or = fld(b, 'OP') === 'OR';
        if (!c.pre) return { pre: a.pre, v: `(${B(a)} ${or ? 'OR' : 'AND'} ${B(c)})`, ty: 'b' };
        const x = tmp('b'); return { pre: `${a.pre}${x} := ${B(a)};\nIF ${or ? 'NOT ' : ''}${x} THEN\n${c.pre}${x} := ${B(c)};\nEND_IF;\n`, v: x, ty: 'b' }; }
      case 'hy_xor': { const a = V(b, 'A', 'b'), c = V(b, 'B', 'b'); return { pre: a.pre + c.pre, v: `(${B(a)} XOR ${B(c)})`, ty: 'b' }; }
      case 'logic_compare': { const a = V(b, 'A', 'n'), c = V(b, 'B', 'n'); const op = ({ EQ: '=', NEQ: '<>', LT: '<', LTE: '<=', GT: '>', GTE: '>=' } as any)[fld(b, 'OP')] || '>=';
        const str = a.ty === 's' || c.ty === 's'; if (str && (a.ty !== 's' || c.ty !== 's')) missing.add('logic_compare (text with a number)');
        return { pre: a.pre + c.pre, v: str ? `(${a.v} ${op} ${c.v})` : `(${N(a)} ${op} ${N(c)})`, ty: 'b' }; }
      case 'hy_between': { const v = V(b, 'V', 'n'), lo = V(b, 'MIN', 'n'), hi = V(b, 'MAX', 'n'); return { pre: v.pre + lo.pre + hi.pre, v: `(${N(v)} >= ${N(lo)} AND ${N(v)} <= ${N(hi)})`, ty: 'b' }; }
      case 'text': return { pre: '', v: strLit(String(fld(b, 'TEXT') ?? '')), ty: 's' };
      case 'math_number': return { pre: '', v: lit(+fld(b, 'NUM') || 0), ty: 'n' };
      case 'math_arithmetic': { const op = fld(b, 'OP'); const a = V(b, 'A', 'n'), c = V(b, 'B', 'n');
        if (op === 'DIVIDE') { const d = tmp('n'); return { pre: `${a.pre}${c.pre}${d} := ${N(c)};\n${fault(`${d} = 0.0`, 'division by zero')}`, v: `(${N(a)} / ${d})`, ty: 'n' }; }
        if (op === 'POWER') return { pre: a.pre + c.pre, v: `(${N(a)} ** ${N(c)})`, ty: 'n' };
        return { pre: a.pre + c.pre, v: `(${N(a)} ${({ ADD: '+', MINUS: '-', MULTIPLY: '*' } as any)[op]} ${N(c)})`, ty: 'n' }; }
      case 'math_single': { const a = V(b, 'NUM', 'n'); const op = fld(b, 'OP');
        if (op === 'ROOT') { const d = tmp('n'); return { pre: `${a.pre}${d} := ${N(a)};\n${fault(`${d} < 0.0`, 'square root of a negative number')}`, v: `SQRT(${d})`, ty: 'n' }; }
        const f = ({ ABS: `ABS(${N(a)})`, NEG: `(-${N(a)})`, LN: `LN(${N(a)})`, LOG10: `LOG(${N(a)})`, EXP: `EXP(${N(a)})`, POW10: `(10.0 ** ${N(a)})` } as any)[op];
        if (!f) missing.add('math_single ' + op); return { pre: a.pre, v: f || N(a), ty: 'n' }; }
      case 'math_round': { const a = V(b, 'NUM', 'n'); const op = fld(b, 'OP'); const x = tmp('n');
        // JavaScript Math.round rounds halves up; Math.ceil / Math.floor
        const body = op === 'ROUNDUP' ? `${x} := TRUNC(${x}) + SEL(${x} > TRUNC(${x}), 0.0, 1.0);` : op === 'ROUNDDOWN' ? `${x} := TRUNC(${x}) - SEL(${x} < TRUNC(${x}), 0.0, 1.0);` : `${x} := ${x} + 0.5; ${x} := TRUNC(${x}) - SEL(${x} < TRUNC(${x}), 0.0, 1.0);`;
        return { pre: `${a.pre}${x} := ${N(a)};\n${body}\n`, v: x, ty: 'n' }; }
      case 'hy_mod': { const a = V(b, 'A', 'n'), c = V(b, 'B', 'n'); const d = tmp('n'); return { pre: `${a.pre}${c.pre}${d} := ${N(c)};\n${fault(`${d} = 0.0`, 'MOD by zero')}`, v: `(${N(a)} MOD ${d})`, ty: 'n' }; }
      case 'hy_minmax': { const a = V(b, 'A', 'n'), c = V(b, 'B', 'n'); return { pre: a.pre + c.pre, v: `${fld(b, 'OP') === 'MAX' ? 'MAX' : 'MIN'}(${N(a)}, ${N(c)})`, ty: 'n' }; }
      case 'hy_scale': { const [v, i0, i1, o0, o1] = ['V', 'IMIN', 'IMAX', 'OMIN', 'OMAX'].map(x => V(b, x, 'n')); const d = tmp('n'), r = tmp('n');
        return { pre: `${v.pre}${i0.pre}${i1.pre}${o0.pre}${o1.pre}${d} := ${N(i1)} - ${N(i0)};\nIF ${d} <> 0.0 THEN ${r} := ${N(o0)} + (${N(v)} - ${N(i0)}) * (${N(o1)} - ${N(o0)}) / ${d}; ELSE ${r} := ${N(o0)}; END_IF;\n`, v: r, ty: 'n' }; }
      case 'hy_limit': { const v = V(b, 'V', 'n'), lo = V(b, 'LO', 'n'), hi = V(b, 'HI', 'n'); return { pre: v.pre + lo.pre + hi.pre, v: `MIN(${N(hi)}, MAX(${N(lo)}, ${N(v)}))`, ty: 'n' }; }
      case 'hy_normx': case 'hy_scalex': { const v = V(b, 'V', 'n'), lo = V(b, 'MIN', 'n'), hi = V(b, 'MAX', 'n'); return { pre: v.pre + lo.pre + hi.pre, v: `${b.type === 'hy_normx' ? 'NORM_X' : 'SCALE_X'}(${N(lo)}, ${N(v)}, ${N(hi)})`, ty: 'n' }; }
      case 'hy_var_get': { const v = vars.get(fld(b, 'VAR')); if (!v) { problems.push('a variable block has no variable'); return { pre: '', v: '0.0', ty: 'n' }; } const n = varName.get(v.id)!;
        return v.type === 'BOOL' ? { pre: '', v: n, ty: 'b' } : v.type === 'STRING' ? { pre: '', v: n, ty: 's' } : v.type === 'INT' ? { pre: '', v: `TO_LREAL(${n})`, ty: 'n' } : { pre: '', v: n, ty: 'n' }; }
      case 'hy_in': { const n = sig(fld(b, 'SIG'), ['in'], 'Read input'); return { pre: '', v: n || 'FALSE', ty: 'b' }; }
      case 'hy_out_state': { const n = sig(fld(b, 'SIG'), ['out'], 'Output state'); if (!n) return { pre: '', v: 'FALSE', ty: 'b' }; store(n); return { pre: '', v: `(__S_${n} OR __A_${n})`, ty: 'b' }; }
      case 'hy_cyl': { const c = t.cylById.get(fld(b, 'CYL')); if (!c) { problems.push('Cylinder position: no such cylinder'); return { pre: '', v: 'FALSE', ty: 'b' }; } return { pre: '', v: stName(c.tag) + (fld(b, 'END') === 'p' ? '_PLUS' : '_MINUS'), ty: 'b' }; }
      case 'hy_analog': { const n = sig(fld(b, 'SIG'), ['ain'], 'Read analog'); return { pre: '', v: n || '0.0', ty: 'n' }; }
      case 'hy_timer_q': case 'hy_timer_et': { const nm = String(fld(b, 'NAME') || ''); const T = timer(nm); return { pre: '', v: b.type === 'hy_timer_q' ? T + '_Q' : T + '_ET', ty: b.type === 'hy_timer_q' ? 'b' : 'n' }; }
      case 'hy_counter_q': case 'hy_counter_cv': { const nm = String(fld(b, 'NAME') || ''); const C = counter(nm); return b.type === 'hy_counter_q' ? { pre: '', v: C + '_Q', ty: 'b' } : { pre: '', v: `TO_LREAL(${C}_CV)`, ty: 'n' }; }
      case 'hy_for': { const i = V(b, 'IN', 'b'), pt = V(b, 'PT', 'n'); const f = '__F' + nk(); D(f + '_IN', 'BOOL', 'FALSE'); D(f + '_X', 'BOOL', 'FALSE'); D(f + '_T0', 'LREAL', '0.0'); D(f + '_SC', 'LREAL', '-9.0'); D(f, 'BOOL', 'FALSE');
        return { pre: `${i.pre}${pt.pre}${f}_X := ${B(i)};\nIF ${f}_SC < __N - 1.0 THEN ${f}_IN := FALSE; END_IF;\n${f}_SC := __N;\nIF ${f}_X AND NOT ${f}_IN THEN ${f}_T0 := __T; END_IF;\n${f}_IN := ${f}_X;\n${f} := ${f}_X AND (__T - ${f}_T0 >= ${N(pt)} - 1.0E-9);\n`, v: f, ty: 'b' }; }
      case 'hy_edge': { const i = V(b, 'IN', 'b'); const f = '__E' + nk(); D(f + '_P', 'BOOL', 'FALSE'); D(f + '_V', 'BOOL', 'FALSE'); D(f, 'BOOL', 'FALSE');
        return { pre: `${i.pre}${f}_V := ${B(i)};\n${f} := ${fld(b, 'EDGE') === 'FALLING' ? `${f}_P AND NOT ${f}_V` : `NOT ${f}_P AND ${f}_V`};\n${f}_P := ${f}_V;\n`, v: f, ty: 'b' }; }
      case 'hy_clock': { const w = fld(b, 'WHAT'); return { pre: '', v: w === 'SCAN' ? '__DT' : w === 'SCANNO' ? '__N' : '__T', ty: 'n' }; }
      case 'hy_window': { const v = V(b, 'V', 'n'), c = V(b, 'C', 'n'), tol = V(b, 'TOL', 'n'); return { pre: v.pre + c.pre + tol.pre, v: `(ABS(${N(v)} - ${N(c)}) <= ABS(${N(tol)}))`, ty: 'b' }; }
      case 'hy_hyst': { const v = V(b, 'V', 'n'), on = V(b, 'ON', 'n'), off = V(b, 'OFF', 'n'); const f = '__H' + nk(); D(f, 'BOOL', 'FALSE'); D(f + '_V', 'LREAL', '0.0'); D(f + '_ON', 'LREAL', '0.0'); D(f + '_OFF', 'LREAL', '0.0');
        return { pre: `${v.pre}${on.pre}${off.pre}${f}_V := ${N(v)}; ${f}_ON := ${N(on)}; ${f}_OFF := ${N(off)};\nIF ${f}_ON >= ${f}_OFF THEN\nIF ${f}_V >= ${f}_ON THEN ${f} := TRUE; ELSIF ${f}_V <= ${f}_OFF THEN ${f} := FALSE; END_IF;\nELSE\nIF ${f}_V <= ${f}_ON THEN ${f} := TRUE; ELSIF ${f}_V >= ${f}_OFF THEN ${f} := FALSE; END_IF;\nEND_IF;\n`, v: f, ty: 'b' }; }
      case 'hy_deadband': { const v = V(b, 'V', 'n'), d = V(b, 'D', 'n'); return { pre: v.pre + d.pre, v: `SEL(ABS(${N(v)}) <= ABS(${N(d)}), ${N(v)}, 0.0)`, ty: 'n' }; }
      case 'hy_sel': { const g = V(b, 'G', 'b'), a = V(b, 'A', 'n'), c = V(b, 'B', 'n'); const ty = a.ty === c.ty ? a.ty : 'n'; const cv = (e: E) => ty === 'n' ? N(e) : e.v;
        if (!a.pre && !c.pre) return { pre: g.pre, v: `SEL(${B(g)}, ${cv(c)}, ${cv(a)})`, ty };
        const x = tmp(ty); return { pre: `${g.pre}IF ${B(g)} THEN\n${a.pre}${x} := ${cv(a)};\nELSE\n${c.pre}${x} := ${cv(c)};\nEND_IF;\n`, v: x, ty }; }
      case 'hy_ramp': { const v = V(b, 'V', 'n'), r = V(b, 'R', 'n'); const f = '__R' + nk(); D(f, 'LREAL', '0.0'); D(f + '_I', 'BOOL', 'FALSE'); D(f + '_V', 'LREAL', '0.0'); D(f + '_S', 'LREAL', '0.0');
        return { pre: `${v.pre}${r.pre}${f}_V := ${N(v)}; ${f}_S := ABS(${N(r)});\nIF NOT ${f}_I OR NOT (${f}_S > 0.0) THEN ${f} := ${f}_V; ELSE ${f}_S := ${f}_S * __DT; ${f} := ${f} + MAX(-${f}_S, MIN(${f}_S, ${f}_V - ${f})); END_IF;\n${f}_I := TRUE;\n`, v: f, ty: 'n' }; }
      case 'hy_filter': { const v = V(b, 'V', 'n'), tt = V(b, 'T', 'n'); const f = '__P' + nk(); D(f, 'LREAL', '0.0'); D(f + '_I', 'BOOL', 'FALSE'); D(f + '_V', 'LREAL', '0.0'); D(f + '_T', 'LREAL', '0.0');
        return { pre: `${v.pre}${tt.pre}${f}_V := ${N(v)}; ${f}_T := MAX(0.0, ${N(tt)});\nIF NOT ${f}_I OR ${f}_T = 0.0 THEN ${f} := ${f}_V; ELSE ${f} := ${f} + (${f}_V - ${f}) * __DT / (${f}_T + __DT); END_IF;\n${f}_I := TRUE;\n`, v: f, ty: 'n' }; }
      case 'hy_step_active': { const [n, st] = String(fld(b, 'STEP') || '/').split('/'); if (!seqDefs.has(n)) { problems.push(`Step active: no sequence ${n}`); return { pre: '', v: 'FALSE', ty: 'b' }; } const v = sq(n); return { pre: '', v: `(${v}_EX AND ${v}_CUR = ${stepNo(n, st)})`, ty: 'b' }; }
      case 'hy_step_time': { if (!curSeq) return { pre: '', v: '0.0', ty: 'n' }; const v = sq(curSeq); return { pre: '', v: `SEL(${v}_EX, 0.0, MAX(0.0, __T - ${v}_T0))`, ty: 'n' }; }
      case 'hy_seq_done': { const n = String(fld(b, 'SEQ') || ''); if (!seqDefs.has(n)) { problems.push(`Sequence at END: no sequence ${n}`); return { pre: '', v: 'FALSE', ty: 'b' }; } const v = sq(n); return { pre: '', v: `(${v}_EX AND ${v}_CUR = 0)`, ty: 'b' }; }
      case 'hy_par_done': { const l = parDefs.get(String(fld(b, 'NAME') || '').trim()) || []; if (!l.length) return { pre: '', v: 'FALSE', ty: 'b' }; return { pre: '', v: '(' + l.map(n => { const v = sq(n); return `(${v}_EX AND ${v}_CUR = 0)`; }).join(' AND ') + ')', ty: 'b' }; }
      case 'hy_pid_out': { const v = pid(String(fld(b, 'NAME') || '').trim()); return { pre: '', v: `SEL(${v}_EX, 0.0, ${v}_OUT)`, ty: 'n' }; }
      case 'hy_mode_is': return { pre: '', v: `(__MODE = ${strLit(String(fld(b, 'MODE') || ''))})`, ty: 'b' };
      case 'hy_alarm_group': case 'hy_alarm_count': { const p = String(fld(b, 'PFX') ?? '').trim(); const w = b.type === 'hy_alarm_count' ? 'COUNT' : String(fld(b, 'WHAT') || 'ACT'); const q = query(p, w);
        const js = meta.codes!.map((c, j) => c.startsWith(p) ? j : -1).filter(j => j >= 0);
        if (w === 'COUNT') return { pre: '', v: `TO_LREAL(${q}${js.map(j => ` + SEL(__AC${j}, 0, 1)`).join('')})`, ty: 'n' };
        return { pre: '', v: `(${q}${js.map(j => w === 'UNACK' ? ` OR __AU${j}` : w === 'FAULT' ? ` OR (__AC${j} AND __AF${j})` : ` OR __AC${j}`).join('')})`, ty: 'b' }; }
      case 'hy_blink': { const on = V(b, 'ON', 'n'), off = V(b, 'OFF', 'n'); const f = '__BL' + nk(); D(f + '_ON', 'LREAL', '0.0'); D(f + '_P', 'LREAL', '0.0'); D(f, 'BOOL', 'FALSE');
        return { pre: `${on.pre}${off.pre}${f}_ON := MAX(0.0, ${N(on)}); ${f}_P := ${f}_ON + MAX(0.0, ${N(off)});\n${f} := ${f}_P > 0.0 AND ((__T + 1.0E-9) MOD ${f}_P) < ${f}_ON;\n`, v: f, ty: 'b' }; }
      // ---- 0.8: words (16 bits), shift registers, arrays, TABLE, function blocks and functions (plc/runtime.ts is the reference) ----
      case 'hy_bitop': { const a = V(b, 'A', 'n'), c = V(b, 'B', 'n'); const op = fld(b, 'OP') === 'AND' ? 'AND' : fld(b, 'OP') === 'OR' ? 'OR' : 'XOR';
        return { pre: a.pre + c.pre, v: `TO_LREAL((TRUNC(${N(a)}) AND 65535) ${op} (TRUNC(${N(c)}) AND 65535))`, ty: 'n' }; }
      case 'hy_wnot': { const a = V(b, 'A', 'n'); return { pre: a.pre, v: `TO_LREAL((TRUNC(${N(a)}) AND 65535) XOR 65535)`, ty: 'n' }; }
      case 'hy_shift': { const a = V(b, 'A', 'n'), c = V(b, 'N', 'n'); const op = String(fld(b, 'OP') || 'SHL'); const r = D('__WR' + nk(), 'DINT', '0'), sh = D('__WS' + k, 'DINT', '0');
        const step = op === 'SHL' ? `${r} := (${r} * 2) AND 65535;` : op === 'SHR' ? `${r} := TRUNC(${r} / 2);` : op === 'ROL' ? `${r} := ((${r} * 2) AND 65535) OR TRUNC(${r} / 32768);` : `${r} := TRUNC(${r} / 2) OR ((${r} AND 1) * 32768);`;
        const lim = op === 'SHL' || op === 'SHR' ? `IF ${sh} > 15 THEN ${r} := 0; ${sh} := 0; END_IF;\n` : `${sh} := ${sh} MOD 16;\n`;
        return { pre: `${a.pre}${c.pre}${r} := TRUNC(${N(a)}) AND 65535; ${sh} := MAX(0, TRUNC(${N(c)}));\n${lim}WHILE ${sh} > 0 DO ${step} ${sh} := ${sh} - 1; END_WHILE;\n`, v: `TO_LREAL(${r})`, ty: 'n' }; }
      case 'hy_bit_get': { const a = V(b, 'A', 'n'), c = V(b, 'N', 'n'); const sh = D('__WS' + nk(), 'DINT', '0'), mk = D('__WM' + k, 'DINT', '0'); const x = tmp('b');
        return { pre: `${a.pre}${c.pre}${sh} := TRUNC(${N(c)}); ${x} := FALSE;\nIF ${sh} >= 0 AND ${sh} < 32 THEN\n${mk} := 1; WHILE ${sh} > 0 DO ${mk} := ${mk} * 2; ${sh} := ${sh} - 1; END_WHILE;\n${x} := (TRUNC(${N(a)}) AND ${mk}) <> 0;\nEND_IF;\n`, v: x, ty: 'b' }; }
      case 'hy_bit_set': { const a = V(b, 'A', 'n'), c = V(b, 'N', 'n'), on = V(b, 'V', 'b'); const w = D('__WW' + nk(), 'DINT', '0'), sh = D('__WS' + k, 'DINT', '0'), mk = D('__WM' + k, 'DINT', '0'); const bv = tmp('b'), x = tmp('n');
        return { pre: `${a.pre}${c.pre}${on.pre}${w} := TRUNC(${N(a)}); ${sh} := TRUNC(${N(c)}); ${bv} := ${B(on)};\nIF ${sh} < 0 OR ${sh} > 31 THEN ${x} := TO_LREAL(${w});\nELSE\n${mk} := 1; WHILE ${sh} > 0 DO ${mk} := ${mk} * 2; ${sh} := ${sh} - 1; END_WHILE;\n${w} := ${w} AND 4294967295;\nIF ${bv} THEN ${x} := TO_LREAL(${w} OR ${mk}); ELSE ${x} := TO_LREAL(${w} - (${w} AND ${mk})); END_IF;\nEND_IF;\n`, v: x, ty: 'n' }; }
      case 'hy_shreg_bit': { const { v, len } = sreg(String(fld(b, 'NAME') || '').trim()); const ix = V(b, 'I', 'n'); const i = D('__SI' + nk(), 'DINT', '0'), x = tmp('b');
        return { pre: `${ix.pre}${i} := TRUNC(${N(ix)}); ${x} := FALSE;\nIF ${i} >= 0 AND ${i} < ${len} THEN ${x} := ${v}_B[${i}]; END_IF;\n`, v: x, ty: 'b' }; }
      case 'hy_arr_get': { const a = arr(String(fld(b, 'NAME') || '').trim()); const ix = V(b, 'I', 'n'); if (!a) return { pre: ix.pre, v: '0.0', ty: 'n' }; const i = D('__AI' + nk(), 'DINT', '0');
        return { pre: `${ix.pre}${i} := TRUNC(${N(ix)});\n${fault(`${i} < 1 OR ${i} > ${a.size}`, 'array item outside the array')}`, v: `${a.v}[${i}]`, ty: 'n' }; }
      case 'hy_arr_stat': { const a = arr(String(fld(b, 'NAME') || '').trim()); if (!a) return { pre: '', v: '0.0', ty: 'n' }; const op = String(fld(b, 'OP') || ''); const i = D('__AI' + nk(), 'DINT', '0'), x = tmp('n');
        if (op === 'SUM' || op === 'AVG') return { pre: `${x} := 0.0; ${i} := 1;\nWHILE ${i} <= ${a.size} DO ${x} := ${x} + ${a.v}[${i}]; ${i} := ${i} + 1; END_WHILE;\n`, v: op === 'AVG' ? `(${x} / ${lit(a.size)})` : x, ty: 'n' };
        if (op === 'MIN' || op === 'MAX') return { pre: `${x} := ${a.v}[1]; ${i} := 2;\nWHILE ${i} <= ${a.size} DO IF ${a.v}[${i}] ${op === 'MIN' ? '<' : '>'} ${x} THEN ${x} := ${a.v}[${i}]; END_IF; ${i} := ${i} + 1; END_WHILE;\n`, v: x, ty: 'n' };
        const j = D('__AJ' + k, 'DINT', '1'); // the item number (from 1) of the first largest value
        return { pre: `${j} := 1; ${i} := 2;\nWHILE ${i} <= ${a.size} DO IF ${a.v}[${i}] > ${a.v}[${j}] THEN ${j} := ${i}; END_IF; ${i} := ${i} + 1; END_WHILE;\n`, v: `TO_LREAL(${j})`, ty: 'n' }; }
      case 'hy_table': { const xs = listOf(fld(b, 'XS')).map(Number), ys = listOf(fld(b, 'YS')).map(Number); const xv = V(b, 'X', 'n');
        if (xs.length < 2 || xs.length !== ys.length || xs.some(isNaN) || ys.some(isNaN) || xs.some((q, i) => i > 0 && q <= xs[i - 1])) { problems.push('TABLE: the x and y lists are not valid'); return { pre: xv.pre, v: '0.0', ty: 'n' }; }
        const x = tmp('n'), r = tmp('n'); const n2 = xs.length - 1;
        let pre = `${xv.pre}${x} := ${N(xv)};\nIF ${x} <= ${L(xs[0])} THEN ${r} := ${L(ys[0])};\nELSIF ${x} >= ${L(xs[n2])} THEN ${r} := ${L(ys[n2])};\n`;
        for (let j = 1; j <= n2; j++) pre += `${j === n2 ? 'ELSE' : `ELSIF ${x} <= ${L(xs[j])} THEN`} ${r} := ${L(ys[j - 1])} + (${x} - ${L(xs[j - 1])}) * (${L(ys[j])} - ${L(ys[j - 1])}) / (${L(xs[j])} - ${L(xs[j - 1])});\n`;
        return { pre: pre + 'END_IF;\n', v: r, ty: 'n' }; }
      case 'hy_fb_in': { const nm = String(fld(b, 'NAME') || '').trim(); if (!fbCtx || !fbCtx.ins.includes(nm)) { problems.push(`Function-block input ${nm || '?'} outside its FUNCTION BLOCK`); return { pre: '', v: '0.0', ty: 'n' }; }
        return { pre: '', v: D(`${fbCtx.base}_I_${sid(nm)}`, 'LREAL', '0.0'), ty: 'n' }; }
      case 'hy_fb_get': { const [inst, out] = String(fld(b, 'OUT') || '/').split('/'); return { pre: '', v: D(`${fbBase(ipfx + inst)}_O_${sid(out || '')}`, 'LREAL', '0.0'), ty: 'n' }; }
      case 'procedures_callreturn': { const r = inlineProc(b); if (!r || !r.ret) return { pre: r?.pre || '', v: '0.0', ty: 'n' }; return { pre: r.pre, v: r.ret.v, ty: r.ret.ty }; }
      case 'variables_get': { const nm = bvars.get(fld(b, 'VAR')) || ''; const e = procEnv.get(nm); if (!e) { problems.push(`“${nm}” is a function argument: use it inside its function only`); return { pre: '', v: '0.0', ty: 'n' }; } return e; }
    }
    missing.add(b.type); return { pre: '', v: '0.0', ty: 'n' };
  };
  // ---- statements: each stack is a state machine; a step number per stack (pc), one CASE branch per state ----
  type M = { pc: string; states: string[]; cur: number };
  const hasWait = (b: any): boolean => { let w = false; const walk = (x: any) => { if (!x || w) return; if (x.type === 'hy_wait' || x.type === 'hy_delay') { w = true; return; } Object.values(x.inputs || {}).forEach((i: any) => walk(i.block)); walk(x.next?.block); }; walk(b); return w; };
  const add = (m: M, s: string) => { m.states[m.cur] += s; };
  const newState = (m: M) => { m.states.push(''); return m.states.length - 1; };
  const jump = (m: M, to: number) => add(m, `${m.pc} := ${to};\n`);
  const seq = (m: M, b: any) => { while (b) { one(m, b); b = b.next?.block; } };
  const plain = (b: any): string => { const m: M = { pc: '', states: [''], cur: 0 }; seq(m, b); return m.states[0]; }; // a stack with no waits: straight code
  const one = (m: M, b: any) => {
    if (!STMT_OK.includes(b.type)) { missing.add(b.type); return; }
    switch (b.type) {
      case 'hy_comment': return;
      case 'hy_array': return; // a declaration: the array exists from Run on
      case 'hy_shreg': { const { v, len } = sreg(String(fld(b, 'NAME') || '').trim()); const d = V(b, 'IN', 'b'), c = V(b, 'CLK', 'b'); const r: E = kid(b, 'RESET') ? X(kid(b, 'RESET')) : { pre: '', v: 'FALSE', ty: 'b' };
        const xd = tmp('b'), xc = tmp('b'), xr = tmp('b'), i = D('__SI' + nk(), 'DINT', '0');
        add(m, `${d.pre}${xd} := ${B(d)};\n${c.pre}${xc} := ${B(c)};\n${r.pre}${xr} := ${B(r)};\nIF ${xr} THEN\n${i} := 0; WHILE ${i} < ${len} DO ${v}_B[${i}] := FALSE; ${i} := ${i} + 1; END_WHILE;\nELSIF ${xc} AND NOT ${v}_C THEN\n${i} := ${len - 1}; WHILE ${i} > 0 DO ${v}_B[${i}] := ${v}_B[${i} - 1]; ${i} := ${i} - 1; END_WHILE;\n${v}_B[0] := ${xd};\nEND_IF;\n${v}_C := ${xc};\n`); return; }
      case 'hy_arr_set': { const a = arr(String(fld(b, 'NAME') || '').trim()); const ix = V(b, 'I', 'n'), e = V(b, 'V', 'n'); if (!a) return; if (e.ty === 's') missing.add('text into an array item');
        const i = D('__AI' + nk(), 'DINT', '0'), x = tmp('n');
        add(m, `${ix.pre}${i} := TRUNC(${N(ix)});\n${e.pre}${x} := ${N(e)};\n${fault(`${i} < 1 OR ${i} > ${a.size}`, 'array item outside the array')}${a.v}[${i}] := ${x};\n`); return; }
      case 'hy_arr_fill': { const a = arr(String(fld(b, 'NAME') || '').trim()); const e = V(b, 'V', 'n'); if (!a) return; if (e.ty === 's') missing.add('text into an array');
        const i = D('__AI' + nk(), 'DINT', '0'), x = tmp('n'); add(m, `${e.pre}${x} := ${N(e)}; ${i} := 1;\nWHILE ${i} <= ${a.size} DO ${a.v}[${i}] := ${x}; ${i} := ${i} + 1; END_WHILE;\n`); return; }
      case 'hy_fb_call': { const nm = String(fld(b, 'FB') || ''), inst = String(fld(b, 'INST') || '').trim(); const d = fbDefs.get(nm);
        if (!d) { problems.push(nm ? `Function block ${nm} does not exist` : 'CALL: choose a function block'); return; }
        if (fbStack.includes(nm)) { missing.add('a FUNCTION BLOCK that calls itself'); return; }
        const body = kid(d.block, 'STACK'); if (hasWait(body)) { missing.add('WAIT UNTIL / DELAY inside a FUNCTION BLOCK'); return; } if (has(body, NOT_IN_FB)) { missing.add('a SEQUENCE or PARALLEL inside a FUNCTION BLOCK'); return; }
        const key = ipfx + inst, base = fbBase(key); let s = '';
        d.ins.forEach((x, i) => { const e: E = kid(b, 'IN' + i) ? X(kid(b, 'IN' + i)) : { pre: '', v: '0.0', ty: 'n' }; if (e.ty === 's') missing.add('text into a function-block input'); s += `${e.pre}${D(`${base}_I_${sid(x)}`, 'LREAL', '0.0')} := ${N(e)};\n`; });
        const sv = { ipfx, fbCtx, procEnv }; ipfx = key + '/'; fbCtx = { base, ins: d.ins, outs: d.outs }; procEnv = new Map(); fbStack.push(nm); counted(key, body, `function-block instance ${key}`);
        s += plain(body); ipfx = sv.ipfx; fbCtx = sv.fbCtx; procEnv = sv.procEnv; fbStack.pop();
        add(m, `(* ${sid(nm)} ${sid(key)} *)\n${s}`); return; }
      case 'hy_fb_out': { const nm = String(fld(b, 'NAME') || '').trim(); if (!fbCtx || !fbCtx.outs.includes(nm)) { problems.push(`SET function-block output ${nm || '?'} outside its FUNCTION BLOCK`); return; } const e = V(b, 'V', 'n'); if (e.ty === 's') missing.add('text into a function-block output');
        add(m, `${e.pre}${D(`${fbCtx.base}_O_${sid(nm)}`, 'LREAL', '0.0')} := ${N(e)};\n`); return; }
      case 'procedures_callnoreturn': { const r = inlineProc(b); if (r) add(m, r.pre); return; }
      case 'controls_if': { const n = b.extraState?.elseIfCount || 0; const els = !!b.extraState?.hasElse;
        const waits = [...Array(n + 1)].some((_, i) => hasWait(kid(b, 'DO' + i))) || (els && hasWait(kid(b, 'ELSE')));
        if (!waits) { // straight IF … ELSIF … ELSE; conditions with their own preparation become nested IFs (Blocks evaluates them one by one)
          const chain = (i: number): string => { if (i > n) return els ? plain(kid(b, 'ELSE')) : ''; const c = V(b, 'IF' + i, 'b'); const rest = chain(i + 1);
            return `${c.pre}IF ${B(c)} THEN\n${plain(kid(b, 'DO' + i))}${rest ? `ELSE\n${rest}` : ''}END_IF;\n`; };
          add(m, chain(0)); return; }
        if (!m.pc) { problems.push('internal: a wait inside a stack without a state machine'); return; }
        const join = newState(m); let cur = m.cur;
        for (let i = 0; i <= n; i++) { m.cur = cur; const c = V(b, 'IF' + i, 'b'); const yes = newState(m), no = newState(m);
          add(m, `${c.pre}IF ${B(c)} THEN ${m.pc} := ${yes}; ELSE ${m.pc} := ${no}; END_IF;\n`);
          m.cur = yes; seq(m, kid(b, 'DO' + i)); jump(m, join); cur = no; }
        m.cur = cur; if (els) seq(m, kid(b, 'ELSE')); jump(m, join); m.cur = join; return; }
      case 'controls_repeat_ext': { const c = V(b, 'TIMES', 'n'); const i = D('__I' + nk(), 'LREAL', '0.0'), nn = D('__N' + k, 'LREAL', '0.0');
        if (!hasWait(kid(b, 'DO'))) { add(m, `${c.pre}${nn} := ${N(c)};\n${i} := 0.0;\nWHILE ${i} < ${nn} DO\n${plain(kid(b, 'DO'))}${i} := ${i} + 1.0;\nEND_WHILE;\n`); return; }
        add(m, `${c.pre}${nn} := ${N(c)};\n${i} := 0.0;\n`); const top = newState(m), body = newState(m), after = newState(m); jump(m, top);
        m.cur = top; add(m, `IF ${i} < ${nn} THEN ${m.pc} := ${body}; ELSE ${m.pc} := ${after}; END_IF;\n`);
        m.cur = body; seq(m, kid(b, 'DO')); add(m, `${i} := ${i} + 1.0;\n`); jump(m, top); m.cur = after; return; }
      case 'controls_whileUntil': { const until = fld(b, 'MODE') === 'UNTIL';
        if (!hasWait(kid(b, 'DO'))) { const c = V(b, 'BOOL', 'b'); const x = tmp('b');
          add(m, `${c.pre}${x} := ${until ? 'NOT ' : ''}${B(c)};\nWHILE ${x} DO\n${plain(kid(b, 'DO'))}${c.pre}${x} := ${until ? 'NOT ' : ''}${B(c)};\nEND_WHILE;\n`); return; }
        const top = newState(m), body = newState(m), after = newState(m); jump(m, top); m.cur = top; const c = V(b, 'BOOL', 'b');
        add(m, `${c.pre}IF ${until ? 'NOT ' : ''}${B(c)} THEN ${m.pc} := ${body}; ELSE ${m.pc} := ${after}; END_IF;\n`);
        m.cur = body; seq(m, kid(b, 'DO')); jump(m, top); m.cur = after; return; }
      case 'hy_wait': { const w = newState(m), after = newState(m); jump(m, w); m.cur = w; const c = V(b, 'COND', 'b');
        // the runtime's stall warning (W-STALL): after STALL seconds (0 = the program's setting, 10 s; below 0 = never)
        const st = +fld(b, 'STALL') || 0; const lim = st > 0 ? st : st === 0 ? (prog.stall ?? 10) : Infinity; const wv = '__WS' + (meta.waits!.length + 1); const j = acode('W-STALL:' + b.id); const k2 = meta.waits!.length;
        meta.waits!.push({ id: b.id, cond: bc?.conds?.[b.id] || 'a condition', v: wv }); D(wv + '_R', 'BOOL', 'FALSE'); D(wv + '_ST', 'BOOL', 'FALSE'); D(wv + '_SI', 'LREAL', '0.0');
        add(m, `${c.pre}IF ${B(c)} THEN\nIF ${wv}_R AND ${wv}_ST THEN ${drop(j, 'z' + k2)}END_IF;\n${wv}_R := FALSE; ${wv}_ST := FALSE; ${m.pc} := ${after};\nELSE\nIF NOT ${wv}_R THEN ${wv}_R := TRUE; ${wv}_SI := __T; ${wv}_ST := FALSE; END_IF;\n`
          + (isFinite(lim) ? `IF NOT ${wv}_ST AND __T - ${wv}_SI >= ${lit(lim)} THEN ${wv}_ST := TRUE; ${raise(j, false, 's' + k2)}END_IF;\n` : '') + `__GO := FALSE;\nEND_IF;\n`); m.cur = after; return; }
      case 'hy_delay': { const c = V(b, 'S', 'n'); const t0 = D('__D' + nk() + '_T0', 'LREAL', '0.0'), d = D('__D' + k + '_D', 'LREAL', '0.0');
        add(m, `${c.pre}${t0} := __T; ${d} := ${N(c)};\n`); const w = newState(m), after = newState(m); jump(m, w); m.cur = w;
        add(m, `IF __T - ${t0} >= ${d} - 1.0E-9 THEN ${m.pc} := ${after}; ELSE __GO := FALSE; END_IF;\n`); m.cur = after; return; }
      case 'hy_out': { const n = sig(fld(b, 'SIG'), ['out'], 'Set output'); if (n) { store(n); const val = fld(b, 'VAL') === '1' ? 'TRUE' : 'FALSE'; const id = t.byId.get(fld(b, 'SIG'))!.id; const j = acode('W-2W:' + id); if (!meta.w2w!.includes(n)) meta.w2w!.push(n);
        // written twice in one scan with another value: the runtime's warning W-2W, once per run
        add(m, `IF __WC_${n} AND (__S_${n} XOR ${val}) AND NOT __MW_${n} THEN __MW_${n} := TRUE; ${raise(j, false, 'w' + meta.w2w!.indexOf(n))}END_IF;\n__WC_${n} := TRUE; __S_${n} := ${val};\n`); } return; }
      case 'hy_outs_off': add(m, '(*ALLOFF*)\n'); return;
      case 'hy_message': { const e = V(b, 'TEXT', 's'); if (e.ty !== 's') missing.add('hy_message (a number or TRUE/FALSE as the text)'); add(m, `${e.pre}__MSG := ${e.ty === 's' ? e.v : "''"}; __MSGN := __MSGN + 1;\n`); return; }
      case 'hy_alarm': { const c = V(b, 'COND', 'b'); const cd = String(fld(b, 'CODE') || ''); const sev = String(fld(b, 'SEV') || ''); const j = acode(cd); const k = meta.sites!.length; meta.sites!.push({ code: cd, sev, text: String(fld(b, 'TEXT') || '') });
        add(m, `${c.pre}IF ${B(c)} THEN\n${raise(j, sev === 'F', 'a' + k)}ELSE\n${drop(j, 'c' + k)}END_IF;\n`); return; }
      case 'hy_alarm_ack': { const p = String(fld(b, 'PFX') ?? '').trim(); const k = meta.acks!.length; meta.acks!.push(p);
        add(m, meta.codes!.map((c, j) => c.startsWith(p) ? `__AU${j} := FALSE; ` : '').join('') + meta.queries!.map(q => q.w === 'UNACK' && q.p.startsWith(p) ? `${q.v} := FALSE; ` : '').join('') + ev('k' + k) + '\n'); return; }
      case 'hy_mode_set': { const md = strLit(String(fld(b, 'MODE') || '')); add(m, `IF __MODE <> ${md} THEN __MODE := ${md}; __MSG := CONCAT('Mode ', __MODE); __MSGN := __MSGN + 1; END_IF;\n`); return; }
      case 'hy_mode_sel': { const g = ['AUTO', 'MANUAL', 'SETUP', 'HOMING'].map(k => kid(b, k) ? X(kid(b, k)) : { pre: '', v: 'FALSE', ty: 'b' as const }); const was = tmp('s'); const xs = g.map(() => tmp('b'));
        add(m, `${g.map(e => e.pre).join('')}${g.map((e, i) => `${xs[i]} := ${B(e)}; `).join('')}${was} := __MODE;\n${['AUTO', 'MANUAL', 'SETUP', 'HOMING'].map((k, i) => `IF ${xs[i]} THEN __MODE := '${k}'; END_IF;\n`).join('')}IF __MODE <> ${was} THEN __MSG := CONCAT('Mode ', __MODE); __MSGN := __MSGN + 1; END_IF;\n`); return; }
      case 'hy_seq': { const n = String(fld(b, 'NAME') || '').trim() || 'SEQ'; const steps: any[] = []; let st = kid(b, 'STEPS'); while (st) { if (st.type === 'hy_step') steps.push(st); st = st.next?.block; }
        if (!steps.length) return; if (hasWait(kid(b, 'STEPS'))) { missing.add('WAIT UNTIL / DELAY inside a SEQUENCE step'); return; }
        const v = sq(n); const first = 1; const outer = curSeq;
        let s0 = `IF NOT ${v}_EX THEN ${v}_EX := TRUE; ${v}_CUR := ${first}; ${v}_NXT := -1; ${v}_T0 := __T; ${v}_INI := ${first}; ${v}_CH := __N; END_IF;\nCASE ${v}_CUR OF\n`;
        steps.forEach((sb, i) => { const id = String(fld(sb, 'ID') || '').trim(); let nx = String(fld(sb, 'GOTO') || 'next').trim(); const to = !nx || nx === 'next' ? (i + 1) % steps.length + 1 : nx.toUpperCase() === 'END' ? 0 : stepNo(n, nx);
          curSeq = n; const acts = plain(kid(sb, 'DO')); const c = kid(sb, 'T') ? X(kid(sb, 'T')) : { pre: '', v: 'FALSE', ty: 'b' as const }; curSeq = outer;
          s0 += `${stepNo(n, id)}:\n${acts}${c.pre}IF ${B(c)} THEN ${v}_NXT := ${to}; END_IF;\n`; });
        add(m, s0 + `0:\n__NOP := FALSE;\nELSE\n${v}_NXT := ${first};\nEND_CASE;\n`); return; }
      case 'hy_goto': { const [n, st] = String(fld(b, 'TO') || '/').split('/'); if (!seqDefs.has(n)) { problems.push(`Go to step: no sequence ${n}`); return; } const v = sq(n); const k2 = stepNo(n, st);
        add(m, `IF ${v}_EX THEN ${v}_NXT := ${k2}; ELSE ${v}_EX := TRUE; ${v}_CUR := ${k2}; ${v}_NXT := -1; ${v}_T0 := __T; ${v}_INI := ${k2}; ${v}_CH := __N; END_IF;\n`); return; }
      case 'hy_seq_reset': { const n = String(fld(b, 'SEQ') || ''); if (!seqDefs.has(n)) { problems.push(`Reset sequence: no sequence ${n}`); return; } const v = sq(n); add(m, `IF ${v}_EX THEN ${v}_NXT := ${v}_INI; END_IF;\n`); return; }
      case 'hy_seq_hold': { const n = String(fld(b, 'SEQ') || ''); if (!seqDefs.has(n)) { problems.push(`Hold sequence: no sequence ${n}`); return; } const v = sq(n); const c = V(b, 'COND', 'b'); add(m, `${c.pre}IF ${v}_EX AND ${B(c)} THEN ${v}_HLD := __N; END_IF;\n`); return; }
      case 'hy_par': { const n = String(fld(b, 'NAME') || '').trim(); if (['B1', 'B2', 'B3'].some(k => hasWait(kid(b, k)))) { missing.add('WAIT UNTIL / DELAY inside PARALLEL'); return; } const l = D('__PA' + nk() + '_L', 'LREAL', '-9.0');
        // a PARALLEL that did not run in the previous scan starts its sequences again from their first step
        add(m, `IF ${l} < __N - 1.0 THEN ${(parDefs.get(n) || []).map(x => `${sq(x)}_EX := FALSE; `).join('')}END_IF;\n${l} := __N;\n`);
        ['B1', 'B2', 'B3'].forEach(k => seq(m, kid(b, k))); return; }
      case 'hy_pid': { const n = String(fld(b, 'NAME') || '').trim(); const v = pid(n); const ex = (k: string, d: string) => kid(b, k) ? X(kid(b, k)) : { pre: '', v: d, ty: 'n' as const };
        const pv = V(b, 'PV', 'n'), sp = V(b, 'SP', 'n'), kp = V(b, 'KP', 'n'), ti = ex('TI', '0.0'), td = ex('TD', '0.0'), lo = V(b, 'LO', 'n'), hi = ex('HI', '100.0'); const en = kid(b, 'EN') ? X(kid(b, 'EN')) : { pre: '', v: 'TRUE', ty: 'b' as const };
        const sg = fld(b, 'DIR') === 'R' ? '-1.0' : '1.0';
        // v0.8.0's PID, operation for operation (plc/runtime.ts pid)
        add(m, `${pv.pre}${v}_PV_ := ${N(pv)};\n${sp.pre}${v}_SP_ := ${N(sp)};\n${kp.pre}${v}_KP := ${N(kp)};\n${ti.pre}${v}_TI := ${N(ti)};\n${td.pre}${v}_TD := ${N(td)};\n${lo.pre}${v}_LO := ${N(lo)};\n${hi.pre}${v}_HI := ${N(hi)};\n${en.pre}${v}_EN := ${B(en)};\n`
          + `IF ${v}_LO > ${v}_HI THEN ${v}_X := ${v}_LO; ${v}_LO := ${v}_HI; ${v}_HI := ${v}_X; END_IF;\n`
          + `IF NOT ${v}_EX THEN ${v}_EX := TRUE; ${v}_I := 0.0; ${v}_OK := FALSE; ${v}_OUT := ${v}_LO; ${v}_E := 0.0; END_IF;\n${v}_SP := ${v}_SP_; ${v}_PV := ${v}_PV_;\n`
          + `IF NOT ${v}_EN THEN ${v}_I := 0.0; ${v}_PV1 := ${v}_PV_; ${v}_OK := TRUE; ${v}_OUT := ${v}_LO; ${v}_E := 0.0;\nELSE\n`
          + `${v}_X := ${sg} * (${v}_SP_ - ${v}_PV_);\nIF ${v}_OK THEN ${v}_DPV := ${sg} * (${v}_PV_ - ${v}_PV1) / __DT; ELSE ${v}_DPV := 0.0; END_IF;\n${v}_PV1 := ${v}_PV_; ${v}_OK := TRUE;\n`
          + `IF ${v}_TI > 0.0 THEN ${v}_IN := ${v}_I + ${v}_KP * ${v}_X * __DT / ${v}_TI; ELSE ${v}_IN := 0.0; END_IF;\n${v}_U := ${v}_KP * ${v}_X + ${v}_IN - ${v}_KP * ${v}_TD * ${v}_DPV;\n`
          + `IF ${v}_U > ${v}_HI THEN ${v}_U := ${v}_HI; IF ${v}_X > 0.0 THEN ${v}_IN := MIN(${v}_I, ${v}_IN); END_IF;\nELSIF ${v}_U < ${v}_LO THEN ${v}_U := ${v}_LO; IF ${v}_X < 0.0 THEN ${v}_IN := MAX(${v}_I, ${v}_IN); END_IF;\nEND_IF;\n`
          + `${v}_I := ${v}_IN; ${v}_OUT := ${v}_U; ${v}_E := ${v}_X;\nEND_IF;\n`); return; }
      case 'hy_act': { const n = sig(fld(b, 'SIG'), ['out'], 'Activate'); if (n) { store(n); add(m, `__A_${n} := TRUE;\n`); } return; }
      case 'hy_aout': { const n = sig(fld(b, 'SIG'), ['aout'], 'Set analog'); if (n) { aout(n); const v = V(b, 'V', 'n'); add(m, `${v.pre}${n} := ${N(v)}; __W_${n} := TRUE;\n`); } return; }
      case 'hy_var_set': case 'hy_var_change': { const v = vars.get(fld(b, 'VAR')); if (!v) { problems.push('a SET variable block has no variable'); return; } const n = varName.get(v.id)!;
        if (b.type === 'hy_var_change') { const d = V(b, 'D', 'n'); add(m, `${d.pre}${n} := ${v.type === 'INT' ? `TO_LREAL(${n})` : n} + ${N(d)};\n`); return; }
        const e = V(b, 'V', v.type === 'BOOL' ? 'b' : v.type === 'STRING' ? 's' : 'n');
        if (v.type === 'STRING' && e.ty !== 's') missing.add('hy_var_set (number into a text variable)');
        add(m, `${e.pre}${n} := ${v.type === 'BOOL' ? B(e) : v.type === 'STRING' ? e.v : N(e)};\n`); return; }
      case 'hy_latch': { const v = vars.get(fld(b, 'VAR')); if (!v) { problems.push('LATCH has no variable'); return; } const n = varName.get(v.id)!; const s = V(b, 'S', 'b'), r = V(b, 'R', 'b');
        add(m, `${s.pre}${r.pre}${n} := ${fld(b, 'MODE') === 'RESET' ? `NOT ${B(r)} AND (${B(s)} OR ${n})` : `${B(s)} OR (${n} AND NOT ${B(r)})`};\n`); return; }
      case 'hy_timer': { const nm = String(fld(b, 'NAME') || ''); const T = timer(nm); const kind = fld(b, 'KIND') || 'TON'; const i = V(b, 'IN', 'b'), pt = V(b, 'PT', 'n'); const x = tmp('b');
        let s = `${i.pre}${pt.pre}${x} := ${B(i)}; ${T}_PT := MAX(0.0, ${N(pt)});\nIF ${T}_SC < __N - 1.0 THEN ${T}_IN := FALSE;${kind !== 'TOF' ? ` ${T}_Q := FALSE; ${T}_ET := 0.0;` : ''} END_IF;\n${T}_SC := __N;\n`;
        if (kind === 'TON') s += `IF ${x} AND NOT ${T}_IN THEN ${T}_T0 := __T; END_IF;\nIF ${x} THEN ${T}_ET := MIN(__T - ${T}_T0, ${T}_PT); ELSE ${T}_ET := 0.0; END_IF;\n${T}_Q := ${x} AND (__T - ${T}_T0 >= ${T}_PT - 1.0E-9);\n`;
        else if (kind === 'TOF') s += `IF ${x} THEN ${T}_Q := TRUE; ${T}_ET := 0.0; ELSE IF ${T}_IN THEN ${T}_T0 := __T; END_IF; ${T}_ET := MIN(__T - ${T}_T0, ${T}_PT); ${T}_Q := ${T}_Q AND (__T - ${T}_T0 < ${T}_PT - 1.0E-9); END_IF;\n`;
        else s += `IF ${x} AND NOT ${T}_IN AND NOT ${T}_Q THEN ${T}_T0 := __T; ${T}_Q := TRUE; END_IF;\nIF ${T}_Q THEN ${T}_ET := MIN(__T - ${T}_T0, ${T}_PT); IF __T - ${T}_T0 >= ${T}_PT - 1.0E-9 THEN ${T}_Q := FALSE; END_IF; ELSIF NOT ${x} THEN ${T}_ET := 0.0; END_IF;\n`;
        add(m, s + `${T}_IN := ${x};\n`); return; }
      case 'hy_tonr': { const nm = String(fld(b, 'NAME') || ''); const T = timer(nm); const i = V(b, 'IN', 'b'), pt = V(b, 'PT', 'n'), r = V(b, 'R', 'b'); const x = tmp('b'), rr = tmp('b');
        add(m, `${i.pre}${pt.pre}${r.pre}${x} := ${B(i)}; ${rr} := ${B(r)}; ${T}_PT := MAX(0.0, ${N(pt)});\nIF ${T}_SC < __N - 1.0 THEN ${T}_IN := FALSE; END_IF;\n${T}_SC := __N;\n` +
          `IF ${rr} THEN ${T}_ET := 0.0; ELSIF ${x} AND ${T}_IN THEN ${T}_ET := MIN(${T}_PT, ${T}_ET + (__T - ${T}_T0)); END_IF;\n${T}_T0 := __T; ${T}_Q := NOT ${rr} AND (${T}_ET >= ${T}_PT - 1.0E-9);\n${T}_IN := ${x} AND NOT ${rr};\n`); return; }
      case 'hy_counter': { const nm = String(fld(b, 'NAME') || ''); const C = counter(nm); const kind = fld(b, 'KIND') || 'CTU';
        if (kind === 'CTD' && ipfx) { D(C + '_KIND_CTD', 'BOOL', 'FALSE'); const j = decl.findIndex(l => l.startsWith(`    ${C}_KIND_CTD :`)); decl[j] = `    ${C}_KIND_CTD : BOOL := TRUE;`; }
        const up = kind !== 'CTD' ? V(b, 'UP', 'b') : { pre: '', v: 'FALSE', ty: 'b' as const }, dn = kind !== 'CTU' ? V(b, 'DOWN', 'b') : { pre: '', v: 'FALSE', ty: 'b' as const };
        const rs = kid(b, 'RESET') ? X(kid(b, 'RESET')) : { pre: '', v: 'FALSE', ty: 'b' as const }, ld = kid(b, 'LOAD') ? X(kid(b, 'LOAD')) : { pre: '', v: 'FALSE', ty: 'b' as const }; const pv = V(b, 'PV', 'n');
        const u = tmp('b'), d = tmp('b');
        add(m, `${up.pre}${dn.pre}${rs.pre}${ld.pre}${pv.pre}${u} := ${B(up)}; ${d} := ${B(dn)}; ${C}_PV := ${N(pv)};\n`
          + (kind === 'CTD' ? `IF ${C}_NEW THEN ${C}_CV := ${C}_PV; END_IF;\n` : '') + `${C}_NEW := FALSE;\n`
          + `IF ${B(rs)} THEN ${C}_CV := 0; ELSIF ${B(ld)} THEN ${C}_CV := ${C}_PV; ELSE IF ${u} AND NOT ${C}_UP THEN ${C}_CV := ${C}_CV + 1; END_IF; IF ${d} AND NOT ${C}_DN THEN ${C}_CV := ${C}_CV - 1; END_IF; END_IF;\n`
          + `${C}_UP := ${u}; ${C}_DN := ${d};\n${C}_Q := ${kind === 'CTD' ? `${C}_CV <= 0` : `${C}_CV >= ${C}_PV`};\n`); return; }
      case 'hy_counter_reset': { const nm = String(fld(b, 'NAME') || ''); const C = counter(nm); add(m, `IF NOT ${C}_NEW THEN ${C}_CV := 0; ${C}_Q := ${C}_KIND_CTD; END_IF;\n`); D(C + '_KIND_CTD', 'BOOL', 'FALSE'); return; }
    }
  };
  // ---- the program ----
  const sorted = [...tops].sort((a, b) => (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0));
  const count: Record<string, number> = {}; sorted.forEach(b => { if (HAT_OK.includes(b.type)) count[b.type] = (count[b.type] || 0) + 1; });
  let start: any = null; const mains: any[] = []; const evb: Record<string, any> = {};
  sorted.forEach(b => {
    if (b.type === 'hy_comment') return;
    if (!HAT_OK.includes(b.type)) { if (b.type === 'hy_array') { let x = b.next?.block; while (x && (x.type === 'hy_array' || x.type === 'hy_comment')) x = x.next?.block; } return; } // definitions are written out where they are called // loose stacks never run in Blocks either
    if (b.type === 'hy_start') { if (!start) start = b; return; }
    if (b.type === 'hy_main') { if (mains.every(x => x.type !== 'hy_main')) mains.push(b); return; }
    if (b.type === 'hy_task') { mains.push(b); return; }
    const body: any[] = []; let x = b.next?.block; while (x) { if (x.type !== 'hy_comment') body.push(x); x = x.next?.block; }
    // ON E-STOP, ON RESET, ON FAULT run once, to the end, when the event happens (no WAIT / DELAY in them, as in Blocks)
    if (evb[b.type]) return; evb[b.type] = b; if (b.type === 'hy_estop') meta.estopOff = body.length === 1 && body[0].type === 'hy_outs_off';
    if (hasWait(b.next?.block)) missing.add(`WAIT UNTIL / DELAY in ${HUMAN[b.type] || b.type}`);
  });
  const kindOf = (ty: string, n: string, d: string) => { let k = ''; tops.forEach(tb => { const w = (b: any) => { if (!b || k) return; if (b.type === ty && String(fld(b, 'NAME') || '') === n) k = fld(b, 'KIND') || d; Object.values(b.inputs || {}).forEach((i: any) => w(i.block)); w(b.next?.block); }; w(tb); }); return k || d; };
  // Blocks keeps MAIN LOOP and TASK stacks in the order of compile.ts: hats sorted top-to-bottom, the first MAIN LOOP only
  const mainOrder = sorted.filter(b => mains.includes(b));
  // counters declared by CTD start at PV: mark the kind for RESET COUNTER
  tops.forEach(tb => { const w = (b: any) => { if (!b) return; if (b.type === 'hy_counter' && fld(b, 'KIND') === 'CTD') { const C = counter(String(fld(b, 'NAME') || '')); D(C + '_KIND_CTD', 'BOOL', 'FALSE'); const i = decl.findIndex(l => l.startsWith(`    ${C}_KIND_CTD :`)); decl[i] = `    ${C}_KIND_CTD : BOOL := TRUE;`; }
    Object.values(b.inputs || {}).forEach((i: any) => w(i.block)); w(b.next?.block); }; w(tb); });
  const machine = (b: any, pc: string, label: string, restart: boolean): string => {
    if (!hasWait(b.next?.block)) { const code = plain(b.next?.block); return `(* ${label} *)\n${code || '(* empty *)\n'}`; }
    D(pc, 'DINT', '0'); meta.pcs.push(pc); const m: M = { pc, states: [''], cur: 0 }; seq(m, b.next?.block);
    add(m, restart ? `${pc} := 0; __GO := FALSE; (* the stack has ended: it starts again at the next scan *)\n` : `${pc} := -1; __GO := FALSE;\n`);
    return `(* ${label}: a state machine, because it waits *)\n__GO := TRUE;\nWHILE __GO DO\nCASE ${pc} OF\n${m.states.map((s, i) => `${i}:\n${s}`).join('')}ELSE\n__GO := FALSE;\nEND_CASE;\nEND_WHILE;\n`;
  };
  let body = '';
  const startCode = start ? machine(start, '__START', 'ON START', false) : '';
  const startWaits = !!start && hasWait(start.next?.block);
  const mainCode = mainOrder.map((b, i) => machine(b, '__M' + (i + 1), b.type === 'hy_main' ? 'MAIN LOOP' : 'TASK ' + (i + 1), true)).join('');
  D('__GO', 'BOOL', 'FALSE');
  if (start && !startWaits) { D('__STARTED', 'BOOL', 'FALSE'); body += `IF NOT __STARTED THEN\n${startCode}__STARTED := TRUE;\nEND_IF;\n`; }
  else if (startWaits) body += `IF __START >= 0 THEN\n${startCode}END_IF;\n`;
  body += startWaits ? `IF __START < 0 THEN\n${mainCode}END_IF;\n` : mainCode;
  // the event bodies: the runtime runs one extra scan with __HAT = 1 (E-STOP), 2 (RESET) or 3 (FAULT)
  const evCode = (k: string) => evb[k] ? plain(evb[k].next?.block) : '';
  const est = evCode('hy_estop'), rst = evCode('hy_reset'), flt = evCode('hy_fault');
  D('__HAT', 'DINT', '0'); D('__WCLR', 'BOOL', 'TRUE');
  body = `IF __HAT = 0 THEN\n${body}ELSIF __HAT = 1 THEN\n${est || '__NOP := FALSE;\n'}ELSIF __HAT = 2 THEN\n${rst || '__NOP := FALSE;\n'}ELSE\n${flt || '__NOP := FALSE;\n'}END_IF;\n`;
  // ALL OUTPUTS OFF: every kept output and every ACTIVATE of this scan off, analog outputs to 0
  body = body.split('(*ALLOFF*)').join(meta.stores.map(n => `__S_${n} := FALSE; __A_${n} := FALSE;`).join(' ') + meta.aouts.map(n => ` ${n} := 0.0;`).join('') + ' __NOP := FALSE;');
  expand.forEach(e => { if (e.n > 1 && has(e.body, STATEFUL)) missing.add(`${e.what} called in two places while it uses EDGE, TRUE FOR, HYSTERESIS, RAMP or FILTER (each would get its own memory in ST)`); });
  const usedArr = [...arrays.values()].filter(a => declared.has(a.v));
  if (usedArr.length) { D('__ARINIT', 'BOOL', 'FALSE'); D('__ARI', 'DINT', '0'); body = `IF NOT __ARINIT THEN\n${usedArr.map(a => `__ARI := 1; WHILE __ARI <= ${a.size} DO ${a.v}[__ARI] := ${lit(a.init)}; __ARI := __ARI + 1; END_WHILE;\n`).join('')}__ARINIT := TRUE;\nEND_IF;\n` + body; }
  // a new scan (MAIN LOOP or E-STOP; a FAULT or RESET event continues the scan it belongs to): no output written twice yet
  body = `__EV := '';\nIF __WCLR THEN\n${meta.stores.map(n => `__WC_${n} := FALSE;`).join(' ') || '__NOP := FALSE;'}\nEND_IF;\n` + body;
  // outputs: kept value OR activated in this scan; ACTIVATE flags clear for the next scan
  meta.stores.forEach(n => { body += `${n} := __S_${n} OR __A_${n};\n__AO_${n} := __A_${n};\n__A_${n} := FALSE;\n`; });
  // GRAFCET: transitions fire at the end of the scan (not after RESET, which happens between scans: the next scan's end does it)
  if (seqv.size) body += `IF __HAT <> 2 THEN\n${[...seqv.values()].map(v => `IF ${v}_EX THEN\nIF ${v}_HLD = __N THEN ${v}_NXT := -1;\nELSIF ${v}_NXT >= 0 AND ${v}_NXT <> ${v}_CUR THEN ${v}_CUR := ${v}_NXT; ${v}_T0 := __T + __DT; ${v}_CH := __N; ${v}_NXT := -1;\nELSE ${v}_NXT := -1;\nEND_IF;\nEND_IF;\n`).join('')}END_IF;\n`;
  meta.seqs = bc?.seqs || [];
  const tonr = new Set<string>(); tops.forEach(tb => { const w = (b: any) => { if (!b) return; if (b.type === 'hy_tonr') tonr.add(String(fld(b, 'NAME') || '')); Object.values(b.inputs || {}).forEach((i: any) => w(i.block)); w(b.next?.block); }; w(tb); });
  timers.forEach(n => meta.timers!.push({ name: n, v: tName(n), kind: tonr.has(n) ? 'TONR' : kindOf('hy_timer', n, 'TON') }));
  counters.forEach(n => meta.counters!.push({ name: n, v: cName(n), kind: kindOf('hy_counter', n, 'CTU') }));
  if (!mainOrder.length) problems.push('no MAIN LOOP: the program does nothing while running');
  // indent for reading
  const indent = (s: string) => { let d = 1; return s.split('\n').map(l => { const x = l.trim(); if (!x) return ''; if (/^(END_IF|END_WHILE|END_CASE|ELSE$|ELSIF|END_FOR)/.test(x)) d = Math.max(1, d - 1); const out = '  '.repeat(d) + x; if (/^(IF .* THEN$|ELSIF .* THEN$|ELSE$|WHILE .* DO$|CASE .* OF$|-?\d+:$)/.test(x)) d++; if (/^-?\d+:$/.test(x)) d--; return out; }).filter(Boolean).join('\n'); };
  const pname = String(prog.name || 'Main').replace(/[^\w]/g, '_').replace(/^(?=[0-9])/, 'P_') || 'Main';
  const code = `(* "${String(prog.name).replace(/\*\)/g, '* )')}" translated from Blocks by HYDRA. The Blocks program is kept unchanged.
   __T, __N and __DT are the program time (s), the scan number and the scan period (s), set by the PLC runtime every scan. *)
VAR_GLOBAL
    __T : LREAL;
    __N : LREAL;
    __DT : LREAL := ${lit((prog.scanMs || 10) / 1000)};
END_VAR
PROGRAM ${RESERVED.has(pname.toUpperCase()) ? pname + '_ST' : pname}
VAR
${decl.join('\n')}
END_VAR
${indent(body)}
END_PROGRAM
`;
  const miss = [...missing];
  return { ok: !miss.length && !problems.length, code, missing: miss.map(m => HUMAN[m] ? `${HUMAN[m]} (${m})` : m), problems, meta };
}
