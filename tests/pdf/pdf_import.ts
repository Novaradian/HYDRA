// PDF to circuit: draws HYDRA's own sample circuits, the m01 press machine and every fluid part of the library as
// PDFs in several CAD styles, imports them again and compares parts, poses, tags and line connections.
import '@app/pdfimport/pdfentry';
import { SAMPLES, STD, STD_VALVES } from '@app/symbols';
import { sampleProject } from '@app/project';
import { buildMachine } from '@app/machines';
import { initPacks, packItems } from '@app/library/packs';
import { geomOf, portWorld } from '@app/designer/geom';
import { sheetSvg } from '@app/designer/render';
import { netsOf, needsNormalise, normalise, ruleCheck, type Sheet } from '@app/designer/model';
import { svgToVec } from '@app/pdfimport/svgvec';
import { openPdf, pageVec } from '@app/pdfimport/pdfread';
import { analyse, buildSheet, isScanned } from '@app/pdfimport/build';
import { wanted } from '@app/pdfimport/templates';
import { primeValves } from '../node/compare';
import { writePdf, type Style } from './pdfwrite';

const fmt = (_q: string, v: number) => String(v);
export const STYLES: Record<string, Style> = {
  A_hydra: {},
  B_small_thick_bezier_re: { k: 0.6, lw: 2.2, bezier: true, rectOp: true, ox: 7, oy: 4 },
  C_large_manualdash_bars_flip: { k: 1.4, manualDash: true, bars: true, flipCm: true, gray: true },
  D_no_text: { texts: false, k: 0.8 },
};
let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

export function catalogue(refs: string[]): Sheet[] {
  const out: Sheet[] = []; const per = 28;
  for (let i = 0; i < refs.length; i += per) { const sh: any = { id: 'cat' + i, type: refs[i].includes(':p_') ? 'pneumatic' : 'hydraulic', name: 'Catalogue ' + (i / per + 1), size: 'A1', scale: 1, circuitNo: 1, components: [], pipes: [], junctions: [], texts: [], enclosures: [], designerVersion: 1 };
    refs.slice(i, i + per).forEach((ref, j) => { const g = geomOf(ref); const rot = [0, 90, 180, 270][Math.floor(rnd() * 4)], mirror = rnd() < 0.3;
      const c: any = { id: 'c' + j, ref, tag: '1Z' + (j + 1), x: 80 + (j % 7) * 110, y: 70 + Math.floor(j / 7) * 125, rot, ...(mirror ? { mirror } : {}), values: {} };
      sh.components.push(c);
      g.ports.forEach((p, k) => { const w = portWorld(c, p); const r = w.dir * Math.PI / 180; sh.pipes.push({ id: `p${j}_${k}`, kind: 'work', a: { c: c.id, p: p.key }, b: null, pts: [[w.x, w.y], [w.x + 9 * Math.cos(r), w.y + 9 * Math.sin(r)]] }); }); });
    out.push(sh); }
  return out;
}

// nets as sets of "tag.port"
function nets(sh: Sheet, portName: (c: any, key: string) => string | null) {
  const byId = new Map(sh.components.map(c => [c.id, c]));
  return netsOf(sh).map(n => n.ports.map(p => { const c = byId.get(p.c); return c ? portName(c, p.p) : null; }).filter(Boolean).sort().join(' ')).filter(s => s);
}

