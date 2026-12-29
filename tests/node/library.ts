// Functional test of the part libraries: every built-in library part is drawn and simulated (on hydra-core, the only engine),
// operators can be changed on placed valves, and library zips import, validate, persist and remove.
// node tests/node/run.mjs app tests/node/library.ts out.json  (with a Valve Creator for drawing the stock valves)
import * as S from '@app/store';
import { STD, STD_VALVES } from '@app/symbols';
import { cleanSvg } from '@app/tools';
import { geomOf, portWorld, simId } from '@app/designer/geom';
import { defaults, fieldsFor } from '@app/designer/fields';
import { CoreSim, useCore, engineSettings } from '@app/engine/coresim';
import { exportFlat } from '@app/engine/export';
import { sampleProject } from '@app/project';
import { ruleCheck } from '@app/designer/model';
import { plcIo, elecRules, valveSolenoids } from '@app/designer/elec';
import { SAMPLES } from '@app/symbols';
import { kvGet, kvSet } from '@app/db';
import { packs, packItems, packItem, importLibrary, removeLibrary, exportLibrary, readLibraryZip, initPacks, variantId, opsOf, canChooseOps } from '@app/library/packs';
import { opsKey, parseOpsKey, opOfCode, allOpCodes, glyphs } from '@app/library/ops';
import { primeValves, bare } from './compare';
import JSZip from 'jszip';
import fs from 'node:fs';
import path from 'node:path';

const BAR = 1e5;
let nid = 0; const id = (p: string) => p + 'T' + (nid++);
const fails: string[] = []; const notes: string[] = [];
const check = (ok: any, msg: string) => { if (!ok) fails.push(msg); return !!ok; };

// ---------- a test rig made from a sample sheet ----------
function rig(sid = 's_basic_cyl', type = 'hydraulic') {
  const p: any = sampleProject(sid); const sh: any = Object.values(p.circuits).find((s: any) => s.type === type); return { p, sh };
}
const byRef = (sh: any, ref: string) => sh.components.find((c: any) => c.ref === ref);
const endPt = (sh: any, e: any) => { if (e.j) { const j = sh.junctions.find((q: any) => q.id === e.j); return [j.x, j.y]; } const c = sh.components.find((q: any) => q.id === e.c); const pt = geomOf(c.ref).ports.find((q: any) => q.key === e.p)!; const w = portWorld(c, pt); return [w.x, w.y]; };
const pipe = (sh: any, a: any, b: any) => sh.pipes.push({ id: id('p'), kind: 'work', a, b, pts: [endPt(sh, a), endPt(sh, b)] });
const addComp = (sh: any, ref: string, x: number, y: number, tag: string) => { const c = { id: id('c'), ref, tag, x, y, rot: 0, mirror: false, values: { ...defaults(geomOf(ref)) } }; sh.components.push(c); return c; };
const unpipe = (sh: any, cid: string) => { sh.pipes = sh.pipes.filter((pp: any) => pp.a?.c !== cid && pp.b?.c !== cid); };
const drop = (sh: any, cid: string) => { unpipe(sh, cid); sh.components = sh.components.filter((c: any) => c.id !== cid); };
let tk = 0; const toTank = (sh: any, c: any, key: string, type = 'hydraulic') => { const t = addComp(sh, type === 'hydraulic' ? 'std:h_tank' : 'std:p_silencer', 400 + (tk++ % 20) * 12, 300, 'TK' + tk); pipe(sh, { c: c.id, p: key }, { c: t.id, p: type === 'hydraulic' ? 'T' : '3' }); };
// actuators start mid-stroke through startFrac (hydra-core owns the position, so setting state.x after building does nothing)
let last: any = null; let dumpN = 0; let lastRef = ''; const coreErrors: string[] = [];
const sim = (p: any, sh: any, pilotAuto = false) => {
  if (last) { if (last.coreError) coreErrors.push(lastRef + ': ' + last.coreError); last.destroy(); }
  lastRef = (sh.components.find((c: any) => c.tag === 'UUT') || {}).ref || sh.name;
  for (const c of sh.components) { const g: any = geomOf(c.ref); if (g && (g.cls === 'cylinder' || g.cls === 'rotary')) c.values = { ...(c.values || {}), startFrac: 0.5 }; }
  last = new CoreSim(p, sh.id, { beta: 1.4e9, rho: 870, pilotAuto }, S.settings.value.solver);
  const dump = (globalThis as any).process.env.M6DUMP; // debugging: M6DUMP=<part id> writes the exported circuits of that part's rigs
  if (dump && lastRef.includes(dump)) (globalThis as any).process.getBuiltinModule('node:fs').writeFileSync(`/tmp/m6dump_${dumpN++}.json`, JSON.stringify(exportFlat(last.f, engineSettings(S.settings.value.solver, { beta: 1.4e9, rho: 870, pilotAuto }))));
  return last;
};
const mid = (_a: any) => { /* set by startFrac */ };
const elOf = (s: any, tag: string) => s.els.filter((e: any) => e.tag === tag);
const pAt = (s: any, el: any, key: string) => { const n = el.el.ports[key]; return n == null ? NaN : s.p[n]; };
const finite = (s: any) => [...s.p].every((x: number) => isFinite(x));

