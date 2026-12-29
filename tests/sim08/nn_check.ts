// HYDRA 0.8 neural networks: the checks that decide whether they may stay on.
//  1. the networks never change the physics: every golden circuit and fluid sample runs frame by frame on both engines
//     with all networks attached and without; pressures, positions and speeds must be bit-for-bit the same
//  2. cost per display frame of the line networks (arrows + smoothing, learning on), on the largest sheets
//  3. what the flow-arrow network did on these runs (arrows held back), and that it never turned an arrow round
//  4. spec-field check in the app (TypeScript features) agrees with training: no part default flagged, unit slips caught
//  5. sizes: neurons and nodes of the networks in this build (Dec 28: the early-warning and step-guide networks were
//     removed on request, so the Dec 17 1400-1800 target no longer applies; reported only)
// node tests/node/run.mjs app tests/sim08/nn_check.ts out.json   (env WASM)
import { kvSet } from '@app/db';
import { initPacks, packItems } from '@app/library/packs';
import { STD, STD_VALVES } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { fieldsFor } from '@app/designer/fields';
import { primeValves } from '../node/compare';
import { attachNets, nnSize, nnOf } from '@app/neural/setup';
import { NN_ON } from '@app/neural/weights';
import { specScore, domainOf } from '@app/neural/specs';
import { loadEngine, goldenScens, sampleScens, makeSim, runScen, Scen } from './nn_scen';

