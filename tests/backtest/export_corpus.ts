// Backtest corpus for hydra-core: exports, as hydra-core circuit JSON plus a scenario the native tests replay,
//  * every golden circuit (tests/engine/golden_cases.ts) with its own steps,
//  * every hydraulic / pneumatic sample sheet with the 3-phase snapshot scenario (1 s as drawn, 1 s all valves in box a,
//    1 s all valves in their last box),
//  * every fluid library part placed on a standard test rig (supply + part + tank / silencer on every other port), at its
//    default values, run as drawn and then in each valve box.
// The native suites (hydra-core/crates/hydra-sim/tests/backtest_corpus.rs, conservation.rs and
// hydra-physics/tests/parts_corpus.rs) read these files; golden/backtest/expected_*.json hold the recorded results.
// node tests/node/run.mjs app tests/backtest/export_corpus.ts /tmp/x.json   (OUT=<dir>, default golden/backtest)
import { STD, STD_VALVES, SAMPLES } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { packItems, initPacks } from '@app/library/packs';
import { kvSet } from '@app/db';
import { sampleProject } from '@app/project';
import { exportSheet } from '@app/engine/export';
import { GOLDEN } from '../engine/golden_cases';
import { buildProject, Golden, PartDef, LineDef } from '../engine/golden_lib';
import { primeValves } from '../node/compare';

const env = (globalThis as any).process.env;
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const ST = { beta: 1.4e9, rho: 870, pilotAuto: true, nu40: 46, temp: 40, tol: 1e-6, hmax: 1e-3 };
const BAR = 1e5;

// one golden circuit: its circuit JSON and its steps with part tags turned into the engine's part keys
function goldenCase(g: Golden) {
  const { p, shId } = buildProject(g);
  const { flat, json } = exportSheet(p, shId, { ...ST, ...(g.settings || {}) });
  const key = (tag: string) => { const e = flat.els.find((x: any) => x.tag === tag); if (!e) throw new Error('no tag ' + tag); return e.key; };
  const posOf = (tag: string, pos: any) => { const je: any = json.els.find((x: any) => x.key === key(tag)); const n = je.valve.n, rest = je.valve.rest;
    return pos === 'a' ? 0 : pos === 'b' ? n - 1 : pos === 'rest' ? rest : pos === 'on' ? (n === 2 ? 1 - rest : 0) : pos; };
  const steps = g.steps.map((s: any) => 't' in s ? { run: s.t } : 'wait' in s ? { wait: { key: key(s.wait), ...(s.ge != null ? { ge: s.ge / 1000 } : { le: s.le / 1000 }), max: s.max } }
    : 'cmd' in s ? { cmd: [key(s.cmd), posOf(s.cmd, s.pos)] } : 'live' in s ? { live: [key(s.live[0]), s.live[1], s.live[2]] } : 'toggle' in s ? { toggle: key(s.toggle) } : { plc: s.plc });
  const plc = g.plc ? { src: g.plc.st, scan: g.plc.scan, io: g.plc.io.map(b => ({ var: b.var, ...(b.out ? { out: { key: key(b.out.tag), sol: b.out.sol } } : {}), ...(b.in ? { in: { key: key(b.in.tag), field: b.in.field } } : {}) })) } : null;
  return { name: `golden ${g.id} ${g.name}`, circuit: json, steps, dt: g.dt || 0.01, ...(plc ? { plc } : {}) };
}

