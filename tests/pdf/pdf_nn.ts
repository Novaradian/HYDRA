// PDF import with and without the part network (app/src/pdfimport/partnet.ts), on clean drawings and on drawings that
// carry a title block, tables, notes, dimensions, balloons, a sketch, a stamp and a logo (tests/pdf/clutter.ts).
// Counts per page: parts right (or a twin with the same drawing), wrong part, missed, extra (found where the drawing
// has no part), and pose (every connection where the original has it).
//   PNN_SET   = held | train | all      held: HYDRA's sample circuits, the m01 press and the odd catalogue pages
//                                         train: random circuits and the even catalogue pages (what the network learns from)
//   PNN_VAR   = clean,c1,c2              which drawings (c1, c2: clutter with two seeds; t1: the training clutter seed)
//   PNN_STY   = A_hydra,B_small_thick_bezier_re
//   PNN_OFF=1   network off (the plain matcher)      PNN_DUMP=<file>  write every candidate's inputs and label (training)
//   PNN_PART=i/n  only every n-th case from i (to run in parallel)
import '@app/pdfimport/pdfentry';
import { SAMPLES, STD, STD_VALVES } from '@app/symbols';
import { sampleProject } from '@app/project';
import { buildMachine } from '@app/machines';
import { initPacks, packItems } from '@app/library/packs';
import { geomOf, portWorld } from '@app/designer/geom';
import { sheetSvg } from '@app/designer/render';
import { needsNormalise, normalise, type Sheet } from '@app/designer/model';
import { svgToVec } from '@app/pdfimport/svgvec';
import { openPdf, pageVec } from '@app/pdfimport/pdfread';
import { analyse } from '@app/pdfimport/build';
import { wanted } from '@app/pdfimport/templates';
import { apply, tableBlock } from '@app/pdfimport/match';
import { templates } from '@app/pdfimport/templates';
import { partRefs } from '@app/pdfimport/build';
import { pdfNet, pdfNetOf } from '@app/pdfimport/partnet';
import type { Vec } from '@app/pdfimport/vec';
import { primeValves } from '../node/compare';
import { writePdf, type Style } from './pdfwrite';
import { STYLES, catalogue } from './pdf_import';
import { addClutter, rng } from './clutter';

const fmt = (_q: string, v: number) => String(v);
const env = ((globalThis as any).process?.env || {}) as any;

/** a random circuit: parts on a loose grid, turned and flipped, with lines joining neighbours' connections and stubs */
export function randomCircuit(refs: string[], seed: number): Sheet {
  const r = rng(seed); const n = 6 + Math.floor(r() * 9); const cols = 3 + Math.floor(r() * 3);
  const sh: any = { id: 'rnd' + seed, type: refs[0].includes(':p_') ? 'pneumatic' : 'hydraulic', name: 'Random ' + seed, size: 'A1', scale: 1, circuitNo: 1 + Math.floor(r() * 3), components: [], pipes: [], junctions: [], texts: [], enclosures: [], designerVersion: 1 };
  const comps: any[] = [];
  for (let j = 0; j < n; j++) { const ref = refs[Math.floor(r() * refs.length)]; const rot = [0, 90, 180, 270][Math.floor(r() * 4)], mirror = r() < 0.25;
    const c: any = { id: 'c' + j, ref, tag: sh.circuitNo + 'V' + (j + 1), x: 90 + (j % cols) * (95 + r() * 40), y: 80 + Math.floor(j / cols) * (105 + r() * 40), rot, ...(mirror ? { mirror } : {}), values: {} };
    comps.push(c); sh.components.push(c); }
  let pid = 0; const used = new Set<string>();
  comps.forEach((c, j) => { const g = geomOf(c.ref);
    g.ports.forEach(p => { const key = c.id + '.' + p.key; if (used.has(key)) return; const w = portWorld(c, p);
      // join to a free connection of the next part when there is one, else a short stub
      const d = comps[j + 1]; const gd = d && geomOf(d.ref); const q = gd && gd.ports.find(x => !used.has(d.id + '.' + x.key));
      if (q && r() < 0.6) { const u = portWorld(d, q); used.add(key); used.add(d.id + '.' + q.key);
        const rad = w.dir * Math.PI / 180, ex = w.x + 8 * Math.cos(rad), ey = w.y + 8 * Math.sin(rad); const rq = u.dir * Math.PI / 180, fx = u.x + 8 * Math.cos(rq), fy = u.y + 8 * Math.sin(rq);
        sh.pipes.push({ id: 'p' + pid++, kind: 'work', a: { c: c.id, p: p.key }, b: { c: d.id, p: q.key }, pts: [[w.x, w.y], [ex, ey], [ex, fy], [fx, fy], [u.x, u.y]] }); }
      else { const rad = w.dir * Math.PI / 180; used.add(key); sh.pipes.push({ id: 'p' + pid++, kind: 'work', a: { c: c.id, p: p.key }, b: null, pts: [[w.x, w.y], [w.x + 10 * Math.cos(rad), w.y + 10 * Math.sin(rad)]] }); } }); });
  return sh;
}