// the hydraulic supply of s_basic_cyl without valve and cylinder: P line ends at junction J1 (pump + relief + gauge)
function supply() {
  const { p, sh } = rig(); const v = byRef(sh, 'std:v_43_closed'), cyl = byRef(sh, 'std:h_cyl_double');
  const j1 = sh.pipes.find((pp: any) => (pp.a?.c === v.id && pp.a.p === 'P') || (pp.b?.c === v.id && pp.b.p === 'P')); const J = j1.a?.j ? j1.a : j1.b;
  drop(sh, v.id); drop(sh, cyl.id); return { p, sh, J };
}
// pressure the pump holds against a closed line (the relief setting as simulated)
let pDead = 0;
function deadHead() { const { p, sh } = supply(); const s = sim(p, sh); s.run(0.6, 1e9); const pump = s.els.find((e: any) => e.el?.g && simId(e.el.g) === 'h_pump_fixed') as any; return Math.max(...[...s.p]); }

// ---------- valves: every box opens / blocks P as its definition says ----------
function valveRig(ref: string) {
  const { p, sh, J } = supply(); const g: any = geomOf(ref); const v = addComp(sh, ref, 150, 130, 'UUT');
  check(g.ports.some((q: any) => q.key === 'P'), `${ref}: no P port`);
  pipe(sh, J, { c: v.id, p: 'P' }); g.ports.filter((q: any) => q.key !== 'P').forEach((q: any) => toTank(sh, v, q.key));
  return { p, sh, v };
}
const pOpen = (box: any) => (box?.paths || []).some((x: any) => (x.a === 'P' || x.b === 'P') && !(x.chk && x.b === 'P') && !(x.thr && x.thr < 1));
const pThrottled = (box: any) => (box?.paths || []).some((x: any) => (x.a === 'P' || x.b === 'P') && x.thr && x.thr < 1);
function testValve(ref: string, out: any) {
  const g: any = geomOf(ref); const d = g.valve; const r: any = { boxes: [] as any[] };
  const { p, sh } = valveRig(ref); const s = sim(p, sh); const el = elOf(s, 'UUT')[0] as any;
  if (!check(el && el.kind === 'valve', `${ref}: not simulated as a valve (${s.issues.map((i: any) => i.text).join('; ')})`)) { out[ref] = 'not simulated'; return; }
  for (let b = 0; b < d.boxes.length; b++) {
    el.command(b, s); s.run(0.4, 1e9); const pp = pAt(s, el, 'P'); const exp = pOpen(d.boxes[b]) ? 'open' : pThrottled(d.boxes[b]) ? 'throttled' : 'blocked';
    const got = pp < 0.5 * pDead ? 'open' : pp > 0.8 * pDead ? 'blocked' : 'partly';
    r.boxes.push([b, el.state.pos, exp, got, +(pp / BAR).toFixed(1)]);
    check(el.state.pos === b, `${ref}: box ${b} commanded, valve at ${el.state.pos}`);
    if (exp === 'open') check(got === 'open', `${ref} box ${b}: P should flow, P = ${(pp / BAR).toFixed(1)} bar`);
    if (exp === 'blocked') check(got === 'blocked', `${ref} box ${b}: P should be blocked, P = ${(pp / BAR).toFixed(1)} bar`);
  }
  check(finite(s), `${ref}: pressures not finite`); out[ref] = r;
}

// ---------- 4-port valves drive the sample cylinder the way their boxes say ----------
const has = (box: any, a: string, b: string) => (box?.paths || []).some((x: any) => (x.a === a && x.b === b && !x.chk) || (x.a === b && x.b === a && !x.chk) || (x.chk && x.a === a && x.b === b));
function testValveCylinder(ref: string, out: any) {
  const g: any = geomOf(ref); const d = g.valve; const keys = g.ports.map((q: any) => q.key);
  if (!['A', 'B', 'P', 'T'].every(k => keys.includes(k))) return;
  const res: any[] = [];
  for (let b = 0; b < d.boxes.length; b++) {
    const bx = d.boxes[b]; const ext = has(bx, 'P', 'A') && has(bx, 'B', 'T') && !has(bx, 'P', 'B'), ret = has(bx, 'P', 'B') && has(bx, 'A', 'T') && !has(bx, 'P', 'A');
    if (!ext && !ret) continue;
    const { p, sh } = rig(); const v = byRef(sh, 'std:v_43_closed'); v.ref = ref; v.values = { ...defaults(g) }; v.tag = 'UUT';
    keys.filter((k: string) => !['A', 'B', 'P', 'T'].includes(k)).forEach((k: string) => toTank(sh, v, k));
    const s = sim(p, sh); const el = elOf(s, 'UUT')[0] as any; const act = s.els.find((e: any) => e.kind === 'actuator') as any;
    if (!check(el && act, `${ref}: cylinder rig not built`)) return;
    mid(act); el.command(b, s); s.run(1.2, 1e9);
    const dx = act.state.x - act.state.L / 2; const ok = ext ? dx > 0.01 : dx < -0.01;
    res.push([b, ext ? 'extend' : 'retract', +(dx * 1000).toFixed(1)]); check(ok, `${ref} box ${b}: cylinder should ${ext ? 'extend' : 'retract'}, moved ${(dx * 1000).toFixed(1)} mm`);
  }
  out[ref] = res;
}

