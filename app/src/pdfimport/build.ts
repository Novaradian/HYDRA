// Read one page, find its parts and lines, and turn the reviewed result into a HYDRA sheet.
import { geomOf, portWorld, CONN_REF, type Geom } from '../designer/geom';
import { defaults } from '../designer/fields';
import { TAG_RE, nextTag, fitPaper, drawArea, contentBB, shiftSheet, r2, type Sheet, type Comp, type Pipe, type End } from '../designer/model';
import { uid } from '../util';
import { type Vec, type Txt, dist, grow, inBB, bbUnion } from './vec';
import { matchPage, rotM, apply, type MatchOut, type Found, type Cand } from './match';
import { traceLines, type Lines } from './lines';
import { templates, isElec, type Tpl } from './templates';

export type Domain = 'hydraulic' | 'pneumatic';
export type Analysis = { v: Vec; domain: Domain; mo: MatchOut; lines: Lines; labels: Map<number, { tag?: string; desc: string[]; used: number[] }>; total: number; scanned: boolean; empty: boolean; electric: boolean };
// per found part: which part to place (one of the suggestions, another part by ref, or none)
export type Choice = { pick: number; ref?: string; skip?: boolean };   // pick: -1 = the best match, 0.. = alts[i]

// a page with no drawn lines but a big picture is a scan
export function isScanned(v: Vec) { const W = v.page[0] * v.page[1]; let ink = 0; v.paths.forEach(p => { if (!p.fill) ink += p.pts.length; }); return v.images > 0 && v.imageArea > 0.3 * W && ink < 40; }
const PORTISH = /^([A-Za-z]{1,2}\d?|\d)$/;   // A, B, P, T, X, Y, LS, P1, 1 … letters at a part's connections

