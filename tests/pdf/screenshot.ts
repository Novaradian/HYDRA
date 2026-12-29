// Screenshot to circuit: draws HYDRA's sample circuits, the m01 press and catalogue pages as pictures (light and dark
// screens, a grid, noise, softening, with and without title blocks and tables), reads them back with the picture reader
// (app/src/pdfimport/raster.ts) and the same matcher as PDF import, and counts parts right, wrong, missed and extra.
// The clipboard itself (Ctrl+V in a browser) is not part of this test: it hands the same picture to the same reader.
//   SHOT_LOOK = light4,dark3,soft25   SHOT_VAR = clean,c1   SHOT_SET = held|all   SHOT_PNG=<dir> writes the pictures
//   PNN_OFF=1 network off   SHOT_PART=i/n
import '@app/pdfimport/pdfentry';
import { SAMPLES, STD, STD_VALVES } from '@app/symbols';
import { sampleProject } from '@app/project';
import { buildMachine } from '@app/machines';
import { initPacks, packItems } from '@app/library/packs';
import { geomOf, portWorld } from '@app/designer/geom';
import { sheetSvg } from '@app/designer/render';
import { needsNormalise, normalise, type Sheet } from '@app/designer/model';
import { svgToVec } from '@app/pdfimport/svgvec';
import { analyse, buildSheet } from '@app/pdfimport/build';
import { wanted } from '@app/pdfimport/templates';
import { apply } from '@app/pdfimport/match';
import { pdfNet, pdfNetOf } from '@app/pdfimport/partnet';
import { rasterToVec, type Img } from '@app/pdfimport/raster';
import type { Vec } from '@app/pdfimport/vec';
import { primeValves } from '../node/compare';
import { catalogue } from './pdf_import';
import { addClutter, rng } from './clutter';
import { drawVec, type Look } from './rasterdraw';
import { randomCircuit } from './pdf_nn';

const fmt = (_q: string, v: number) => String(v);
const env = ((globalThis as any).process?.env || {}) as any;
const LOOKS: Record<string, Look> = {
  light4: { ppm: 4 },
  dark3: { ppm: 3, dark: true, grid: true, noise: 6 },
  soft25: { ppm: 2.5, blur: true, noise: 4, grid: true },
};

export function savePng(img: Img, path: string) {
  const zlib = (globalThis as any).process.getBuiltinModule('node:zlib'), fs = (globalThis as any).process.getBuiltinModule('node:fs');
  const { width: W, height: H, data } = img; const raw = new Uint8Array((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W * 3 + 1)] = 0; for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) raw[y * (W * 3 + 1) + 1 + x * 3 + c] = data[(y * W + x) * 4 + c]; }
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b: Uint8Array) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t: string, d: Uint8Array) => { const o = new Uint8Array(12 + d.length); const dv = new DataView(o.buffer); dv.setUint32(0, d.length); for (let i = 0; i < 4; i++) o[4 + i] = t.charCodeAt(i); o.set(d, 8); dv.setUint32(8 + d.length, crc(o.subarray(4, 8 + d.length))); return o; };
  const ihdr = new Uint8Array(13); const dv = new DataView(ihdr.buffer); dv.setUint32(0, W); dv.setUint32(4, H); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(zlib.deflateSync(raw))), chunk('IEND', new Uint8Array(0))];
  fs.writeFileSync(path, Buffer.concat(parts.map(p => Buffer.from(p))));
}