type Case = { src: string; sh: Sheet; group: string };

async function one(cs: Case, styleName: string, variant: string, dump: string[] | null) {
  const st0 = STYLES[styleName]; const orig = cs.sh;
  const svg = sheetSvg(orig, { sheetNo: 1, sheets: 1, fmt, pdf: true });
  let v0: Vec = svgToVec(svg, { texts: true }); let dx = 0, dy = 0;
  if (variant !== 'clean') { const seed = variant === 'c1' ? 101 : variant === 'c2' ? 202 : 303 + cs.src.length; v0 = addClutter(v0, rng(seed + orig.components.length * 7), 2);
    dx = Math.max(0, 10 - v0.bb[0]); dy = Math.max(0, 10 - v0.bb[1]);
    if (dx || dy) { v0 = { ...v0, paths: v0.paths.map(p => ({ ...p, pts: p.pts.map(q => [q[0] + dx, q[1] + dy]) })), texts: v0.texts.map(t => ({ ...t, x: t.x + dx, y: t.y + dy })), bb: [v0.bb[0] + dx, v0.bb[1] + dy, v0.bb[2] + dx, v0.bb[3] + dy] }; } }
  const K = st0.k ?? 1; const st: Style = { ...st0, page: undefined };
  const OX = (st0.ox ?? 0) + dx * K, OY = (st0.oy ?? 0) + dy * K;
  const bytes = writePdf(v0, st); const doc = await openPdf(bytes); const v = await pageVec(doc, 1);
  // the original parts in page mm: origin and connections
  const want = orig.components.filter(c => wanted(geomOf(c.ref))).map(c => { const g = geomOf(c.ref);
    return { c, g, o: [c.x * K + OX, c.y * K + OY], ports: g.ports.map(p => { const w = portWorld(c, p); return [w.x * K + OX, w.y * K + OY]; }) }; });
  const truth = (t: any, m: number[]) => { const o = apply(m, 0, 0); let best: any = null, bd = 3 * K;
    for (const w of want) { const d = Math.hypot(w.o[0] - o[0], w.o[1] - o[1]); if (d < bd) { bd = d; best = w; } }
    if (!best) return { w: null, kind: 'extra', pose: false };
    const same = best.c.ref === t.ref, twin = !same && best.g.inner === t.geom.inner;
    const ps = t.geom.ports.map((p: any) => apply(m, p.x, p.y));
    const pose = best.ports.length === ps.length && best.ports.every((q: number[]) => ps.some((u: number[]) => Math.hypot(u[0] - q[0], u[1] - q[1]) < 1.5 * K)) && (ps.length > 0 || bd < 1.5 * K);
    return { w: best, kind: same ? 'right' : twin ? 'twin' : 'wrong', pose }; };
  if (dump) (globalThis as any).__pdfPool = (pool: any[]) => { for (const c of pool) { if (!c.fx) continue; const tr = truth(c.t, c.m); const y = (tr.kind === 'right' || tr.kind === 'twin') && tr.pose ? 1 : 0;
    dump.push(cs.group + '|' + cs.src + '\t' + y + '\t' + tr.kind + '\t' + Array.from(c.fx as Float64Array, (x: number) => +x.toFixed(4)).join(',')); } };
  const t0 = Date.now(); const an = analyse(v, cs.refs as any, orig.type as any); const ms = Date.now() - t0;
  (globalThis as any).__pdfPool = undefined;
  const found = an.mo.found; const taken = new Set<any>(); let right = 0, twin = 0, wrong = 0, extra = 0, pose = 0; const extraList: string[] = [], wrongList: string[] = [];
  for (const f of found) { const tr = truth(f.t, f.m); if (!tr.w || taken.has(tr.w)) { extra++; extraList.push(f.t.ref + ' F' + f.F.toFixed(2)); continue; } taken.add(tr.w);
    if (tr.kind === 'right') right++; else if (tr.kind === 'twin') twin++; else { wrong++; wrongList.push(tr.w.c.ref + ' → ' + f.t.ref); }
    if (tr.kind !== 'wrong' && tr.pose) pose++; }
  return { src: cs.src, style: styleName, variant, s: +an.mo.s.toFixed(3), K, anchors: an.mo.anchors.reduce((o: any, a: any) => (o[a.type] = (o[a.type] || 0) + 1, o), {}), timing: (globalThis as any).__pdfTiming, parts: want.length, right, twin, wrong, missed: want.length - taken.size, extra, pose, ms, nnDropped: (globalThis as any).__pdfTiming?.nnDropped || 0,
    extraList: extraList.slice(0, 10), wrongList: wrongList.slice(0, 10) };
}