// ---------- cylinders from the library move both ways in the sample circuit ----------
function testCylinder(ref: string, out: any) {
  const g: any = geomOf(ref); const keys = g.ports.map((q: any) => q.key);
  check(g.anim, `${ref}: no moving piston / rod in the drawing`);
  const run = (box: number) => {
    const { p, sh } = rig(); const cyl = byRef(sh, 'std:h_cyl_double'); const v = byRef(sh, 'std:v_43_closed'); v.tag = 'V';
    unpipe(sh, cyl.id); cyl.ref = ref; cyl.values = { ...defaults(g) }; cyl.tag = 'UUT';
    if (keys.includes('A')) pipe(sh, { c: cyl.id, p: 'A' }, { c: v.id, p: 'A' }); else toTank(sh, v, 'A');
    if (keys.includes('B')) pipe(sh, { c: cyl.id, p: 'B' }, { c: v.id, p: 'B' }); else toTank(sh, v, 'B');
    keys.filter((k: string) => !['A', 'B'].includes(k)).forEach((k: string) => toTank(sh, cyl, k));
    const s = sim(p, sh); const act = elOf(s, 'UUT').find((e: any) => e.kind === 'actuator') as any; const el = elOf(s, 'V')[0] as any;
    if (!act) return null; mid(act); el.command(box, s); s.run(1.5, 1e9); return { dx: act.state.x - act.state.L / 2, fin: finite(s), issues: s.issues.filter((i: any) => i.text.includes('UUT')).map((i: any) => i.text) };
  };
  const a = run(0), b = run(2); // v_43_closed: box a = P→A (extend), box b = P→B (retract)
  if (!check(a && b, `${ref}: not simulated as a cylinder`)) { out[ref] = 'not simulated'; return; }
  const moved = [a!.dx, b!.dx].map(x => +(x * 1000).toFixed(1));
  if (keys.includes('A') && keys.includes('B')) { check(a!.dx > 0.005 && b!.dx < -0.005, `${ref}: should extend on A and retract on B, moved ${moved.join(' / ')} mm`); }
  else check(Math.abs(a!.dx) > 0.005 || Math.abs(b!.dx) > 0.005, `${ref}: single acting cylinder did not move (${moved.join(' / ')} mm)`);
  check(a!.fin && b!.fin, `${ref}: pressures not finite`); out[ref] = { moved, issues: [...a!.issues, ...b!.issues] };
}

// ---------- every other library part: built by the simulation, finite, check valves block one way ----------
function testOther(ref: string, out: any) {
  const g: any = geomOf(ref); const it: any = g.item; const work = g.ports.filter((q: any) => q.role !== 'pilot');
  const one = (order: any[]) => {
    const { p, sh, J } = supply(); const c = addComp(sh, ref, 150, 130, 'UUT');
    if (order.length) pipe(sh, J, { c: c.id, p: order[0].key }); order.slice(1).forEach((q: any) => toTank(sh, c, q.key)); g.ports.filter((q: any) => !order.includes(q)).forEach((q: any) => toTank(sh, c, q.key));
    const s = sim(p, sh); s.run(0.4, 1e9); const els = elOf(s, 'UUT'); const iss = s.issues.filter((i: any) => i.text.startsWith('UUT')).map((i: any) => i.text);
    const pin = order.length ? s.p[(els[0] as any)?.el?.ports?.[order[0].key] ?? 0] : NaN; return { built: els.length, iss, fin: finite(s), pin };
  };
  const res: any = {};
  if (g.ports.length === 0) { out[ref] = 'no ports (drawn only)'; return; }
  const fw = one(work.length >= 2 ? [work[0], work[1]] : work.length ? [work[0]] : [g.ports[0]]); res.fw = [fw.built, +(fw.pin / BAR).toFixed(1)];
  check(fw.fin, `${ref}: pressures not finite`); check(!fw.iss.some((t: string) => /not simulated/.test(t)), `${ref}: ${fw.iss.join('; ')}`);
  if (it.cls === 'connection' && g.ports.length === 1) { res.closedEnd = fw.pin > 0.8 * pDead; check(res.closedEnd, `${ref}: a one-port coupling half / plug should close the line`); }
  else if (it.cls !== 'drive') check(fw.built > 0 || fw.iss.some((t: string) => /plain connection|ignored/.test(t)), `${ref}: no simulation element`);
  res.issues = fw.iss;
  if (work.length === 2 && ['check'].includes(it.cls)) { const bw = one([work[1], work[0]]); res.bw = [bw.built, +(bw.pin / BAR).toFixed(1)];
    const blocks = Math.max(fw.pin, bw.pin) > 0.8 * pDead, flows = Math.min(fw.pin, bw.pin) < 0.5 * pDead; res.oneWay = blocks && flows;
    check(blocks && flows, `${ref}: a check valve should flow one way and block the other (P ${res.fw[1]} / ${res.bw[1]} bar)`); }
  out[ref] = res;
}