async function check(orig: Sheet, st: Style, refs: string[]) {
  const svg = sheetSvg(orig, { sheetNo: 1, sheets: 1, fmt, pdf: true });
  const v0 = svgToVec(svg, { texts: true });
  const bytes = writePdf(v0, { ...st, page: undefined });
  const doc = await openPdf(bytes); const v = await pageVec(doc, 1);
  const t0 = Date.now(); const an = analyse(v, refs, orig.type as any); const ms = Date.now() - t0;
  const res = buildSheet(an, [], { name: 'import', keepTexts: true }); const imp = res.sheet;
  // pair parts by where they land: original sheet mm → page mm (k, offset) → import mm (÷ page scale, + shift)
  const want = orig.components.filter(c => wanted(geomOf(c.ref)));
  const K = st.k ?? 1, OX = st.ox ?? 0, OY = st.oy ?? 0, sc = an.mo.s; const scale = K / sc;
  const map = (x: number, y: number) => [(x * K + OX) / sc + res.shift[0], (y * K + OY) / sc + res.shift[1]];
  const DX = 0, DY = 0; void DX; void DY;
  const pair = new Map<any, any>(); const used = new Set<any>();
  want.forEach(c => { const [x, y] = map(c.x, c.y); let best: any = null, bd = 3; imp.components.forEach(q => { if (used.has(q)) return; const d = Math.hypot(q.x - x, q.y - y); if (d < bd) { bd = d; best = q; } }); if (best) { pair.set(c, best); used.add(best); } });
  let right = 0, twin = 0, wrong = 0, pose = 0; const wrongList: string[] = [], missList: string[] = [];
  const portMap = new Map<string, string>(); // imported comp id + port → original tag.port, by position
  for (const [o, m] of pair) { const go = geomOf(o.ref), gm = geomOf(m.ref);
    const same = o.ref === m.ref, tw = !same && go.inner === gm.inner; if (same) right++; else if (tw) twin++; else { wrong++; wrongList.push(`${o.tag} ${o.ref} → ${m.ref}`); }
    let ok = true; gm.ports.forEach(pm => { const w = portWorld(m, pm); let best = '', bd = 1.5 * Math.max(1, scale);
      go.ports.forEach(po => { const u = portWorld(o, po); const [ux, uy] = map(u.x, u.y); const d = Math.hypot(ux - w.x, uy - w.y); if (d < bd) { bd = d; best = o.tag + '.' + po.key; } });
      if (best) portMap.set(m.id + '.' + pm.key, best); else ok = false; });
    if (ok && (same || tw)) pose++; }
  want.forEach(c => { if (!pair.has(c)) missList.push(`${c.tag} ${c.ref}`); });
  const extra = imp.components.length - pair.size;
  const no = nets(orig, (c, key) => c.tag + '.' + key), ni = new Set(nets(imp, (c, key) => portMap.get(c.id + '.' + key) || ('?' + c.tag + '.' + key)));
  const multi = no.filter(n => n.includes(' ')); const netsOk = multi.filter(n => ni.has(n)).length;
  // ports that have a line on them in the original, and have one in the import
  const linked = new Set<string>(); orig.pipes.forEach(p => [p.a, p.b].forEach((e: any) => { if (e && 'c' in e) { const c = orig.components.find(q => q.id === e.c); if (c) linked.add(c.tag + '.' + e.p); } }));
  const linkedI = new Set<string>(); imp.pipes.forEach(p => [p.a, p.b].forEach((e: any) => { if (e && 'c' in e) { const n = portMap.get(e.c + '.' + e.p); if (n) linkedI.add(n); } }));
  const tagsOk = [...pair].filter(([o, m]) => o.tag === m.tag).length;
  const rc = ruleCheck(imp as any);
  return { parts: want.length, right, twin, wrong, missed: want.length - pair.size, extra, pose, tagsOk, nets: multi.length, netsOk, ports: linked.size, portsOk: [...linked].filter(x => linkedI.has(x)).length,
    pipes: imp.pipes.length, open: res.open, scale: +an.mo.s.toFixed(3), ms, wrongList: wrongList.slice(0, 12), missList: missList.slice(0, 12), unknown: an.mo.unknown.length, scanned: isScanned(v), electric: an.electric, ruleIssues: (rc as any[]).length };
}

export async function run(api: any) {
  primeValves(api); await initPacks();
  const env = ((globalThis as any).process?.env || {}) as any; const only = env.PDFT || 'all';
  const refs = [...STD.map((x: any) => 'std:' + x.id), ...STD_VALVES.map((x: any) => 'std:' + x.id), ...packItems.value.map((x: any) => 'std:' + x.id)];
  const sheets: { src: string; sh: Sheet }[] = [];
  if (only === 'all' || only.includes('samples')) for (const s of SAMPLES) { const p: any = sampleProject(s.id); Object.values(p.circuits).forEach((sh: any) => { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') return; if (needsNormalise(sh)) normalise(sh); sheets.push({ src: s.id + ' / ' + sh.name, sh }); }); }
  if (only === 'all' || only.includes('m01')) { const p: any = buildMachine('m01_press'); Object.values(p.circuits).forEach((sh: any) => { if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') return; if (needsNormalise(sh)) normalise(sh); sheets.push({ src: 'm01 / ' + sh.name, sh }); }); }
  const styles = env.PDFS ? env.PDFS.split(',') : Object.keys(STYLES);
  const rows: any[] = [];
  for (const { src, sh } of sheets) for (const s of styles) { try { rows.push({ src, style: s, ...(await check(sh, STYLES[s], refs)) }); } catch (e: any) { rows.push({ src, style: s, error: String(e?.stack || e).slice(0, 600) }); } }
  if (only === 'all' || only.includes('catalogue')) {
    const fluid = refs.filter(r => wanted(geomOf(r)));
    const hyd = fluid.filter(r => geomOf(r).domain === 'hydraulic'), pn = fluid.filter(r => geomOf(r).domain === 'pneumatic');
    const cats = ([...catalogue(hyd), ...catalogue(pn).map(s => ({ ...s, type: 'pneumatic' }))] as Sheet[]).filter((_, i) => !env.PDFCAT || env.PDFCAT.split(',').includes(String(i)));
    const cstyles = env.PDFC ? env.PDFC.split(',') : ['A_hydra', 'B_small_thick_bezier_re'];
    for (const sh of cats) for (const s of cstyles) { try { rows.push({ src: sh.name + ' (' + sh.type + ')', style: s, ...(await check(sh, STYLES[s], refs)) }); } catch (e: any) { rows.push({ src: sh.name, style: s, error: String(e?.stack || e).slice(0, 600) }); } }
  }
  const sum = (k: string) => rows.reduce((x, r) => x + (r[k] || 0), 0);
  const summary = { cases: rows.length, errors: rows.filter(r => r.error).length, parts: sum('parts'), right: sum('right'), twin: sum('twin'), wrong: sum('wrong'), missed: sum('missed'), extra: sum('extra'), pose: sum('pose'), nets: sum('nets'), netsOk: sum('netsOk'), ports: sum('ports'), portsOk: sum('portsOk') };
  return { summary, rows };
}