async function one(src: string, orig: Sheet, refs: string[], lookName: string, variant: string, dump: string[] | null) {
  const look = LOOKS[lookName]; const svg = sheetSvg(orig, { sheetNo: 1, sheets: 1, fmt, pdf: true });
  let v0: Vec = svgToVec(svg, { texts: true }); let dx = 0, dy = 0;
  if (variant !== 'clean') { v0 = addClutter(v0, rng((variant === 't1' ? 303 + src.length : 101) + orig.components.length * 7), 2); dx = Math.max(0, 10 - v0.bb[0]); dy = Math.max(0, 10 - v0.bb[1]);
    v0 = { ...v0, paths: v0.paths.map(p => ({ ...p, pts: p.pts.map(q => [q[0] + dx, q[1] + dy]) })), texts: v0.texts.map(t => ({ ...t, x: t.x + dx, y: t.y + dy })), bb: [v0.bb[0] + dx, v0.bb[1] + dy, v0.bb[2] + dx, v0.bb[3] + dy] }; }
  const ppm = variant === 'clean' ? look.ppm : Math.min(look.ppm, 2.6);
  const img = drawVec(v0, { ...look, ppm });
  if (env.SHOT_PNG) savePng(img, `${env.SHOT_PNG}/${src.replace(/[^a-z0-9]+/gi, '_')}_${lookName}_${variant}.png`);
  const t0 = Date.now(); const { v, info } = rasterToVec(img); const tr0 = Date.now() - t0;
  if (env.SHOT_PNG && env.SHOT_BACK) savePng(drawVec(v, { ppm: 1 / info.scale, lw: 0.15 }), `${env.SHOT_PNG}/${src.replace(/[^a-z0-9]+/gi, '_')}_${lookName}_${variant}_back.png`);
  const Kx = ppm * 0.25;   // picture mm per sheet mm: ppm pixels per sheet mm, the reader takes 0.25 mm per pixel
  const want = orig.components.filter(c => wanted(geomOf(c.ref))).map(c => { const g = geomOf(c.ref); return { c, g, o: [(c.x + dx) * Kx, (c.y + dy) * Kx], ports: g.ports.map(p => { const w = portWorld(c, p); return [(w.x + dx) * Kx, (w.y + dy) * Kx]; }) }; });
  let why: any[] = []; if (env.SHOT_WHY) (globalThis as any).__pdfPool = (cands: any[]) => { why = why.concat(cands); };
  // training rows for the part network: the same inputs and label as tests/pdf/pdf_nn.ts (right part, or its twin, in the right pose)
  if (dump) (globalThis as any).__pdfPool = (cands: any[]) => { for (const c of cands) { if (!c.fx) continue; const o = apply(c.m, 0, 0); let best: any = null, bd = 3 * Kx;
    for (const w of want) { const d = Math.hypot(w.o[0] - o[0], w.o[1] - o[1]); if (d < bd) { bd = d; best = w; } }
    let kind = 'extra', y = 0; if (best) { const same = best.c.ref === c.t.ref, tw = !same && best.g.inner === c.t.geom.inner; kind = same ? 'right' : tw ? 'twin' : 'wrong';
      const ps = c.t.geom.ports.map((p: any) => apply(c.m, p.x, p.y)); const pose = best.ports.length === ps.length && best.ports.every((q: number[]) => ps.some((u: number[]) => Math.hypot(u[0] - q[0], u[1] - q[1]) < 2 * Kx)) && (ps.length > 0 || bd < 2 * Kx);
      y = kind !== 'wrong' && pose ? 1 : 0; }
    dump.push('shot-' + lookName + '|' + src + '\t' + y + '\t' + kind + '\t' + Array.from(c.fx as Float64Array, (x: number) => +x.toFixed(4)).join(',')); } };
  const t1 = Date.now(); const an = analyse(v, refs, orig.type as any); const ms = Date.now() - t1; (globalThis as any).__pdfPool = undefined;
  const taken = new Set<any>(); let right = 0, twin = 0, wrong = 0, extra = 0, pose = 0; const extraList: string[] = [], wrongList: string[] = [];
  for (const f of an.mo.found) { const o = apply(f.m, 0, 0); let best: any = null, bd = 3 * Kx; for (const w of want) { if (taken.has(w)) continue; const d = Math.hypot(w.o[0] - o[0], w.o[1] - o[1]); if (d < bd) { bd = d; best = w; } }
    if (!best) { extra++; extraList.push(f.t.ref + ' F' + f.F.toFixed(2) + ' @' + o.map((x: number) => x.toFixed(0)).join(',')); continue; } taken.add(best);
    const same = best.c.ref === f.t.ref, tw = !same && best.g.inner === f.t.geom.inner; if (same) right++; else if (tw) twin++; else { wrong++; wrongList.push(best.c.ref + ' → ' + f.t.ref + ' F' + f.F.toFixed(2) + ' @' + o.map((x: number) => x.toFixed(0)).join(',') + ' want ' + best.o.map((x: number) => x.toFixed(0)).join(',')); continue; }
    const ps = f.t.geom.ports.map((p: any) => apply(f.m, p.x, p.y)); if (best.ports.every((q: number[]) => ps.some((u: number[]) => Math.hypot(u[0] - q[0], u[1] - q[1]) < 2 * Kx))) pose++; }
  const whyOut = env.SHOT_WHY ? want.filter(w => !taken.has(w) || true).map(w => { const near = why.filter((c: any) => c.t.ref === w.c.ref).map((c: any) => ({ c, d: Math.hypot(apply(c.m, 0, 0)[0] - w.o[0], apply(c.m, 0, 0)[1] - w.o[1]) })).sort((a: any, b: any) => a.d - b.d)[0];
    return w.c.ref + ': ' + (near ? `d${near.d.toFixed(1)} F${near.c.F.toFixed(2)} cov${(near.c.cov ?? 0).toFixed(2)} prec${(near.c.prec ?? 0).toFixed(2)} s${(near.c.s ?? 0).toFixed(2)} pn${near.c.pn?.toFixed(2)}` : 'no candidate'); }) : undefined;
  let pipes = 0; try { pipes = buildSheet(an, [], { name: 'shot', keepTexts: false }).pipes; } catch { pipes = -1; }
  return { src, look: lookName, variant, px: [img.width, img.height], parts: want.length, right, twin, wrong, missed: want.length - taken.size, extra, pose, pipes, origPipes: orig.pipes.length,
    readMs: tr0, matchMs: ms, foundList: env.SHOT_WHY ? an.mo.found.map((f: any) => f.t.ref + ' F' + f.F.toFixed(2) + ' @' + apply(f.m, 0, 0).map((x: number) => x.toFixed(0)).join(',')) : undefined, scale: +(an.mo.s / Kx).toFixed(3), info, extraList: extraList.slice(0, 8), wrongList: wrongList.slice(0, 8), why: whyOut, missList: want.filter(w => !taken.has(w)).map(w => w.c.ref + ' @' + w.o.map((x: number) => x.toFixed(0)).join(',')).slice(0, 8) };
}