// ---------- operators chosen on a placed valve ----------
function testVariants(out: any) {
  const lib = packItems.value.filter((x: any) => x.libValve && canChooseOps(x));
  check(lib.length === 182, `${lib.length} library valves let you choose operators (expected 182)`);
  const v43 = lib.find((x: any) => /4\/3/.test(x.libValve.def.matrix) && x.libValve.def.boxes.length === 3 && !pOpen(x.libValve.def.boxes[1]) && !pThrottled(x.libValve.def.boxes[1]))!; // closed centre, so the P line holds pressure for the pilot
  const pil = opOfCode('pilot')!, spr = opOfCode('spring')!;
  const vid = variantId(v43, [pil, spr], [pil, spr]); const g: any = geomOf('std:' + vid);
  out.variantPorts = g.ports.map((q: any) => [q.key, q.name, q.role]);
  const pilots = g.ports.filter((q: any) => q.role === 'pilot'); out.variant = { base: v43.id, id: vid, ports: g.ports.map((q: any) => q.key), pilots: pilots.map((q: any) => [q.key, Math.sign(q.x)]) };
  check(!/missing/i.test(g.kind || '') && g.vparts, `variant ${vid} not drawn`);
  check(pilots.length === 2 && pilots.some((q: any) => q.x < 0) && pilots.some((q: any) => q.x > 0), `variant ${vid}: expected a pilot port on each side`);
  // pilot pressure on the left port shifts the valve to box a, on the right to box b
  for (const side of ['left', 'right']) {
    const { p, sh, J } = supply(); const v = addComp(sh, 'std:' + vid, 150, 130, 'UUT');
    // P goes to a tank, not to the pilot's supply: fed from the same line, the shifted valve dumps its own pilot pressure,
    // springs back and repeats every ~60 ms on both engines, so the valve position at 1 s depended on the phase
    g.ports.filter((q: any) => q.role !== 'pilot').forEach((q: any) => toTank(sh, v, q.key));
    pilots.forEach((q: any) => { if ((q.x < 0) === (side === 'left')) pipe(sh, J, { c: v.id, p: q.key }); else toTank(sh, v, q.key); });
    const s = sim(p, sh, true); s.run(1, 1e9); /* the pilot line needs ~0.4 s to reach pressure */ const el = elOf(s, 'UUT')[0] as any; const want = side === 'left' ? 0 : el.n - 1;
    out.variant[side] = el.state.pos; check(el.state.pos === want, `variant ${vid}: pilot on the ${side} should shift to box ${want}, valve at ${el.state.pos}`);
  }
  // every operator code can be mounted on a valve and drawn
  let drawn = 0; const bad: string[] = [];
  for (const code of allOpCodes()) { const o = opOfCode(code)!; const vv = variantId(v43, [o], [spr]); const gg: any = geomOf('std:' + vv); if (gg?.inner && gg.vparts && !/missing/i.test(gg.kind || '')) drawn++; else bad.push(code); }
  out.operators = { codes: allOpCodes().length, glyphs: Object.keys(glyphs).length, drawn, bad }; check(!bad.length, `operators not drawn on a valve: ${bad.join(', ')}`);
  // ids round-trip
  const k = opsKey([pil, spr], [opOfCode('g:' + Object.keys(glyphs)[0])!]); const back = parseOpsKey(k); check(back && opsKey(back.left, back.right) === k, 'operator key does not round-trip');
  check(variantId(v43, opsOf(v43).left, opsOf(v43).right) === v43.id, 'default operators should give the base id');
}