export async function run(api: any) {
  primeValves(api); await initPacks();
  if (env.PNN_OFF === '1') pdfNet.on = false;
  if (env.PNN_CUT || env.PNN_W) { pdfNetOf(); if (env.PNN_CUT) pdfNet.cut = +env.PNN_CUT; if (env.PNN_W) pdfNet.weight = +env.PNN_W; }   // sweeps
  if (env.PNN_OLD === '1') { pdfNet.on = false; pdfNet.tables = false; }   // exactly the sim-0.8 matcher
  const refs = [...STD.map((x: any) => 'std:' + x.id), ...STD_VALVES.map((x: any) => 'std:' + x.id), ...packItems.value.map((x: any) => 'std:' + x.id)];
  // no part's own main box may look like a block of table cells (those boxes are skipped on the page)
  const tableLike = templates(partRefs(refs)).filter(t => t.primary && t.primary.type === 'rect' && tableBlock(t.primary, t.grid, 0.25)).map(t => t.ref);
  if (env.PNN_TPLONLY) return { tableLike };
  const set = env.PNN_SET || 'held';
  const cases: (Case & { refs?: string[] })[] = [];
  const fluid = refs.filter(r => wanted(geomOf(r))); const hyd = fluid.filter(r => geomOf(r).domain === 'hydraulic'), pn = fluid.filter(r => geomOf(r).domain === 'pneumatic');
  const cats = [...catalogue(hyd).map((s, i) => ({ s, i })), ...catalogue(pn).map((s, i) => ({ s: { ...s, type: 'pneumatic' } as Sheet, i: i + 100 }))];
  if (set === 'held' || set === 'all') {
    for (const s of SAMPLES) { const p: any = sampleProject(s.id); Object.values(p.circuits).forEach((sh: any) => { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') return; if (needsNormalise(sh)) normalise(sh); cases.push({ src: s.id + ' / ' + sh.name, sh, group: 'held' }); }); }
    { const p: any = buildMachine('m01_press'); Object.values(p.circuits).forEach((sh: any) => { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') return; if (!sh.components.length) return; if (needsNormalise(sh)) normalise(sh); cases.push({ src: 'm01 / ' + sh.name, sh, group: 'held' }); }); }
    cats.filter(c => c.i % 2 === 1).forEach(c => cases.push({ src: c.s.name + ' (' + c.s.type + ')', sh: c.s, group: 'held' })); }
  if (set === 'train' || set === 'all') {
    const nR = +(env.PNN_RANDOM || 40);
    for (let k = 0; k < nR; k++) { const pool = k % 4 === 3 ? pn : hyd; cases.push({ src: 'random ' + k, sh: randomCircuit(pool, 1000 + k), group: 'train' }); }
    cats.filter(c => c.i % 2 === 0).forEach(c => cases.push({ src: c.s.name + ' (' + c.s.type + ')', sh: c.s, group: 'train' })); }
  cases.forEach(c => c.refs = refs);
  const vars = (env.PNN_VAR || 'clean,c1,c2').split(','), stys = (env.PNN_STY || 'A_hydra,B_small_thick_bezier_re').split(',');
  const [pi, pn_] = (env.PNN_PART || '0/1').split('/').map(Number);
  const dump: string[] | null = env.PNN_DUMP ? [] : null; const rows: any[] = []; let k = 0;
  for (const cs of cases) for (const sname of stys) for (const vr of vars) { if (k++ % pn_ !== pi) continue;
    try { rows.push(await one(cs as any, sname, vr, dump)); } catch (e: any) { rows.push({ src: cs.src, style: sname, variant: vr, error: String(e?.stack || e).slice(0, 500) }); } }
  if (dump) { const fs = (globalThis as any).process.getBuiltinModule('node:fs'); fs.writeFileSync(env.PNN_DUMP, dump.join('\n') + '\n'); }
  const sum = (rs: any[]) => { const s: any = { cases: rs.length, errors: rs.filter(r => r.error).length }; for (const key of ['parts', 'right', 'twin', 'wrong', 'missed', 'extra', 'pose', 'nnDropped', 'ms']) s[key] = rs.reduce((a, r) => a + (r[key] || 0), 0);
    const ok = s.right + s.twin; s.recall = s.parts ? +(ok / s.parts).toFixed(4) : 0; s.precision = ok + s.wrong + s.extra ? +(ok / (ok + s.wrong + s.extra)).toFixed(4) : 0; return s; };
  const byVar: any = {}; for (const vr of vars) byVar[vr] = sum(rows.filter(r => r.variant === vr));
  return { network: pdfNet.on && !!pdfNet.net, tables: pdfNet.tables, set, tableLike, summary: sum(rows), byVariant: byVar, rows };
}