export async function run(api: any) {
  primeValves(api); await initPacks();
  if (env.PNN_OFF === '1') pdfNet.on = false;
  if (env.PNN_CUT || env.PNN_W) { pdfNetOf(); if (env.PNN_CUT) pdfNet.cut = +env.PNN_CUT; if (env.PNN_W) pdfNet.weight = +env.PNN_W; }   // sweeps
  const refs = [...STD.map((x: any) => 'std:' + x.id), ...STD_VALVES.map((x: any) => 'std:' + x.id), ...packItems.value.map((x: any) => 'std:' + x.id)];
  const cases: { src: string; sh: Sheet }[] = [];
  for (const s of SAMPLES) { const p: any = sampleProject(s.id); Object.values(p.circuits).forEach((sh: any) => { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') return; if (needsNormalise(sh)) normalise(sh); cases.push({ src: s.id + ' / ' + sh.name, sh }); }); }
  { const p: any = buildMachine('m01_press'); Object.values(p.circuits).forEach((sh: any) => { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic' || !sh.components.length) return; if (needsNormalise(sh)) normalise(sh); cases.push({ src: 'm01 / ' + sh.name, sh }); }); }
  if (env.SHOT_SET === 'train') { cases.length = 0; const fluid = refs.filter(r => wanted(geomOf(r))); const hyd = fluid.filter(r => geomOf(r).domain === 'hydraulic'), pn = fluid.filter(r => geomOf(r).domain === 'pneumatic');
    for (let k = 0; k < +(env.SHOT_RANDOM || 24); k++) cases.push({ src: 'random ' + k, sh: randomCircuit(k % 4 === 3 ? pn : hyd, 5000 + k) });
    catalogue(hyd).filter((_, i) => i % 2 === 0).forEach(s => cases.push({ src: s.name, sh: s })); }
  if ((env.SHOT_SET || 'held') === 'all') { const fluid = refs.filter(r => wanted(geomOf(r))); const hyd = fluid.filter(r => geomOf(r).domain === 'hydraulic'); catalogue(hyd).filter((_, i) => i % 2 === 1).slice(0, 6).forEach(s => cases.push({ src: s.name, sh: s })); }
  const looks = (env.SHOT_LOOK || 'light4,dark3,soft25').split(','), vars = (env.SHOT_VAR || 'clean,c1').split(',');
  const [pi, pn] = (env.SHOT_PART || '0/1').split('/').map(Number); const only = env.SHOT_ONLY ? new RegExp(env.SHOT_ONLY) : null;
  const dump: string[] | null = env.SHOT_DUMP ? [] : null; const rows: any[] = []; let k = 0;
  for (const c of cases) { if (only && !only.test(c.src)) continue; for (const lk of looks) for (const vr of vars) { if (k++ % pn !== pi) continue;
    try { rows.push(await one(c.src, c.sh, refs, lk, vr, dump)); } catch (e: any) { rows.push({ src: c.src, look: lk, variant: vr, error: String(e?.stack || e).slice(0, 600) }); } } }
  if (dump) { const fs = (globalThis as any).process.getBuiltinModule('node:fs'); fs.writeFileSync(env.SHOT_DUMP, dump.join('\n') + '\n'); }
  const sum = (rs: any[]) => { const s: any = { cases: rs.length, errors: rs.filter(r => r.error).length }; for (const key of ['parts', 'right', 'twin', 'wrong', 'missed', 'extra', 'pose', 'readMs', 'matchMs']) s[key] = rs.reduce((a, r) => a + (r[key] || 0), 0);
    const ok = s.right + s.twin; s.recall = s.parts ? +(ok / s.parts).toFixed(4) : 0; s.precision = ok + s.wrong + s.extra ? +(ok / (ok + s.wrong + s.extra)).toFixed(4) : 0; return s; };
  const by: any = {}; for (const lk of looks) for (const vr of vars) by[lk + '/' + vr] = sum(rows.filter(r => r.look === lk && r.variant === vr));
  return { network: pdfNet.on && !!pdfNet.net, summary: sum(rows), byLook: by, rows };
}