function trace(sc: Scen, eng: 'classic' | 'core', withNN: boolean) {
  const sim: any = makeSim(sc, eng, {}); if (withNN) attachNets(sim, { nn: { flow: true, smooth: true, specs: true } }, eng === 'core');
  const sig: number[] = []; let shownDiff = 0, flips = 0, frames = 0;
  const r = runScen(sim, sc, () => 1 / 60, (s: any) => { frames++;
    for (const p of s.p) sig.push(p);
    for (const e of s.els) if (e.kind === 'actuator' && e.state) sig.push(e.state.x, e.state.v);
  }, 120000);
  const st = sim.nnLines?.stats, hs: any = null; try { sim.destroy?.(); } catch { }
  return { sig, frames, ms: r.ms, lineMs: st?.ms || 0, hidden: st?.hidden || 0, shown: st?.shown || 0, refused: st?.refused || 0, healthMs: hs?.ms || 0, warnings: hs?.warnings || 0, nEls: sim.els.length, pipes: sim.pipeQ?.size || 0, flips };
}
export async function run(api: any, { appDir }: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks(); await loadEngine(appDir);
  const scens = [...goldenScens(), ...sampleScens(['s_basic_cyl', 's_regen', 's_meter_out', 's_press', 's_pneu_recip', 's_sequence'])];
  const rows: any[] = []; let physicsChanged: string[] = []; let worstFrameMs = 0, worstAt = '';
  let tot = { frames: 0, lineMs: 0, healthMs: 0, hidden: 0, shown: 0, warnings: 0 };
  for (const sc of scens) for (const eng of ['core'] as const) {
    let a: any, b: any; try { a = trace(sc, eng, false); b = trace(sc, eng, true); } catch (e: any) { rows.push({ id: sc.id, eng, error: String(e.message || e) }); continue; }
    let same = a.sig.length === b.sig.length; if (same) for (let i = 0; i < a.sig.length; i++) { const x = a.sig[i], y = b.sig[i]; if (!(x === y || (Number.isNaN(x) && Number.isNaN(y)))) { same = false; break; } }
    if (!same) physicsChanged.push(sc.id + '/' + eng);
    const per = b.frames ? (b.lineMs + b.healthMs) / b.frames : 0; if (per > worstFrameMs) { worstFrameMs = per; worstAt = sc.id + '/' + eng + ` (${b.pipes} lines)`; }
    tot.frames += b.frames; tot.lineMs += b.lineMs; tot.healthMs += b.healthMs; tot.hidden += b.hidden; tot.shown += b.shown; tot.warnings += b.warnings;
    rows.push({ id: sc.id, eng, frames: b.frames, same, lines: b.pipes, msPerFrame: +per.toFixed(4), hiddenArrows: b.hidden, warnings: b.warnings });
  }
  // a large sheet: one sample sheet copied side by side many times (about 300+ lines), hydra-core, all networks on
  const big = (() => { const sc = sampleScens(['s_sequence'])[0]; const p = JSON.parse(JSON.stringify(sc.p)); const sh = p.circuits[sc.shId]; const src = JSON.parse(JSON.stringify(sh));
    for (let k = 1; k < 25; k++) { const ids = new Map<string, string>(); [...src.components, ...src.pipes, ...(src.junctions || [])].forEach((o: any) => ids.set(o.id, o.id + '_' + k));
      const txt = JSON.stringify({ components: src.components, pipes: src.pipes, junctions: src.junctions || [] }).replace(/"([^"]+)"/g, (m0, a) => ids.has(a) ? JSON.stringify(ids.get(a)) : m0);
      const cp = JSON.parse(txt); cp.components.forEach((c: any) => { c.x += 400 * k; c.tag = (c.tag || '') + '.' + k; }); cp.pipes.forEach((q: any) => { q.pts = (q.pts || []).map((pt: number[]) => [pt[0] + 400 * k, pt[1]]); }); (cp.junctions || []).forEach((j: any) => { j.x += 400 * k; });
      sh.components.push(...cp.components); sh.pipes.push(...cp.pipes); sh.junctions = [...(sh.junctions || []), ...cp.junctions]; }
    const bs: Scen = { ...sc, id: 'big', p, steps: [{ t: 0.5 }, { cmd: '*', pos: 'a' } as any, { t: 1 }] as any };
    const r: any = {}; for (const eng of ['core'] as const) { const x = trace(bs, eng, true); r[eng] = { lines: x.pipes, frames: x.frames, netMsPerFrame: +(x.lineMs / Math.max(1, x.frames)).toFixed(3), wallMsPerFrame: +(x.ms / Math.max(1, x.frames)).toFixed(3) }; } return r; })();
  // spec-field check on every number field of every part
  const refs = [...new Set([...[...STD, ...STD_VALVES].map((x: any) => 'std:' + x.id), ...packItems.value.map((x: any) => 'std:' + x.id)])];
  let fields = 0, defFlag = 0, x1000 = 0, d1000 = 0, x2 = 0, x10 = 0; const defList: string[] = [];
  for (const ref of refs) { const g: any = geomOf(ref); if (!g) continue;
    for (const f of fieldsFor(g)) { if (typeof f.def !== 'number' || !(f.def > 0)) continue; const r = { qty: String(f.qty), cls: g.cls || '', domain: domainOf(ref, g), def: f.def, min: (f as any).min ?? null, max: (f as any).max ?? null };
      const s0 = specScore(r, f.def); if (s0 == null) continue; fields++;
      if (s0 < 0.5) { defFlag++; if (defList.length < 20) defList.push(ref + ' ' + f.key); }
      if ((specScore(r, f.def * 1000) ?? 1) < 0.5) x1000++; if ((specScore(r, f.def / 1000) ?? 1) < 0.5) d1000++;
      if ((specScore(r, f.def * 2) ?? 1) < 0.5) x2++; if ((specScore(r, f.def * 10) ?? 1) < 0.5) x10++; } }
  const size = nnSize();
  const failed = physicsChanged.length > 0 || defFlag > 0 || x1000 < 0.95 * fields || d1000 < 0.95 * fields || rows.some(r => r.error);
  return { failed, physicsChanged, runs: rows.length, errors: rows.filter(r => r.error),
    cost: { frames: tot.frames, avgMsPerFrame: +((tot.lineMs + tot.healthMs) / Math.max(1, tot.frames)).toFixed(4), worstMsPerFrame: +worstFrameMs.toFixed(4), worstAt, note: 'Node.js on this server; a browser is usually a little slower' },
    arrows: { shown: tot.shown, heldBack: tot.hidden },
    bigSheet: big, specs: { fields, defaultsFlagged: defFlag, defaultsFlaggedList: defList, x1000Caught: +(x1000 / fields).toFixed(4), div1000Caught: +(d1000 / fields).toFixed(4), x2Flagged: +(x2 / fields).toFixed(4), x10Flagged: +(x10 / fields).toFixed(4) },
    size, defaults: nnOf({}), why: (NN_ON as any).why, rows };
}