// ---------- zips ----------
const bytes = async (b: any): Promise<Uint8Array> => b.arrayBuffer ? new Uint8Array(await b.arrayBuffer()) : new Uint8Array(await new Promise<ArrayBuffer>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result as ArrayBuffer); fr.onerror = rej; fr.readAsArrayBuffer(b); }));
async function zipOf(files: Record<string, any>) { const z = new JSZip(); Object.entries(files).forEach(([n, v]) => z.file(n, typeof v === 'string' ? v : JSON.stringify(v))); return z.generateAsync({ type: 'uint8array' }); }
async function testZips(appDir: string, out: any) {
  const smp = path.join(appDir, '..', 'library', 'samples'); const r: any = {};
  const load = (d: string) => ({ manifest: JSON.parse(fs.readFileSync(path.join(smp, d, 'manifest.json'), 'utf8')), lib: JSON.parse(fs.readFileSync(path.join(smp, d, 'library.json'), 'utf8')) });
  for (const d of ['pneumatic', 'electric']) {
    const { manifest, lib } = load(d); const rep = await importLibrary((await zipOf({ 'manifest.json': manifest, 'library.json': lib })) as any);
    r[d] = { ok: rep.ok, added: rep.added, skipped: rep.skipped, warnings: rep.warnings, errors: rep.errors };
    check(rep.ok && rep.added === lib.items.length && !rep.skipped.length, `${d} sample: import ${JSON.stringify(rep)}`);
  }
  const all = packItems.value.length; r.totalPacks = packs.value.length; r.libraryParts = all;
  // persisted: a fresh start reads them back
  const stored = await kvGet<any[]>('hydra.libraryPacks.v1', []); r.stored = stored.map((x: any) => x.manifest.id);
  await initPacks(); check(packItems.value.length === all, `after restart ${packItems.value.length} library parts, expected ${all}`);
  // the pneumatic sample: def-only valves drive the pneumatic sample cylinder
  const pv: any = { };
  for (const vid of ['smp.p52_sol', 'smp.p52_dsol', 'smp.p53_closed']) {
    const it: any = packItem(vid); S.valveSvgs.value = { ...S.valveSvgs.value, [vid]: cleanSvg((globalThis as any).__api.svgOf(bare(it.valve))) };
    const g: any = geomOf('std:' + vid); check(g.inner && g.valve && g.ports.filter((q: any) => q.domain !== 'electrical').length === 5, `${vid}: not drawn (${g.ports.length} ports)`); // 0.8: plus the solenoid terminals (electric)
    const res: any[] = [];
    for (const [box, dir] of [[0, 1], [it.valve.boxes.length - 1, -1]] as [number, number][]) {
      const { p, sh } = rig('s_pneu_recip', 'pneumatic'); const v = byRef(sh, 'std:v_p52'); v.ref = 'std:' + vid; v.values = { ...defaults(g) }; v.tag = 'UUT';
      const s = sim(p, sh); const el = elOf(s, 'UUT')[0] as any; const act = s.els.find((e: any) => e.kind === 'actuator') as any;
      if (!check(el && act, `${vid}: pneumatic rig not built (${s.issues.map((i: any) => i.text).join('; ')})`)) break;
      mid(act); el.command(box, s); s.run(1, 1e9); const dx = act.state.x - act.state.L / 2; res.push([box, +(dx * 1000).toFixed(1)]);
      check(dir > 0 ? dx > 0.005 : dx < -0.005, `${vid} box ${box}: cylinder should ${dir > 0 ? 'extend' : 'retract'}, moved ${(dx * 1000).toFixed(1)} mm`);
    }
    pv[vid] = res;
  }
  { // 3/2 push button: a single-acting path P→A in box a, A→T in box b
    const vid = 'smp.p32_push'; const it: any = packItem(vid); S.valveSvgs.value = { ...S.valveSvgs.value, [vid]: cleanSvg((globalThis as any).__api.svgOf(bare(it.valve))) };
    const g: any = geomOf('std:' + vid); check(g.ports.length === 3, `${vid}: ports ${g.ports.map((q: any) => q.key)}`); pv[vid] = g.ports.map((q: any) => q.key + '=' + q.name);
  }
  // drawn pneumatic parts with HYDRA models (cylinder in place of the sample cylinder, flow control in its A line)
  { const ref = 'std:smp.p_cyl_32x100'; const g: any = geomOf(ref); check(g.anim, `${ref}: no animation`);
    const mv: number[] = [];
    for (const box of [0, 1]) { const { p, sh } = rig('s_pneu_recip', 'pneumatic'); const cyl = byRef(sh, 'std:h_cyl_double'); const v = byRef(sh, 'std:v_p52'); v.tag = 'V';
      unpipe(sh, cyl.id); cyl.ref = ref; cyl.values = { ...defaults(g) }; cyl.tag = 'UUT';
      const fc = addComp(sh, 'std:smp.p_flow_meterout', 120, 100, 'FC'); pipe(sh, { c: cyl.id, p: 'A' }, { c: fc.id, p: '2' }); pipe(sh, { c: fc.id, p: '1' }, { c: v.id, p: 'A' }); pipe(sh, { c: cyl.id, p: 'B' }, { c: v.id, p: 'B' });
      const s = sim(p, sh); const act = elOf(s, 'UUT').find((e: any) => e.kind === 'actuator') as any; const el = elOf(s, 'V')[0] as any;
      check(elOf(s, 'FC').length, 'smp.p_flow_meterout: not simulated'); if (!check(act, `${ref}: not simulated`)) break;
      mid(act); el.command(box, s); s.run(1, 1e9); mv.push(+((act.state.x - act.state.L / 2) * 1000).toFixed(1)); check(finite(s), `${ref}: not finite`); }
    // the library field "open" drives HYDRA's one-way flow control model exactly like the stock part (meter-out on A)
    const retract = (fcRef: string, open: number) => { const { p, sh } = rig('s_pneu_recip', 'pneumatic'); const cyl = byRef(sh, 'std:h_cyl_double'); const v = byRef(sh, 'std:v_p52'); v.tag = 'V';
      sh.pipes = sh.pipes.filter((pp: any) => !(pp.a?.c === cyl.id && pp.a.p === 'A') && !(pp.b?.c === cyl.id && pp.b.p === 'A'));
      const fc = addComp(sh, fcRef, 120, 100, 'FC'); fc.values.open = open; pipe(sh, { c: cyl.id, p: 'A' }, { c: fc.id, p: '2' }); pipe(sh, { c: fc.id, p: '1' }, { c: v.id, p: 'A' });
      const s = sim(p, sh); const act = s.els.find((e: any) => e.kind === 'actuator') as any; const el = elOf(s, 'V')[0] as any; el.command(0, s); s.run(1.5, 1e9); const x0 = act.state.x; el.command(1, s); s.run(2.5, 1e9); return +((x0 - act.state.x) * 1000).toFixed(1); };
    pv.meterOut = { lib2: retract('std:smp.p_flow_meterout', 2), lib100: retract('std:smp.p_flow_meterout', 100), stock2: retract('std:p_oneway', 2), stock100: retract('std:p_oneway', 100) };
    check(pv.meterOut.lib2 < pv.meterOut.lib100 - 20, `throttle opening has no effect: ${JSON.stringify(pv.meterOut)}`);
    check(pv.meterOut.lib2 === pv.meterOut.stock2 && pv.meterOut.lib100 === pv.meterOut.stock100, `library flow control differs from the stock one: ${JSON.stringify(pv.meterOut)}`);
    pv.cylinder = mv; check(mv[0] > 5 && mv[1] < -5, `smp.p_cyl_32x100 should move both ways (${mv.join(' / ')} mm)`);
    check(fieldsFor(g).some((f: any) => f.key === 'bore'), 'smp.p_cyl_32x100: bore field missing'); }
  r.pneumatic.sim = pv;
  // electrical sample: parts take the letter, fields and electrical behaviour of the HYDRA part they name
  { const e: any = {}; for (const x of packItems.value.filter((x: any) => x.pack === 'sample.electric')) { const g: any = geomOf('std:' + x.id); e[x.id] = { letter: g.letter, simAs: x.simAs || null, ports: g.ports.map((q: any) => q.key), fields: fieldsFor(g).map((f: any) => f.key) };
      check(g.inner && g.ports.length === x.ports.length, `${x.id}: not drawn`); }
    r.electric.parts = e; check(e['smp.e_prox_m12']?.letter === 'B' && e['smp.e_prox_m12'].fields.includes('conn'), 'electrical sample: sensor letter / fields'); }
  // electrical sample parts wired in place of HYDRA's own in every sample's electric sheet: same PLC I/O, no new rule errors
  { const swap: Record<string, string> = { 'std:e_sol': 'std:smp.e_valve_coil', 'std:e_prox': 'std:smp.e_prox_m12', 'std:e_limit': 'std:smp.e_limit_roller', 'std:e_lamp': 'std:smp.e_lamp_green' };
    const io = (p: any) => plcIo(p).map((x: any) => [x.addr, x.dir, x.sym, x.net, x.devices.map((d: any) => d.ref.comp.tag)]);
    const ex: any = {};
    for (const sid of SAMPLES.map(x => x.id)) { const p: any = sampleProject(sid); const before = JSON.stringify(io(p)); let n = 0;
      Object.values(p.circuits).filter((c: any) => c.type === 'electric').forEach((c: any) => c.components.forEach((k: any) => { if (swap[k.ref]) { k.ref = swap[k.ref]; n++; } }));
      if (!n) continue; const after = JSON.stringify(io(p)); const errs = Object.values(p.circuits).filter((c: any) => c.type === 'electric').flatMap((c: any) => elecRules(c, p).filter((i: any) => i.level === 'err').map((i: any) => i.text));
      ex[sid] = { swapped: n, sameIo: before === after, errors: errs }; check(before === after, `${sid}: PLC I/O changed after using the electrical sample parts`); check(!errs.length, `${sid}: electrical rule errors ${errs.join('; ')}`); }
    r.electric.swapInSamples = ex; check(Object.keys(ex).length > 0, 'no sample used the swapped electrical parts'); }
  // errors are reported, the app keeps going
  const bad: any = {};
  bad.notZip = await importLibrary(new Uint8Array([1, 2, 3]) as any);
  bad.noManifest = await importLibrary((await zipOf({ 'library.json': { items: [] } })) as any);
  bad.wrongSchema = await importLibrary((await zipOf({ 'manifest.json': { schema: 'x/1', id: 'bad.one', name: 'x', version: '1.0.0' }, 'library.json': { items: [] } })) as any);
  bad.builtin = await importLibrary((await zipOf({ 'manifest.json': { schema: 'hydra.library/1', id: 'hydra.hydraulic', name: 'x', version: '1.0.0' }, 'library.json': { items: [] } })) as any);
  const okItem = { id: 'tst.ok', name: 'Test part', domain: 'hydraulic', cls: 'flow', simAs: 'h_orifice', ents: [{ type: 'line', x1: 0, y1: -10, x2: 0, y2: 10 }], ports: [{ name: '1', x: 0, y: 10, or: 90 }, { name: '2', x: 0, y: -10, or: 270 }] };
  bad.mixed = await importLibrary((await zipOf({ 'manifest.json': { schema: 'hydra.library/1', id: 'test.mixed', name: 'Mixed', version: '1.0.0' }, 'library.json': { items: [okItem,
    { ...okItem, id: 'h_relief' }, { ...okItem, id: 'smp.e_lamp_green' }, { ...okItem, id: 'bad id!' }, { ...okItem, id: 'tst.noports', ports: 'x' }, { ...okItem, id: 'tst.badent', ents: [{ type: 'blob' }] },
    { ...okItem, id: 'tst.badvalve', valve: { matrix: '4/3', boxes: [], ops: { left: [], right: [] } } }, { ...okItem, id: 'tst.ok' }, { ...okItem, id: 'tst.nosim', simAs: 'not_a_part' }] }, 'evil.js': 'alert(1)' })) as any);
  check(!bad.notZip.ok && bad.notZip.errors[0] === 'Not a zip file', 'not-a-zip not reported');
  check(!bad.noManifest.ok && /manifest/.test(bad.noManifest.errors[0]), 'missing manifest not reported');
  check(!bad.wrongSchema.ok, 'wrong schema accepted'); check(!bad.builtin.ok, 'built-in library id accepted');
  const m = bad.mixed; check(m.ok && m.added === 2 && m.skipped.length === 7, `mixed library: added ${m.added}, skipped ${m.skipped.length}`);
  check(m.warnings.some((w: string) => /evil\.js ignored/.test(w)) && m.warnings.some((w: string) => /not_a_part/.test(w)), 'warnings for code files / unknown simAs missing');
  r.bad = Object.fromEntries(Object.entries(bad).map(([k, v]: any) => [k, { ok: v.ok, added: v.added, errors: v.errors, skipped: v.skipped, warnings: v.warnings }]));
  // a new version of the same library replaces the old one
  const v2 = await importLibrary((await zipOf({ 'manifest.json': { schema: 'hydra.library/1', id: 'test.mixed', name: 'Mixed', version: '1.1.0' }, 'library.json': { items: [{ ...okItem, id: 'tst.ok2' }] } })) as any);
  check(v2.ok && v2.replaced && !packItem('tst.ok') && packItem('tst.ok2'), 'same library id should replace the old version');
  // export → import round trip
  const blob = await exportLibrary('sample.pneumatic'); const buf = await bytes(blob); const rz = await readLibraryZip(buf as any);
  const orig = load('pneumatic'); check(rz.raw && JSON.stringify(rz.raw.items) === JSON.stringify(orig.lib.items), 'exported pneumatic library differs from the imported one');
  const hz = await exportLibrary('hydra.hydraulic'); const hraw = await readLibraryZip((await bytes(hz)) as any); check(hraw.raw?.items?.length === 276, 'built-in library export');
  r.exportRoundTrip = !!rz.raw;
  // remove
  check(await removeLibrary('test.mixed') && !packItem('tst.ok2'), 'remove library'); check(!(await removeLibrary('hydra.hydraulic')), 'built-in library must not be removable');
  // a circuit that uses a removed library part still opens (part shows as missing)
  await removeLibrary('sample.electric'); const gm: any = geomOf('std:smp.e_lamp_green'); r.removedPart = { kind: gm.kind, name: gm.name, ports: gm.ports.length };
  check(gm && gm.ports.length === 0, 'removed library part should show as a missing part');
  await initPacks(); r.afterRemove = packs.value.map(p => p.manifest.id); check(r.afterRemove.join() === 'hydra.hydraulic,sample.pneumatic', `after remove + restart: ${r.afterRemove}`);
  out.zips = r;
}