// the test rig of one library part
const isFluid = (g: any) => g && (g.domain === 'hydraulic' || g.domain === 'pneumatic');
function rigCase(ref: string, reverse: boolean) {
  const g: any = geomOf(ref); const pneu = g.domain === 'pneumatic'; const ports: any[] = g.ports || [];
  const work = ports.filter(q => q.role !== 'pilot'); const parts: PartDef[] = []; const lines: LineDef[] = [];
  const vals: any = {}; if (g.cls === 'cylinder' || g.cls === 'rotary') vals.startFrac = 0.5;
  parts.push(['U', ref, 'UUT', vals]);
  let sink = 0; const toSink = (port: string) => { const k = 'K' + sink++; parts.push([k, pneu ? 'std:p_silencer' : 'std:h_tank', k]); lines.push(['U.' + port, k + (pneu ? '.3' : '.T')]); };
  let fed: string[] = [];
  if (g.cls === 'pump' || g.cls === 'pumpmotor') {
    // a pump or compressor makes its own flow: its outlet into a relief valve (oil) or a receiver bled to air (air)
    const outs = pneu ? work.filter(q => q.key === '1' || q.key === 'V') : work.filter(q => ['P', 'P1', 'P2'].includes(q.key));
    const o = outs.length ? outs : work.filter(q => q.key === (String((defaults(g) as any).dir || '').startsWith('B') ? 'B' : 'A'));
    o.forEach((q, i) => { if (pneu) { parts.push(['RC' + i, 'std:p_receiver', 'RC' + i, { vol: 0.01 }], ['TH' + i, 'std:p_oneway', 'TH' + i, { open: 20 }], ['X' + i, 'std:p_silencer', 'X' + i]);
        lines.push(['U.' + q.key, 'RC' + i + '.1'], ['RC' + i + '.1', 'TH' + i + '.2'], ['TH' + i + '.1', 'X' + i + '.3']); }
      else { parts.push(['R' + i, 'std:h_relief', 'R' + i, { set: 100 * BAR }], ['RT' + i, 'std:h_tank', 'RT' + i]); lines.push(['U.' + q.key, 'R' + i + '.P'], ['R' + i + '.T', 'RT' + i + '.T']); } fed.push(q.key); });
  } else if (work.length) {
    // supply on the first work port (the second one for the reverse run), every other port to tank / silencer
    const order = reverse && work.length >= 2 ? [work[1], work[0], ...work.slice(2)] : work; const inP = order.find(q => q.key === 'P' && !reverse) || order[0];
    if (pneu) { parts.push(['S', 'std:p_source', 'S']); lines.push(['S.1', 'U.' + inP.key]); }
    else { parts.push(['P1', 'std:h_pump_fixed', 'P1'], ['R1', 'std:h_relief', 'R1', { set: 160 * BAR }], ['T1', 'std:h_tank', 'T1'], ['T2', 'std:h_tank', 'T2']);
      lines.push(['P1.S', 'T1.T'], ['P1.P', 'R1.P'], ['R1.T', 'T2.T'], ['P1.P', 'U.' + inP.key]); }
    fed.push(inP.key);
  }
  ports.filter(q => !fed.includes(q.key)).forEach(q => toSink(q.key));
  const gd: Golden = { id: 0, name: 'rig ' + ref, type: pneu ? 'pneumatic' : 'hydraulic', parts, lines, steps: [], probes: [], check: () => ({ ok: true, msg: '' }) };
  const { p, shId } = buildProject(gd); const { flat, json } = exportSheet(p, shId, ST);
  const uut = flat.els.find((x: any) => x.tag === 'UUT'); const je: any = uut ? json.els.find((x: any) => x.key === uut.key) : null;
  const steps: any[] = [{ run: 0.5 }]; if (je?.valve) for (let b = 0; b < je.valve.n; b++) steps.push({ cmd: [je.key, b] }, { run: 0.4 });
  return { name: `rig ${ref}${reverse ? ' reverse' : ''}`, circuit: json, steps, dt: 0.02 };
}

export async function run(api: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks();
  const out = env.OUT || 'golden/backtest'; fs.mkdirSync(out, { recursive: true }); const errs: string[] = [];
  const golden: any[] = []; for (const g of GOLDEN) { try { golden.push(goldenCase(g)); } catch (e: any) { errs.push(`golden ${g.id}: ${e.message}`); } }
  const samples: any[] = [];
  for (const s of SAMPLES) { const p: any = sampleProject(s.id); Object.values(p.circuits).forEach((sh: any) => { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') return;
    try { samples.push({ name: `sample ${s.id}/${sh.name}`, circuit: exportSheet(p, sh.id, ST).json, steps: [{ run: 1 }, { cmdAll: 'a' }, { run: 1 }, { cmdAll: 'b' }, { run: 1 }], dt: 0.02 }); } catch (e: any) { errs.push(`sample ${s.id}/${sh.name}: ${e.message}`); } }); }
  const refs = new Set<string>(); for (const x of STD as any[]) refs.add('std:' + x.id); for (const x of STD_VALVES as any[]) refs.add('std:' + x.id); for (const x of packItems.value as any[]) refs.add('std:' + x.id);
  const library: any[] = [];
  for (const ref of [...refs].sort()) { let g: any; try { g = geomOf(ref); } catch { continue; } if (!isFluid(g) || !(g.ports || []).length) continue;
    try { library.push(rigCase(ref, false)); const work = g.ports.filter((q: any) => q.role !== 'pilot'); if (work.length === 2 && g.cls !== 'pump' && g.cls !== 'pumpmotor' && !g.valve) library.push(rigCase(ref, true)); }
    catch (e: any) { errs.push(`${ref}: ${e.message}`); } }
  const w = (name: string, cases: any[]) => fs.writeFileSync(`${out}/${name}`, JSON.stringify({ about: 'hydra-core backtest corpus (tests/backtest/export_corpus.ts); circuit JSON as engine/export.ts writes it, steps replayed by the native backtests', cases }));
  w('corpus_golden.json', golden); w('corpus_samples.json', samples); w('corpus_library.json', library);
  return { summary: { golden: golden.length, samples: samples.length, library: library.length, errors: errs }, failed: errs.length };
}
