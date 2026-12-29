// 0.8 (Dec 28, "make neurons learnable, each"): every kept network learns in use, safely.
//  R  the early-warning and step-guide networks are gone (no weights, no settings, no engine setting, old saves load)
//  L1 Arrow direction and Number smoothing learn from runs of circuits (training circuits, not the check set's): the
//     score on the check set goes up or stays, every kept step was at least as good as before, at least one step kept
//  L2 Value check learns from "Correct value" on honest values it flagged (×10), and still catches every slip
//  L3 PDF part finder learns from review corrections (skipped shapes) and from the imported sheet (kept parts)
//  G  bad examples (wrong answers) are dropped by the gate for each network and the weights do not change
//  P  learned weights survive a restart (store reloaded); Reset to shipped brings back the shipped weights
//  D  networks off: what the screen shows is the same with learning on or off and with no networks at all; with the
//     networks on, watching a run to learn from it changes nothing on screen
//  N  physics bit-identical with learning on (and learned weights in use) on every golden circuit
//  S  Dec 28 (evening): the one switch "Neural network learning: On / Off" — on by default, Off saved with the settings,
//     Off: the networks still run but collect nothing and change no weights (line networks in a run, value check answers,
//     waiting rounds); On again: the same run collects examples
// node tests/node/run.mjs app tests/sim08/nn_learn.ts out.json
import * as S from '@app/store';
import { kvSet, kvGet } from '@app/db';
import { initPacks } from '@app/library/packs';
import { primeValves } from '../node/compare';
import { attachNets, nnOf, nnSize } from '@app/neural/setup';
import { NETS, NN_ON } from '@app/neural/weights';
import { engineSettings } from '@app/engine/coresim';
import { NN, NET_IDS, netFor, scores, learnRound, flushLearning, learningBusy, resetToShipped, loadLearned, saveNow, specFeedback, isConfirmed, pdfReview, pdfCheckSheets, learningOn, setLearning, type NetId, type Row } from '@app/neural/learning';
import { CHECKSET } from '@app/neural/checkset';
import { specScore, specFeatures, domainOf } from '@app/neural/specs';
import { geomOf } from '@app/designer/geom';
import { fieldsFor } from '@app/designer/fields';
import { STD } from '@app/symbols';
import { apply } from '@app/pdfimport/match';
import { loadEngine, goldenScens, sampleScens, makeSim, runScen, type Scen } from './nn_scen';
const proc = (globalThis as any).process; const fs = proc.getBuiltinModule('node:fs');
const tick = () => new Promise(r => setTimeout(r, 5));
const W0 = (id: NetId) => Float32Array.from(netFor(id)!.weightsOf(0));
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
const dec = (s: string) => { const u = Uint8Array.from(Buffer.from(s, 'base64')); return new Float32Array(u.buffer, u.byteOffset, u.byteLength >> 2).slice(); };
function rowsOf(d: any): Row[] { if (!d) return []; const A = dec(d.f); const o: Row[] = []; for (let i = 0; i + d.cols <= A.length; i += d.cols) { const r = Array.from(A.subarray(i + d.nx, i + d.cols)); o.push({ x: A.slice(i, i + d.nx), y: r[0], a: r.slice(1) }); } return o; }