// hydraulic and air parts both: an air sheet can hold a hydraulic part (and the other way round); the sheet's own kind
// only wins a tie between two parts that look the same
// electrical parts are matched too, so that they are recognised and left out instead of being taken for fluid parts
export function partRefs(all: string[]) { return [...all.filter(r => { const g = geomOf(r); return r !== CONN_REF && (g.domain === 'hydraulic' || g.domain === 'pneumatic'); }), CONN_REF]; }
// electric symbols are matched in a pass of their own, only to tell an electric circuit page apart: on a fluid page they
// must not take ink (a line or a pressure switch) away from the fluid parts
const elecSeen = new WeakMap<Vec, Found[]>();
function elecFinds(v: Vec, refs: string[]) {
  let e = elecSeen.get(v); if (e) return e;
  const tpls = templates(refs.filter(r => isElec(geomOf(r)))); e = tpls.length ? matchPage(v, { tpls }).found : [];
  elecSeen.set(v, e); return e;
}
const area = (b: number[]) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const overlap = (a: number[], b: number[]) => area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]) / Math.max(1e-9, Math.min(area(a), area(b)));
// an electric symbol counts when it explains its spot better than any fluid part found there; a fluid part counts
// when no electric symbol beats it. The page is an electric circuit when the electric side explains more.
function sides(fluid: Found[], elec: Found[]) {
  const fl = fluid.filter(f => f.t.geom.kind !== 'conn'); let e = 0, f = 0, en = 0;
  const beaten = new Set<Found>();
  elec.forEach(x => { const ov = fl.filter(y => overlap(x.box, y.box) > 0.3); if (ov.every(y => x.F > y.F + 0.05)) { e += x.F; en++; ov.forEach(y => beaten.add(y)); } });
  fl.forEach(y => { if (!beaten.has(y)) f += y.F; });
  return { e, f, en };
}
export function analyse(v: Vec, refs: string[], domain: Domain, o: { onProgress?: (f: number) => void } = {}): Analysis {
  const tpls: Tpl[] = templates(partRefs(refs));
  const mo = matchPage(v, { tpls, onProgress: o.onProgress, prefer: domain });
  const lines = traceLines(v, mo);
  // labels: tags (1V2, 0Z1 …) go to the nearest part, closest pairs first, one tag per part; a line written just under
  // a tag goes with it; other words go to the part they sit right next to
  const labels = new Map<number, { tag?: string; desc: string[]; used: number[] }>();
  const L = (fi: number) => labels.get(fi) || labels.set(fi, { desc: [], used: [] }).get(fi)!;
  const boxD = (b: number[], x: number, y: number) => Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - y, 0, y - b[3]));
  const ctr = (t: Txt) => [t.x + t.w / 2, t.y - t.h / 2];
  const pairs: [number, number, number][] = [];
  v.texts.forEach((t, ti) => { if (!TAG_RE.test(t.s.trim())) return; const [cx, cy] = ctr(t);
    mo.found.forEach((f, fi) => { if (f.t.geom.kind === 'conn') return; const d = boxD(f.box, cx, cy); if (d < 25 * mo.s) pairs.push([d, ti, fi]); }); });
  pairs.sort((a, b) => a[0] - b[0]); const tUsed = new Set<number>();
  for (const [, ti, fi] of pairs) { if (tUsed.has(ti) || L(fi).tag) continue; tUsed.add(ti); L(fi).tag = v.texts[ti].s.trim(); L(fi).used.push(ti);
    const t = v.texts[ti]; // lines under the tag: the part's data (size, pressure, type)
    let y = t.y; for (;;) { const k = v.texts.findIndex((u, ui) => !tUsed.has(ui) && !TAG_RE.test(u.s.trim()) && (Math.abs(u.x - t.x) < 1.5 * mo.s || Math.abs(u.x + u.w / 2 - t.x - t.w / 2) < 1.5 * mo.s || Math.abs(u.x + u.w - t.x - t.w) < 1.5 * mo.s) && u.y > y && u.y - y < 2 * Math.max(t.h, u.h)); if (k < 0) break; tUsed.add(k); L(fi).desc.push(v.texts[k].s.trim()); L(fi).used.push(k); y = v.texts[k].y; } }
  // an off-sheet connector's name (X1, P, T2) is written beside its flag
  const CONN_NAME = /^[A-Z]{1,3}\d{0,3}$/;
  mo.found.forEach((f, fi) => { if (f.t.geom.kind !== 'conn' || L(fi).tag) return; let best = -1, bd = 8 * mo.s;
    v.texts.forEach((t, ti) => { if (tUsed.has(ti) || !CONN_NAME.test(t.s.trim())) return; const [cx, cy] = ctr(t); const d = boxD(f.box, cx, cy); if (d < bd) { bd = d; best = ti; } });
    if (best >= 0) { tUsed.add(best); L(fi).tag = v.texts[best].s.trim(); L(fi).used.push(best); } });
  v.texts.forEach((t, ti) => { if (tUsed.has(ti)) return; const [cx, cy] = ctr(t); let best = -1, bd = Infinity;
    mo.found.forEach((f, fi) => { const d = boxD(f.box, cx, cy); if (d < 3 * mo.s && d < bd) { bd = d; best = fi; } });
    if (best < 0) return; const s = t.s.trim();
    if (PORTISH.test(s)) { if (inBB(mo.found[best].box, cx, cy, 0.5 * mo.s)) L(best).used.push(ti); }   // a connection letter drawn at the part
    else if (!TAG_RE.test(s)) { L(best).desc.push(s); L(best).used.push(ti); } });
  let total = 0; mo.found.forEach(f => { if (f.t.geom.kind !== 'conn') total += f.F; });
  const sd = sides(mo.found, elecFinds(v, refs)); (globalThis as any).__pdfSides = sd;
  // a page that is mostly electrical symbols is an electric circuit: HYDRA does not import those from PDF
  return { v, domain, mo, lines, labels, total, scanned: isScanned(v), empty: !mo.found.some(f => f.t.geom.kind !== 'conn'), electric: sd.e > sd.f };
}

// try both kinds and keep the one that explains the page better
export function analyseAuto(v: Vec, refs: string[], o: { onProgress?: (f: number) => void } = {}) {
  const h = analyse(v, refs, 'hydraulic', o); let air = 0, hyd = 0;
  h.mo.found.forEach(f => { if (f.t.domain === 'pneumatic') air += f.F; else if (f.t.domain === 'hydraulic') hyd += f.F; });
  return air > hyd ? analyse(v, refs, 'pneumatic', o) : h;
}

export const chosen = (f: Found, c?: Choice): Cand | null => !c || c.pick < 0 ? f : f.alts[c.pick] || f;