export async function run(api: any, ctx: { appDir: string }) {
  (globalThis as any).__api = api; primeValves(api); const t0 = Date.now();
  { const fs0 = (globalThis as any).process.getBuiltinModule('node:fs'); const holder: any = {}; new Function('self', 'module', fs0.readFileSync(ctx.appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined); useCore(await holder.HydraCore.load(fs0.readFileSync(ctx.appDir + '/assets/engine/hydra_core.wasm'))); }
  await kvSet('hydra.libraryPacks.v1', []); await initPacks();
  const out: any = {};
  const lib = packItems.value; const builtin = lib.filter((x: any) => x.pack === 'hydra.hydraulic');
  out.counts = { builtin: builtin.length, stock: STD.length + STD_VALVES.length, total: STD.length + STD_VALVES.length + builtin.length, byCls: builtin.reduce((a: any, x: any) => (a[x.cls] = (a[x.cls] || 0) + 1, a), {}) };
  check(builtin.length === 276, `built-in library has ${builtin.length} parts, expected 276`); check(out.counts.total === 612, `total parts ${out.counts.total}`); /* 596 + the VFD and servo drive added by engine M4 + the 4 motors / motor-pump added in 0.8 (Dec 18) + the 10 PLC cards (Dec 28) */
  // drawing of every library part
  const geo: string[] = [];
  for (const it of builtin) { const g: any = geomOf('std:' + it.id); const ok = g && g.inner && g.ports.length === it.ports.length && (it.cls !== 'valve' || (g.vparts && g.valve)) && (it.cls !== 'cylinder' || g.anim);
    if (!ok) geo.push(it.id); }
  out.geometryProblems = geo; check(!geo.length, `parts not drawn right: ${geo.join(', ')}`);
  // the part table: rules check of a sheet with every part placed
  { const { p, sh } = rig(); sh.components = []; sh.pipes = []; sh.junctions = []; builtin.forEach((it: any, i: number) => addComp(sh, 'std:' + it.id, (i % 20) * 60, Math.floor(i / 20) * 60, 'X' + i));
    let err = ''; try { ruleCheck(sh, p); } catch (e: any) { err = e.message; } check(!err, 'rule check crashed with every library part on one sheet: ' + err); }
  pDead = deadHead(); out.pDeadBar = +(pDead / BAR).toFixed(1); check(pDead > 20 * BAR, 'supply does not build pressure');
  out.valves = {}; out.valveCylinder = {}; out.cylinders = {}; out.others = {};
  for (const it of builtin) {
    const ref = 'std:' + it.id;
    try {
      if (it.cls === 'valve') { testValve(ref, out.valves); testValveCylinder(ref, out.valveCylinder); }
      else if (it.cls === 'cylinder') testCylinder(ref, out.cylinders);
      else testOther(ref, out.others);
    } catch (e: any) { fails.push(`${ref}: crashed ${e.message}`); }
  }
  // a library valve with solenoids takes the sample's coil tags (1Y1 / 1Y2), so the PLC drives it like the stock valve
  { const lv: any = builtin.find((x: any) => x.libValve && x.libValve.def.boxes.length === 3 && ['left', 'right'].every(sd => x.libValve.def.ops[sd].some((o: any) => o.type === 'solenoid')));
    const { p, sh } = rig(); const v = byRef(sh, 'std:v_43_closed'); const old = { ...v.values }; v.ref = 'std:' + lv.id; v.values = { ...defaults(geomOf(v.ref)), ya: old.ya, yb: old.yb };
    const sols = valveSolenoids(p).map((x: any) => [x.tag, x.side]); out.solenoids = { valve: lv.id, sols, fields: fieldsFor(geomOf(v.ref)).map((f: any) => f.key) };
    check(JSON.stringify(sols) === JSON.stringify([['1Y1', 'a'], ['1Y2', 'b']]), `library valve solenoids not linked: ${JSON.stringify(sols)}`); }
  try { testVariants(out); } catch (e: any) { fails.push('variants crashed: ' + e.stack); }
  try { await testZips(ctx.appDir, out); } catch (e: any) { fails.push('zips crashed: ' + e.stack); }
  const nVC = Object.values(out.valveCylinder).reduce((a: number, x: any) => a + x.length, 0);
  out.summary = { libraryParts: builtin.length, totalParts: out.counts.total, valvesTested: Object.keys(out.valves).length, valveBoxesTested: Object.values(out.valves).reduce((a: number, x: any) => a + (x.boxes?.length || 0), 0),
    cylinderMovesTested: nVC, libraryCylinders: Object.keys(out.cylinders).length, otherParts: Object.keys(out.others).length, failures: fails.length, seconds: Math.round((Date.now() - t0) / 1000) };
  if (last?.coreError) coreErrors.push(lastRef + ': ' + last.coreError); out.coreErrors = coreErrors; if (coreErrors.length) fails.push(`hydra-core errors: ${coreErrors.slice(0, 5).join(' | ')}`); out.summary.failures = fails.length; out.summary.engine = 'hydra-core';
  out.failures = fails; out.notes = notes; out.failed = fails.length > 0;
  return out;
}