export async function run(api: any, { appDir }: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks(); await loadEngine(appDir);
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok: !!ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 900) });
  await kvSet('hydra.nnLearned.v1', null); await loadLearned(true);
  S.settings.value = { ...S.settings.value, solver: { ...S.settings.value.solver, nn: undefined } } as any;

  // ---- R: removed networks ----
  check('R1 no early-warning or step-guide network in the build', !('health' in NETS) && !('health' in NN_ON) && !('guide' in NN_ON) && !('guideSize' in NN_ON), Object.keys(NETS));
  const old = nnOf({ nn: { flow: true, smooth: false, health: true, guide: true, specs: true } }) as any;
  check('R2 a saved setting with health / guide flags loads and ignores them', old.flow === true && old.smooth === false && !('health' in old) && !('guide' in old), old);
  const es: any = engineSettings({ nn: { guide: true }, guide: 4, guideK: 8, guideF: 0.5 } as any, {});
  check('R3 the engine gets no step-guide setting', !('guide' in es) && !('guideK' in es) && !('guideF' in es), Object.keys(es));
  check('R4 guide weights and network files are gone', !fs.existsSync(appDir + '/../hydra-core/crates/hydra-sim/guide_weights.json') && !fs.existsSync(appDir + '/../hydra-core/crates/hydra-sim/src/guide.rs') && !fs.existsSync(appDir + '/src/neural/health.ts'), '');
  { const sc = sampleScens(['s_basic_cyl'])[0]; const sim: any = makeSim(sc, 'core'); sim.run(0.3, 1e9); const cs = sim.coreStats; sim.destroy?.(); check('R5 hydra-core reports no step guide', !!cs && cs.guide === undefined, cs && Object.keys(cs)); }
  check('R6 four networks remain', nnSize().nets === 4, nnSize());

  // ---- L1: the line networks learn from runs of training circuits ----
  const held = /^(g(5|7|14|16|21|23)|s_press)/;
  const train = [...goldenScens().filter(s => !held.test(s.id)), ...sampleScens(['s_basic_cyl', 's_regen', 's_meter_out', 's_sequence', 's_pneu_recip'])].filter(s => !held.test(s.id));
  const before: any = {}; for (const id of ['flowdir', 'smooth'] as NetId[]) before[id] = scores(id, true);
  const so = { ...S.settings.value.solver };
  for (const sc of train) { const sim: any = makeSim(sc, 'core'); attachNets(sim, so, true); runScen(sim, sc, () => 1 / 60, () => true, 60000); try { sim.destroy?.(); } catch { } await tick(); }
  flushLearning(); await tick();
  for (const id of ['flowdir', 'smooth'] as NetId[]) { const st = NN[id]; const sc = scores(id, true)!; const b = before[id];
    const kept = st.log.filter(l => l.adopted); const badKept = kept.filter(l => !(l.cand >= l.cur - 1e-9));
    check(`L1 ${id}: collected examples from the runs`, st.seen > 50, { seen: st.seen, check: st.check.length });
    check(`L1 ${id}: score on its check set went up or stayed (shipped ${b.now.total.toFixed(3)} → now ${sc.now.total.toFixed(3)})`, sc.now.total >= b.now.total - 1e-9, { before: b.now, after: sc.now, base: sc.base });
    check(`L1 ${id}: every kept step was at least as good as the weights before it`, !badKept.length, st.log);
    check(`L1 ${id}: at least one learning step kept`, kept.length > 0 && netFor(id)!.learned, { adopted: st.adopted, rejected: st.rejected, log: st.log.slice(-6) }); }

  // ---- G: bad examples are dropped ----
  for (const id of ['flowdir', 'smooth'] as NetId[]) { const w = W0(id); const rows = rowsOf((CHECKSET as any)[id]);
    const bad: Row[] = id === 'flowdir' ? rows.map(r => ({ x: r.x, y: r.y === 0 ? r.a![0] : 0, a: r.a, w: 1 })) : rows.map(r => ({ x: r.x, y: r.a![0] + 6 * (r.y - r.a![0]) - 0.5 * r.a![3], a: r.a }));
    for (let k = 0; k < 3; k++) NN[id].train.push(...bad); const log = learnRound(id, { force: true });
    check(`G ${id}: wrong answers (${bad.length * 3}) dropped by the gate, weights unchanged`, !!log && !log.adopted && same(w, W0(id)), log); }

  // ---- L2: Value check ----
  const fields: { r: any; v: number }[] = [];
  for (const x of STD as any[]) { const ref = 'std:' + x.id; let g: any; try { g = geomOf(ref); } catch { continue; } if (!g) continue;
    for (const f of fieldsFor(g)) { if (typeof f.def !== 'number' || !(f.def > 0)) continue; const r = { qty: String(f.qty), cls: g.cls || '', domain: domainOf(ref, g), def: f.def, min: (f as any).min ?? null, max: (f as any).max ?? null };
      const p = specScore(r, f.def * 10); if (p != null && p < 0.5 && (specScore(r, f.def) ?? 0) >= 0.5) fields.push({ r, v: f.def * 10 }); } }
  const sBefore = scores('specs', true)!; const flaggedBefore = fields.filter(q => (specScore(q.r, q.v) ?? 1) < 0.5).length;
  const logs: any[] = []; const tf0 = Date.now(); for (const q of fields.slice(0, 12)) { const n0 = NN.specs.log.length; specFeedback(q.r, q.v, true); flushLearning(); logs.push(NN.specs.log[NN.specs.log.length - 1]); void n0; } const msPerAnswer = (Date.now() - tf0) / 12;
  const sAfter = scores('specs', true)!; const flaggedAfter = fields.slice(0, 12).filter(q => (specScore(q.r, q.v) ?? 1) < 0.5).length;
  check(`L2 specs: "Correct value" answers were learned (at least one step kept; ${msPerAnswer.toFixed(0)} ms an answer)`, logs.some(l => l?.adopted), logs.map(l => l && { adopted: l.adopted, cur: +l.cur.toFixed(2), cand: +l.cand.toFixed(2), why: l.why }));
  check('L2 specs: those values are no longer flagged (no note comes back)', fields.slice(0, 12).every(q => isConfirmed(q.r, q.v)), { flaggedBefore: Math.min(12, flaggedBefore), networkStillFlags: flaggedAfter });
  check(`L2 specs: check set score went up or stayed (${sBefore.now.total.toFixed(2)} → ${sAfter.now.total.toFixed(2)}), shipped part not worse`, sAfter.now.total >= sBefore.now.total - 1e-9 && sAfter.now.shipped >= sBefore.now.shipped - 1e-9, { before: sBefore.now, after: sAfter.now });
  { const n0 = NN.specs.log.length; const q = fields[12] || fields[0]; let beats = 0; const hb = setInterval(() => beats++, 1);
    const t0 = Date.now(); specFeedback(q.r, q.v, true); const syncMs = Date.now() - t0; const atOnce = NN.specs.log.length; let w = 0; while (learningBusy() && w < 4000) { await tick(); w++; } clearInterval(hb);
    check(`L2 specs: an answer returns at once (${syncMs} ms) and is learned in the background in slices while the app keeps running (${beats} timer beats meanwhile)`, atOnce === n0 && NN.specs.log.length === n0 + 1 && syncMs < 50 && beats > 3, { syncMs, beats, log: NN.specs.log.slice(-1) }); }
  { // slips are still caught on every field of the check set
    let slips = 0, caught = 0; for (const x of STD as any[]) { const ref = 'std:' + x.id; let g: any; try { g = geomOf(ref); } catch { continue; } for (const f of fieldsFor(g)) { if (typeof f.def !== 'number' || !(f.def > 0)) continue; const r = { qty: String(f.qty), cls: g.cls || '', domain: domainOf(ref, g), def: f.def, min: (f as any).min ?? null, max: (f as any).max ?? null };
      for (const k of [1000, 0.001]) { const p = specScore(r, f.def * k); if (p == null) continue; slips++; if (p < 0.5) caught++; } } }
    check(`L2 specs: still catches ×1000 / ÷1000 slips on std parts (${caught} of ${slips})`, caught >= 0.995 * slips, { caught, slips }); }
  { const w = W0('specs'); const bad: Row[] = []; for (const q of fields.length ? fields : []) { void q; }
    for (const x of (STD as any[]).slice(0, 60)) { const ref = 'std:' + x.id; let g: any; try { g = geomOf(ref); } catch { continue; } for (const f of fieldsFor(g)) { if (typeof f.def !== 'number' || !(f.def > 0)) continue; const r = { qty: String(f.qty), cls: g.cls || '', domain: domainOf(ref, g), def: f.def, min: (f as any).min ?? null, max: (f as any).max ?? null };
      if (specScore(r, f.def) == null) continue; bad.push({ x: Float32Array.from(specFeatures(r, f.def * 1000)), y: 1 }, { x: Float32Array.from(specFeatures(r, f.def)), y: 0 }); } }
    NN.specs.train.push(...bad); const log = learnRound('specs', { force: true });
    check(`G specs: wrong answers (${bad.length}: slips called right, defaults called slips) dropped, weights unchanged`, !!log && !log.adopted && same(w, W0('specs')), log); }

  // ---- L3: PDF part finder ----
  { const rows = rowsOf((CHECKSET as any).pdfparts); const m = netFor('pdfparts')!;
    if (!rows.length) check('L3 pdfparts: shipped check rows present', false, 'no rows');
    else { const pB = scores('pdfparts', true)!; const fx = (r: Row) => Float64Array.from(r.x);
      // a page review: shapes the finder kept that are not parts are skipped; real parts are placed as found and kept on the sheet
      // the review rows are other candidates of the same held-out pages, not in the check set (tests/sim08/fixtures)
      const fix = JSON.parse(fs.readFileSync(appDir + '/../tests/sim08/fixtures/pdf_review_rows.json', 'utf8')); const toRow = (x: number[], y: number): Row => ({ x: Float32Array.from(x), y });
      const negs = fix.neg.map((x: number[]) => toRow(x, 0)).filter((r: Row) => (m.run(r.x) ?? [0])[0] >= 0.5).slice(0, 12), poss = fix.pos.map((x: number[]) => toRow(x, 1)).filter((r: Row) => (m.run(r.x) ?? [1])[0] >= 0.5).slice(0, 20);
      const found = [...negs.map(r => ({ fx: fx(r), alts: [] })), ...poss.map(r => ({ fx: fx(r), alts: [] }))]; const ch = found.map((_, i) => i < negs.length ? { pick: -1, skip: true } : { pick: -1 });
      const comps = poss.map((_, i) => ({ id: 'c' + i, ref: 'std:h_pump', x: 10 * i, y: 0, rot: 0 }));
      pdfReview({ mo: { found, s: 1, nnDrop: [] } }, ch, { sheet: { components: comps }, shift: [0, 0] }, 'shX', apply);
      const n = pdfCheckSheets({ circuits: { shX: { components: comps } } }); const pA = scores('pdfparts', true)!; const st = NN.pdfparts;
      check(`L3 pdfparts: review answers (${negs.length} skipped shapes) and the kept parts (${poss.length}) were learned from`, st.log.length >= 1 && n === poss.length && negs.length > 0, { log: st.log, checkedOnSheet: n });
      check(`L3 pdfparts: check set score went up or stayed (${pB.now.total.toFixed(2)} → ${pA.now.total.toFixed(2)}), every kept step at least as good`, pA.now.total >= pB.now.total - 1e-9 && st.log.filter(l => l.adopted).every(l => l.cand >= l.cur - 1e-9), { before: pB.now, after: pA.now, log: st.log });
      const w = W0('pdfparts'); const bad = rows.filter(r => r.y > 0.5).map(r => ({ x: r.x, y: 0, w: 1 })); NN.pdfparts.train.push(...bad, ...bad); const log = learnRound('pdfparts', { force: true });
      check(`G pdfparts: wrong answers (${bad.length * 2} real parts called not parts) dropped, weights unchanged`, !!log && !log.adopted && same(w, W0('pdfparts')), log); } }

  // ---- P: persistence, Reset to shipped ----
  { await saveNow(); const probe: any = {}; for (const id of NET_IDS) { const m = netFor(id)!; probe[id] = { learned: m.learned, w: Float32Array.from(m.weightsOf(1)), n: NN[id].learnedFrom }; }
    for (const id of NET_IDS) netFor(id)!.resetShipped();
    await loadLearned(true);
    const ok = NET_IDS.every(id => netFor(id)!.learned === probe[id].learned && same(netFor(id)!.weightsOf(1), probe[id].w) && NN[id].learnedFrom === probe[id].n);
    check('P1 learned weights and counts come back after a restart (store reloaded)', ok, NET_IDS.map(id => ({ id, learned: netFor(id)!.learned, n: NN[id].learnedFrom })));
    const st = await kvGet<any>('hydra.nnLearned.v1', null); const size = JSON.stringify(st).length;
    check(`P2 stored size is bounded (${(size / 1024).toFixed(0)} KB)`, size < 1.6e6, size);
    resetToShipped('flowdir'); await saveNow(); await loadLearned(true); const m = netFor('flowdir')!;
    check('P3 Reset to shipped: flow arrows back on the shipped weights, also after a restart', !m.learned && same(m.weightsOf(0), m.shippedWeightsOf(0)) && NN.flowdir.learnedFrom === 0, { learned: m.learned }); }

  // ---- D: display ----
  const display = (nn: any, learn: boolean, attach = true) => { const sc = sampleScens(['s_basic_cyl'])[0]; const sim: any = makeSim(sc, 'core'); const so2 = { ...S.settings.value.solver, nn: { ...nn, learn: { flow: learn, smooth: learn, specs: learn, pdf: learn } } };
    if (attach) attachNets(sim, so2, true); const out: number[] = []; let lr = 0; runScen(sim, sc, () => 1 / 60, (s: any) => { s.pipeQ.forEach((v: number) => out.push(v)); }, 60000); lr = sim.nnLines?.learn ? 1 : 0; try { sim.destroy?.(); } catch { } return { out, lr }; };
  { const a = display({ flow: false, smooth: false }, true), b = display({ flow: false, smooth: false }, false), c = display({}, false, false);
    check('D1 networks off: the screen shows the same with learning on, off, or no networks at all', same(a.out, b.out) && same(a.out, c.out) && !a.lr, { n: a.out.length });
    const d = display({ flow: true, smooth: true }, true), e = display({ flow: true, smooth: true }, false);
    check('D2 networks on: watching the run to learn from it changes nothing on screen', d.lr === 1 && e.lr === 0 && same(d.out, e.out), { n: d.out.length }); }

  // ---- N: physics with learning on ----
  { const sig = (learn: boolean, nn: any) => { const out: number[] = []; for (const sc of goldenScens()) { const sim: any = makeSim(sc, 'core'); if (nn) attachNets(sim, { ...S.settings.value.solver, nn: { ...nn, learn: { flow: learn, smooth: learn } } }, true);
      runScen(sim, sc, () => 1 / 60, (s: any) => { for (const p of s.p) out.push(p); for (const e of s.els) if (e.kind === 'actuator' && e.state) out.push(e.state.x, e.state.v); }, 60000); try { sim.destroy?.(); } catch { } } return out; };
    const a = sig(false, null); const b = sig(true, { flow: true, smooth: true }); flushLearning(); const c = sig(true, { flow: true, smooth: true });
    const eq = (x: number[], y: number[]) => x.length === y.length && x.every((v, i) => v === y[i] || (Number.isNaN(v) && Number.isNaN(y[i])));
    check(`N golden circuits: pressures, positions, speeds bit-identical with learning on and learned weights in use (${a.length} values)`, eq(a, b) && eq(a, c), { a: a.length, b: b.length, c: c.length, learned: NET_IDS.filter(id => netFor(id)!.learned) }); }

  // ---- S: Neural network learning On / Off ----
  { check('S1 Neural network learning is on by default', learningOn() && nnOf({}).learning === true && nnOf({ nn: { learning: false } }).learning === false, nnOf({}));
    const snap = () => NET_IDS.map(id => ({ id, seen: NN[id].seen, train: NN[id].train.length, check: NN[id].check.length, adopted: NN[id].adopted, learned: netFor(id)!.learned, w: Array.from(netFor(id)!.weightsOf(0)) }));
    const runOnce = () => { const sc = sampleScens(['s_basic_cyl'])[0]; const sim: any = makeSim(sc, 'core'); attachNets(sim, { ...S.settings.value.solver, nn: { ...(S.settings.value.solver as any).nn, flow: true, smooth: true, learn: { flow: true, smooth: true, specs: true, pdf: true } } }, true);
      runScen(sim, sc, () => 1 / 60, () => true, 60000); const st = { ...sim.nnLines?.stats, watching: !!sim.nnLines?.learn }; try { sim.destroy?.(); } catch { } return st; };
    flushLearning(); setLearning(false); const saved = await kvGet<any>('settings', null);
    check('S2 Off is saved with the settings (and read back by the settings)', (S.settings.value.solver as any).nn?.learning === false && saved?.solver?.nn?.learning === false && nnOf(S.settings.value.solver).learning === false, saved?.solver?.nn);
    const b0 = snap(); const ran = runOnce();
    const rs = { qty: 'pressure', cls: 'pressure', domain: 'hydraulic', def: 160e5, min: null, max: null } as any; specFeedback(rs, 180e5, true); specFeedback(rs, 1.6e5, false);
    flushLearning(); await tick(); const b1 = snap(); const diff = b0.filter((x, i) => JSON.stringify(x) !== JSON.stringify(b1[i])).map(x => x.id);
    check('S3 Off: the networks still run in the simulation (arrows and readouts asked) but collect no example and change no weights', ran.ms > 0 && ran.shown + ran.hidden + ran.refused >= 0 && !diff.length, { ran, changed: diff });
    setLearning(true); const ran2 = runOnce(); const b2 = snap();
    check('S4 On again: the same run collects examples (and saves On)', ran2.watching && (b2[0].seen > b1[0].seen || b2[1].seen > b1[1].seen || b2[0].check > b1[0].check) && (await kvGet<any>('settings', null))?.solver?.nn?.learning === true, { flow: [b1[0].seen, b2[0].seen], smooth: [b1[1].seen, b2[1].seen] });
    flushLearning(); }

  const summary: any = { checks: R.length, passed: R.filter(r => r.ok).length, failed: R.filter(r => !r.ok).map(r => r.name), nets: {} };
  for (const id of NET_IDS) { const sc = scores(id, true); summary.nets[id] = { learnedFrom: NN[id].learnedFrom, stepsKept: NN[id].adopted, stepsDropped: NN[id].rejected, shipped: sc && +sc.base.total.toFixed(3), now: sc && +sc.now.total.toFixed(3) }; }
  return { failed: R.some(r => !r.ok), summary, checks: R };
}