export function buildSheet(an: Analysis, choices: Choice[], o: { name: string; keepTexts: boolean; taken?: Set<string> }): { sheet: Sheet; placed: number; skipped: number; pipes: number; open: number; shift: number[] } {
  const { mo, lines, v } = an; const s = mo.s; const taken = new Set(o.taken || []);
  const sh: Sheet = { id: '', type: an.domain, name: o.name, size: 'A3', scale: 1, circuitNo: 1, components: [], pipes: [], junctions: [], texts: [], enclosures: [], designerVersion: 1, connections: [] } as any;
  const P = (q: number[]) => [q[0] / s, q[1] / s];
  // circuit number: the one most tags on the page use
  const cnt = new Map<number, number>(); an.labels.forEach(L => { const m = L.tag && TAG_RE.exec(L.tag); if (m) cnt.set(+m[1], (cnt.get(+m[1]) || 0) + 1); });
  sh.circuitNo = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 1;
  // ---- parts ----
  const compOf: (Comp | null)[] = []; const geoms: (Geom | null)[] = []; let skipped = 0;
  mo.found.forEach((f, fi) => { const c = choices[fi]; if (c?.skip) { compOf.push(null); geoms.push(null); skipped++; return; }
    let ref: string, rot = 0, mirror = false, x: number, y: number;
    if (c?.ref) { ref = c.ref; const ctr = [(f.core[0] + f.core[2]) / 2, (f.core[1] + f.core[3]) / 2]; [x, y] = P(ctr); rot = f.rot; mirror = f.mirror; }
    else { const k = chosen(f, c)!; ref = k.t.ref; rot = k.rot; mirror = k.mirror; [x, y] = P(apply(k.m, 0, 0)); }
    const g = geomOf(ref); const L = an.labels.get(fi);
    let tag = L?.tag && !taken.has(L.tag) ? L.tag : '';
    if (!tag && g.kind === 'conn') { let n = 1; while (taken.has('X' + n)) n++; tag = 'X' + n; }
    if (!tag) tag = nextTag(taken, sh.circuitNo || 1, g.letter || 'Z'); taken.add(tag);
    const comp: Comp = { id: uid('c'), ref, tag, x: r2(x), y: r2(y), rot, ...(mirror ? { mirror: true } : {}), values: defaults(g) };
    if (L?.desc.length) comp.desc = L.desc.join(' ');
    sh.components.push(comp); compOf.push(comp); geoms.push(g); });
  // ---- junctions where three or more lines meet ----
  const junc = new Map<number, string>();
  const juncAt = (k: number) => { if (!junc.has(k)) { const id = uid('j'); const [x, y] = P(lines.nodes[k]); sh.junctions.push({ id, x: r2(x), y: r2(y) }); junc.set(k, id); } return junc.get(k)!; };
  // ---- line ends → connections ----
  const portUse = new Map<string, number>();
  const resolve = (e: any, at: number[]): { end: End; pos: number[] | null; dir?: number } => {
    if (!e) return { end: null, pos: null };
    if ('node' in e) { const id = juncAt(e.node); const j = sh.junctions.find(q => q.id === id)!; return { end: { j: id }, pos: [j.x, j.y] }; }
    const comp = compOf[e.port.f], g = geoms[e.port.f]; if (!comp || !g) return { end: null, pos: null };
    let pg = g.ports.find(q => q.key === e.port.key && !choices[e.port.f]?.ref && sameTpl(mo.found[e.port.f], choices[e.port.f]));
    if (!pg) { // another part was picked: the connection nearest to where the line ends
      let bd = 6; for (const q of g.ports) { const w = portWorld(comp, q); const d = Math.hypot(w.x - at[0], w.y - at[1]); if (d < bd) { bd = d; pg = q; } } }
    if (!pg) return { end: null, pos: null };
    const w = portWorld(comp, pg); portUse.set(comp.id + '.' + pg.key, (portUse.get(comp.id + '.' + pg.key) || 0) + 1); return { end: { c: comp.id, p: pg.key }, pos: [w.x, w.y], dir: w.dir };
  };
  let open = 0;
  const raw: { pipe: Pipe; ends: any[] }[] = [];
  lines.pipes.forEach(lp => { let pts = lp.pts.map(P); const a = resolve(lp.a, pts[0]), b = resolve(lp.b, pts[pts.length - 1]);
    if (!a.end) open++; if (!b.end) open++;
    if (a.pos) pts = snapEnd(pts, a.pos, false); if (b.pos) pts = snapEnd(pts, b.pos, true);
    if (pts.length < 2 || (pts.length === 2 && dist(pts[0], pts[1]) < 0.05)) return;
    const role = [lp.a, lp.b].map((e: any) => e && 'port' in e ? e.port : null).filter(Boolean);
    const drainy = role.some((p: any) => p.role === 'drain' || /^(L|DR|Y)$/.test(p.name)) || (lp.dashLen > 0 && lp.dashLen / s < 1.6);
    const kind: Pipe['kind'] = lp.dashed ? (drainy ? 'drain' : 'pilot') : 'work';
    raw.push({ pipe: { id: uid('p'), kind, a: a.end, b: b.end, pts: pts.map(q => [r2(q[0]), r2(q[1])]) }, ends: [a, b] }); });
  // two or more lines on one connection: join them at a junction just outside it (HYDRA warns about two lines on one port)
  const extra = new Map<string, string>();
  raw.forEach(({ pipe, ends }) => [0, 1].forEach(i => { const e = (i ? pipe.b : pipe.a) as any; if (!e || !('c' in e)) return; const key = e.c + '.' + e.p; if ((portUse.get(key) || 0) < 2) return;
    let jid = extra.get(key); const r = ends[i];
    const rad = (r.dir || 0) * Math.PI / 180; const jp = [r2(r.pos[0] + 4 * Math.cos(rad)), r2(r.pos[1] + 4 * Math.sin(rad))];
    if (!jid) { jid = uid('j'); extra.set(key, jid); sh.junctions.push({ id: jid, x: jp[0], y: jp[1] }); sh.pipes.push({ id: uid('p'), kind: pipe.kind, a: { c: e.c, p: e.p }, b: { j: jid }, pts: [r.pos.map(r2), jp] }); }
    if (i) { pipe.b = { j: jid }; pipe.pts = snapEnd(pipe.pts, jp, true); } else { pipe.a = { j: jid }; pipe.pts = snapEnd(pipe.pts, jp, false); } }));
  raw.forEach(r => sh.pipes.push(r.pipe));
  // ---- other texts on the drawing ----
  if (o.keepTexts) { const used = new Set<number>(); an.labels.forEach(L => L.used.forEach(i => used.add(i)));
    let box: number[] | null = null; mo.found.forEach(f => { box = box ? bbUnion(box, f.box) : f.box.slice(); }); lines.pipes.forEach(lp => lp.pts.forEach(q => { box = box ? bbUnion(box, [q[0], q[1], q[0], q[1]]) : [q[0], q[1], q[0], q[1]]; }));
    if (box) { const B = grow(box, 20 * s); v.texts.forEach((t: Txt, i) => { if (used.has(i) || !inBB(B, t.x, t.y) || t.ang % 360 !== 0) return; const [x, y] = P([t.x, t.y]); sh.texts.push({ id: uid('t'), x: r2(x), y: r2(y), s: t.s, h: r2(Math.max(1.5, Math.min(10, t.h / s))) }); }); } }
  // ---- paper and place on it ----
  const fit = fitPaper(sh); sh.size = fit.size; sh.scale = fit.scale;
  const b = contentBB(sh); let shift = [0, 0]; if (b) { const da = drawArea(sh); shift = [r2(da[0] + 15 * fit.scale - b[0]), r2(da[1] + 15 * fit.scale - b[1])]; shiftSheet(sh, shift[0], shift[1]); }
  return { sheet: sh, placed: sh.components.length, skipped, pipes: sh.pipes.length, open, shift };
}
const sameTpl = (f: Found, c?: Choice) => !c || c.pick < 0 || !f.alts[c.pick] || f.alts[c.pick].t.ref === f.t.ref;
// move a line's end onto a point, keeping its last stretch level or upright
function snapEnd(pts: number[][], to: number[], atEnd: boolean) {
  const q = atEnd ? pts.slice() : pts.slice().reverse(); const n = q.length;
  if (n >= 3) { const a = q[n - 2], b = q[n - 1]; const horiz = Math.abs(b[1] - a[1]) <= Math.abs(b[0] - a[0]);
    q[n - 1] = to.slice(); if (horiz) { q[n - 2] = [a[0], to[1]]; } else { q[n - 2] = [to[0], a[1]]; }
    // the stretch before moved a little: keep it straight too
    const c = q[n - 3], a2 = q[n - 2]; if (Math.abs(c[0] - a2[0]) > 0.01 && Math.abs(c[1] - a2[1]) > 0.01) { if (horiz) q.splice(n - 2, 0, [a2[0], c[1]]); else q.splice(n - 2, 0, [c[0], a2[1]]); } }
  else { const a = q[0]; q[n - 1] = to.slice(); if (Math.abs(a[0] - to[0]) > 0.01 && Math.abs(a[1] - to[1]) > 0.01) {
      const horiz = Math.abs(to[1] - a[1]) <= Math.abs(to[0] - a[0]); q.splice(1, 0, horiz ? [to[0], a[1]] : [a[0], to[1]]); } }
  return atEnd ? q : q.reverse();
}
export { rotM };
