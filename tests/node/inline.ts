// Drop-on-line test (no browser): every part that fits a line is dropped onto lines of the sample circuits, then the
// lines must run through its ports (or a branch must tee it off), the drawing must stay orthogonal, the rule check
// must not get worse and the simulation must still run. A check valve in the pump line must let the cylinder move,
// and turned round it must block it. Undo takes a drop back in one step. A directional valve goes in with P on the pump side
// and A on the cylinder side; its other ports stay open.
// node tests/node/run.mjs app tests/node/inline.ts out.json
import * as S from '@app/store';
import * as st from '@app/designer/state';
import { STD, STD_VALVES } from '@app/symbols';
import { geomOf, xfPoint, simId } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { livePts, ruleCheck, netsOf, allTags, nextTag, type Sheet } from '@app/designer/model';
import { Sim } from '@app/designer/sim';
import { loadAppCore } from './core';
import { sampleProject } from '@app/project';
import * as IL from '@app/designer/inline';
import { initPacks, packItems } from '@app/library/packs';
import { primeValves } from './compare';
import { h, render } from 'preact';
import { HydDesigner } from '@app/designer/Designer';

const fails: string[] = []; const check = (ok: any, m: string) => { if (!ok) fails.push(m); return !!ok; };
const clone = (x: any) => JSON.parse(JSON.stringify(x));
// the same sample drawn twice as wide apart: room on the lines for a directional valve (the samples are drawn tight)
const wide = (sh: any) => { sh.mode = 'infinite'; sh.components.forEach((c: any) => { c.x *= 2; c.y *= 2; }); sh.junctions.forEach((j: any) => { j.x *= 2; j.y *= 2; }); sh.pipes.forEach((pp: any) => { if (pp.pts) pp.pts = pp.pts.map((q: number[]) => [q[0] * 2, q[1] * 2]); }); return sh; };
const rigW = (sid: string, type: string) => { const r = rig(sid, type); wide(r.sh); return r; };
const rig = (sid: string, type: string) => { const p: any = sampleProject(sid); const sh: Sheet = Object.values(p.circuits).find((s: any) => s.type === type) as any; return { p, sh }; };
// a part dropped into a return line is reported by HYDRA's own rule check unless it is a filter or cooler (that rule is left as it is)
// so is a part put between a pump and its relief valve (true: the relief then no longer protects the pump; the app says so when it happens)
// a directional valve leaves its other ports (B, T …) open for the user to draw: that warning is expected
const issues = (sh: Sheet, through = false) => ruleCheck(sh).filter(i => (i.level === 'err' || i.level === 'warn') && !/not led to a tank|no pressure-relief valve/.test(i.text) && !(through && /open port/.test(i.text))).length;
const ortho = (pts: number[][]) => pts.every((q, i) => !i || Math.abs(q[0] - pts[i - 1][0]) < 1e-6 || Math.abs(q[1] - pts[i - 1][1]) < 1e-6);
let n = 0;
function drop(p: any, sh: Sheet, ref: string, slot: IL.Slot) {
  const c: any = { id: 'cT' + (n++), ref, tag: nextTag(allTags(p), sh.circuitNo || 1, geomOf(ref).letter), x: slot.x, y: slot.y, rot: slot.rot, mirror: false, values: { ...defaults(geomOf(ref)) } };
  sh.components.push(c); const ok = IL.connectAtSlot(sh, c, slot); return { c, ok };
}
// the line ends sit on the part's ports, every line stays orthogonal, each port has exactly one line
function geomOk(sh: Sheet, c: any, label: string) {
  const g = geomOf(c.ref); let ok = true; const f: any = IL.fitOf(c.ref, sh.type); const open = new Set((f?.open || []).map((q: any) => q.key));
  g.ports.filter(pt => pt.domain !== 'electrical').forEach(pt => { /* 0.8: a valve's solenoid terminals are wired, never on a line */ const w = xfPoint(c, pt.x, pt.y); const ends = sh.pipes.flatMap(pp => [['a', pp], ['b', pp]] as any[]).filter(([k, pp]) => pp[k] && pp[k].c === c.id && pp[k].p === pt.key);
    const want = open.has(pt.key) ? 0 : 1; ok = check(ends.length === want, `${label}: port ${pt.name} has ${ends.length} lines`) && ok;
    ends.forEach(([k, pp]) => { const q = livePts(sh, pp); const e = k === 'a' ? q[0] : q[q.length - 1]; ok = check(Math.hypot(e[0] - w[0], e[1] - w[1]) < 0.01, `${label}: line end off port ${pt.name}`) && ok; }); });
  sh.pipes.forEach(pp => { ok = check(ortho(livePts(sh, pp)), `${label}: a line is no longer orthogonal`) && ok; });
  return ok;
}
const finite = (s: any) => [...s.p].every((x: number) => isFinite(x));
// hydra-core owns the cylinder position, so the cylinder starts mid-stroke through its startFrac value
const cylDx = (p: any, sh: Sheet, box: number, T = 1.2) => { for (const c of sh.components as any[]) { const g: any = geomOf(c.ref); if (g && (g.cls === 'cylinder' || g.cls === 'rotary')) c.values = { ...(c.values || {}), startFrac: 0.5 }; }
  const s = new Sim(p, sh.id, { beta: 1.4e9, rho: 870 }); const act = s.els.find((e: any) => e.kind === 'actuator') as any; const v = s.els.find((e: any) => e.kind === 'valve' && /v_43/.test(simId(e.el?.g))) as any;
  const x0 = act.state.x; v.command(box, s); s.run(T, 1e9); const r = { dx: +((act.state.x - x0) * 1000).toFixed(1), fin: finite(s), maxP: Math.max(...[...s.p]) / 1e5 }; s.destroy(); return r; };
export async function run(api: any, ctx: { appDir: string }) {
  await loadAppCore(ctx.appDir);
  primeValves(api); await initPacks(); const out: any = {};
  // ---------- which parts fit a line ----------
  const refs = [...STD.map((x: any) => 'std:' + x.id), ...STD_VALVES.map((x: any) => 'std:' + x.id), ...packItems.value.map((x: any) => 'std:' + x.id)];
  const cls: Record<string, string[]> = { inline: [], tee: [], none: [], through: [] };
  refs.forEach(r => { const g = geomOf(r); const t = g.domain === 'pneumatic' ? 'pneumatic' : 'hydraulic'; const f = IL.fitOf(r, t); cls[f ? f.mode : 'none'].push(r); if (f && f.open) cls.through.push(r); });
  out.fit = { inline: cls.inline.filter(x => !cls.through.includes(x)).length, through: cls.through.length, tee: cls.tee.filter(x => !cls.through.includes(x)).length, none: cls.none.length };
  const dirValves = refs.filter(r => { const g: any = geomOf(r); return g.ready && (g.valve || g.cls === 'valve'); });
  out.dirValves = { all: dirValves.length, fit: dirValves.filter(r => cls.inline.includes(r)).length, notFit: dirValves.filter(r => !cls.inline.includes(r)).slice(0, 12) };
  { const f43: any = IL.fitOf('std:v_43_closed', 'hydraulic'); check(f43?.up.name === 'P' && f43?.down.name === 'A' && f43.open.map((q: any) => q.name).sort().join() === 'B,T', '4/3 valve should go in P → A with B and T open: ' + JSON.stringify(f43 && [f43.up.name, f43.down.name]));
    const f52: any = IL.fitOf('std:v_p52', 'pneumatic'); check(f52?.up.name === '1' && f52?.down.name === '4', '5/2 valve should go in 1 → 4');
    const f32: any = IL.fitOf('std:v_32', 'hydraulic'); check(f32?.up.name === 'P' && f32?.down.name === 'A', '3/2 valve should go in P → A'); }
  ['std:h_check', 'std:h_throttle', 'std:h_oneway', 'std:h_filter', 'std:h_shutoff', 'std:p_oneway'].forEach(r => check(cls.inline.includes(r), `${r} should fit in line`));
  ['std:h_gauge', 'std:h_pswitch', 'std:h_accu'].forEach(r => check(cls.tee.includes(r), `${r} should tee off a line`));
  // 0.8 (Jigs: "some components cant be place on line, like motors"): every part with fluid ports goes on a line
  { const fpm = (IL.fitOf('std:h_pump_fixed', 'hydraulic') as any); check(fpm?.mode === 'inline' && fpm.up.name === 'S' && fpm.down.name === 'P', 'pump should go in S → P: ' + JSON.stringify(fpm && fpm.mode));
    const fm = (IL.fitOf('std:h_motor_drain', 'hydraulic') as any); check(fm?.mode === 'inline' && fm.up.name === 'A' && fm.down.name === 'B' && fm.open?.map((q: any) => q.name).join() === 'L', 'case-drain motor should go in A → B with L open');
    const fc = (IL.fitOf('std:h_cyl_double', 'hydraulic') as any); check(fc?.mode === 'tee' && fc.port.name === 'A', 'cylinder should tee off a line by A');
    const fluidNoFit = refs.filter(r => { const g: any = geomOf(r); if (!g.ready || g.domain === 'electrical' || /^e_|^el_/.test(String(g.item?.simAs || g.item?.id || ''))) return false; const t = g.domain === 'pneumatic' ? 'pneumatic' : 'hydraulic';
      return g.ports.some((q: any) => q.domain !== 'electrical') && !IL.fitOf(r, t) && !['drive', 'missing', 'connector'].includes(g.cls); });
    out.fluidNoFit = fluidNoFit; check(!fluidNoFit.length, `${fluidNoFit.length} parts with fluid ports do not go on a line: ${fluidNoFit.slice(0, 8).join(', ')}`); }
  ['std:v_43_closed', 'std:v_32', 'std:v_p52', 'std:v_p32_pushpull'].forEach(r => check(cls.through.includes(r), `${r} should snap into a line`));
  check(IL.fitOf('std:h_check', 'electric') === null, 'electric sheets must not snap parts to lines');
  const chk = IL.fitOf('std:h_check', 'hydraulic') as any; check(chk?.up.name === '1' && chk?.down.name === '2', 'check valve inlet should be port 1');

  // ---------- every fitting part, dropped on every line it fits on the basic circuits ----------
  const sweep = (sid: string, type: string) => { let drops = 0, bad = 0, simBad = 0; const per: string[] = [];
    for (const r of [...cls.inline, ...cls.tee].filter(x => !cls.through.includes(x))) { const { p, sh } = rig(sid, type); if (!IL.fitOf(r, type)) continue; const slots = IL.slotsFor(sh, r, sh.grid || 5); if (!slots.length) { per.push(r + ':0'); continue; }
      for (let k = 0; k < slots.length; k++) { const { p: p2, sh: sh2 } = rig(sid, type); const s = IL.slotsFor(sh2, r, sh2.grid || 5)[k]; if (!check(s, `${sid} ${r}: slots differ between two copies`)) continue; const th = cls.through.includes(r); const before = issues(sh2, th), pipes = sh2.pipes.length;
        const { c, ok } = drop(p2, sh2, r, s); drops++; const label = `${sid} ${r} on ${s.pipe}#${s.seg}`;
        let good = check(ok, label + ': not joined') && geomOk(sh2, c, label);
        good = check(sh2.pipes.length === pipes + (s.mode === 'inline' ? 1 : 2), label + ': wrong number of lines') && good;
        const after = issues(sh2, th); good = check(after <= before, `${label}: rule check got worse (${before} → ${after}) ${ruleCheck(sh2).filter(i => i.level !== 'ok' && i.level !== 'info').map(i => i.text).slice(0, 2).join(' | ')}`) && good;
        if (!good) bad++;
        if (drops % 7 === 0 || r === 'std:h_check' || r === 'std:p_oneway') { try { const sim = new Sim(p2, sh2.id, { beta: 1.4e9, rho: 870 }); sim.run(0.3, 1e9); if (!check(finite(sim), label + ': simulation not finite')) simBad++; sim.destroy(); } catch (e: any) { simBad++; check(false, label + ': simulation threw ' + e.message); } }
      } }
    return { drops, bad, simBad, noSlot: per.length }; };
  // directional valves need more room than the tight samples have: on them they find no slot (the canvas says so); on the wide copies they go in
  const sweepT = (sid: string, type: string) => { let drops = 0, bad = 0, simBad = 0, noSlot = 0;
    for (const r of cls.through) { if (!IL.fitOf(r, type)) continue; const slots = IL.slotsFor(rigW(sid, type).sh, r, 5); if (!slots.length) { noSlot++; continue; }
      for (let k = 0; k < slots.length; k += Math.max(1, Math.floor(slots.length / 3))) { const { p: p2, sh: sh2 } = rigW(sid, type); const s = IL.slotsFor(sh2, r, 5)[k]; if (!check(s, `${sid} ${r}: slots differ`)) continue;
        const before = issues(sh2, true), pipes = sh2.pipes.length; const { c, ok } = drop(p2, sh2, r, s); drops++; const label = `${sid} wide ${r} on ${s.pipe}#${s.seg}`;
        let good = check(ok, label + ': not joined') && geomOk(sh2, c, label); good = check(sh2.pipes.length === pipes + (s.mode === 'inline' ? 1 : 2), label + ': wrong number of lines') && good;
        const after = issues(sh2, true); good = check(after <= before, `${label}: rule check got worse (${before} → ${after}) ${ruleCheck(sh2).filter(i => i.level !== 'ok' && i.level !== 'info').map(i => i.text).slice(0, 2).join(' | ')}`) && good;
        if (!good) bad++;
        if (drops % 9 === 0) { try { const sim = new Sim(p2, sh2.id, { beta: 1.4e9, rho: 870 }); sim.run(0.3, 1e9); if (!check(finite(sim), label + ': simulation not finite')) simBad++; sim.destroy(); } catch (e: any) { simBad++; check(false, label + ': simulation threw ' + e.message); } } } }
    return { drops, bad, simBad, noSlot }; };
  out.sweepValvesHyd = sweepT('s_basic_cyl', 'hydraulic'); out.sweepValvesPneu = sweepT('s_pneu_recip', 'pneumatic');
  check(out.sweepValvesHyd.drops > 100 && out.sweepValvesPneu.drops > 20, 'too few directional valve drops: ' + JSON.stringify([out.sweepValvesHyd, out.sweepValvesPneu]));
  out.sweepHyd = sweep('s_basic_cyl', 'hydraulic'); out.sweepMeterOut = sweep('s_meter_out', 'hydraulic'); out.sweepPneu = sweep('s_pneu_recip', 'pneumatic');
  check(out.sweepHyd.drops > 50, 'too few drops tried on the basic circuit');

  // ---------- flow direction: a check valve in the pump line ----------
  { const { p, sh } = rig('s_basic_cyl', 'hydraulic'); const b0 = cylDx(p, sh, 0), b2 = cylDx(p, sh, 2); const ext = b0.dx > b2.dx ? 0 : 2; out.base = { b0, b2 };
    const vv = sh.components.find(c => /v_43/.test(c.ref))!; const line = sh.pipes.find(pp => [pp.a, pp.b].some((e: any) => e && e.c === vv.id && e.p === 'P'))!;
    const s = IL.slotsFor(sh, 'std:h_check', sh.grid || 5).find(q => q.pipe === line.id);
    if (check(s, 'no slot on the valve supply line for a check valve')) {
      out.pumpLineUpSide = s!.upSide; const { c } = drop(p, sh, 'std:h_check', s!); const r1 = cylDx(p, sh, ext); out.withCheck = r1;
      check(r1.dx > Math.abs((ext ? b2 : b0).dx) * 0.6, `check valve placed against the flow: cylinder moved ${r1.dx} mm (without it ${(ext ? b2 : b0).dx})`);
      const pts0 = sh.pipes.map(pp => JSON.stringify(livePts(sh, pp))).join();
      IL.reverseInLine(sh, c); const r2 = cylDx(p, sh, ext); out.reversed = r2; check(Math.abs(r2.dx) < 2, `turned-round check valve should block: cylinder moved ${r2.dx} mm`);
      check(geomOk(sh, c, 'reversed check'), 'reversed check valve lost its lines');
      IL.reverseInLine(sh, c); const pts1 = sh.pipes.map(pp => JSON.stringify(livePts(sh, pp))).join(); check(pts0 === pts1, 'turning round twice changed the lines');
    } }
  // ---------- a gauge teed off the pump line reads the pump pressure ----------
  { const { p, sh } = rig('s_basic_cyl', 'hydraulic'); const pump = sh.components.find(c => c.ref === 'std:h_pump_fixed')!; const line = sh.pipes.find(pp => [pp.a, pp.b].some((e: any) => e && e.c === pump.id && e.p === 'P'))!;
    const s = IL.slotsFor(sh, 'std:h_gauge', sh.grid || 5).find(q => q.pipe === line.id);
    if (check(s, 'no slot on the pump line for a gauge')) { const { c } = drop(p, sh, 'std:h_gauge', s!); const nets = netsOf(sh); const gn = nets.find(nn => nn.ports.some(q => q.c === c.id)); out.gaugeNetHasPump = !!gn?.ports.some(q => q.c === pump.id && q.p === 'P'); check(out.gaugeNetHasPump, 'gauge is not on the pump line'); } }

  // ---------- a 4/3 valve dropped into the pump line: P on the pump side, A on the far side, B and T open ----------
  { const { p, sh } = rigW('s_basic_cyl', 'hydraulic'); const pump = sh.components.find(c => c.ref === 'std:h_pump_fixed')!; const vv = sh.components.find(c => /v_43/.test(c.ref))!;
    const line = sh.pipes.find(pp => [pp.a, pp.b].some((e: any) => e && e.c === vv.id && e.p === 'P'))!;
    const ss = IL.slotsFor(sh, 'std:v_43_closed', sh.grid || 5).filter(q => q.pipe === line.id || netsOf(sh).find(nn => nn.ports.some(q2 => q2.c === pump.id && q2.p === 'P'))?.ports.length);
    const s = IL.slotsFor(sh, 'std:v_43_closed', sh.grid || 5).find(q => { const pp = sh.pipes.find(x => x.id === q.pipe)!; const nets = netsOf(sh); const n = nets.find(nn => nn.ports.some(q2 => q2.c === pump.id && q2.p === 'P')); return n && [pp.a, pp.b].some((e: any) => e && (('c' in e && n.ports.some(q2 => q2.c === e.c && q2.p === e.p)) || ('j' in e && n.nodes.some(k => k.includes(e.j))))); });
    out.dcvSlots = ss.length;
    if (check(s, 'no slot on the pump line for a 4/3 valve')) { const { c, ok } = drop(p, sh, 'std:v_43_closed', s!); check(ok && geomOk(sh, c, '4/3 in pump line'), '4/3 valve not joined');
      const nets = netsOf(sh); const netOf = (cid: string, port: string) => nets.find(nn => nn.ports.some(q => q.c === cid && q.p === port));
      const pn = netOf(c.id, 'P'), an = netOf(c.id, 'A');
      out.dcv = { pOnPumpSide: !!pn?.ports.some(q => q.c === pump.id && q.p === 'P'), aOnFarSide: !!an && !an.ports.some(q => q.c === pump.id), bOpen: !netOf(c.id, 'B'), tOpen: !netOf(c.id, 'T') };
      check(out.dcv.pOnPumpSide && out.dcv.aOnFarSide && out.dcv.bOpen && out.dcv.tOpen, '4/3 valve ports wrong: ' + JSON.stringify(out.dcv));
      check(!IL.canReverse(sh, c), 'a directional valve should not offer turn round in line');
      try { const sim = new Sim(p, sh.id, { beta: 1.4e9, rho: 870 }); sim.run(0.3, 1e9); out.dcv.simFinite = finite(sim); sim.destroy(); check(out.dcv.simFinite, '4/3 valve in pump line: simulation not finite'); } catch (e: any) { check(false, '4/3 in pump line: simulation threw ' + e.message); } } }
  // a 3/2 and a 5/2 valve: their work port sits beside the inlet's axis, so the line jogs out of it and back
  for (const [sid, type, r] of [['s_basic_cyl', 'hydraulic', 'std:v_32'], ['s_pneu_recip', 'pneumatic', 'std:v_p52']] as const) {
    const { p, sh } = rigW(sid, type); const s = IL.slotsFor(sh, r, sh.grid || 5)[0];
    if (check(s, `no slot for ${r}`)) { const { c, ok } = drop(p, sh, r, s); const good = ok && geomOk(sh, c, r + ' jog'); check(good, r + ': not joined with a jog');
      const pp = sh.pipes.filter(x => [x.a, x.b].some((e: any) => e && e.c === c.id)); (out.jog ||= {})[r] = { lines: pp.length, bends: pp.map(x => livePts(sh, x).length - 2) }; } }

  // ---------- through the store: one undo step, move an unconnected part onto a line ----------
  { const { p, sh } = rig('s_basic_cyl', 'hydraulic'); S.project.value = p; const sid = sh.id; const cur = () => S.project.value!.circuits[sid] as Sheet;
    const s = IL.slotsFor(cur(), 'std:h_throttle', cur().grid || 5)[0]; const nc = cur().components.length, np = cur().pipes.length;
    const id = st.addPart(sid, 'std:h_throttle', 0, 0, 0, false, s)!; check(cur().components.length === nc + 1 && cur().pipes.length === np + 1, 'store drop: wrong counts');
    check(geomOk(cur(), cur().components.find(c => c.id === id), 'store drop'), 'store drop: lines not on ports');
    S.undo(); check(cur().components.length === nc && cur().pipes.length === np, 'undo did not take the drop back in one step'); S.redo(); check(cur().pipes.length === np + 1, 'redo failed');
    const id2 = st.addPart(sid, 'std:h_filter', 600, 600)!; check(IL.unconnected(cur(), id2), 'new part should have no lines');
    const s2 = IL.slotsFor(cur(), 'std:h_filter', cur().grid || 5, id2)[0]; if (check(s2, 'no slot to move the filter onto')) { st.moveOntoLine(sid, id2, s2); check(!IL.unconnected(cur(), id2) && geomOk(cur(), cur().components.find(c => c.id === id2), 'move onto line'), 'moving onto a line did not join it'); }
    const cc = cur().components.find(c => c.id === id2)!; check(IL.canReverse(cur(), cc), 'in-line filter should offer turn round'); st.reverseInLine(sid, id2); check(geomOk(cur(), cur().components.find(c => c.id === id2), 'store reverse'), 'store reverse broke lines'); }

  const kinds: Record<string, number> = {}; fails.forEach(f => { const k = f.replace(/^s_\w+ \S+ on \S+: /, '').replace(/[\d.]+/g, '#').slice(0, 80); kinds[k] = (kinds[k] || 0) + 1; }); out.failKinds = kinds;

  // ---------- the canvas: rings show while placing, the part snaps and the note names the line; a click places it ----------
  { const { p, sh } = rig('s_basic_cyl', 'hydraulic'); S.project.value = p; const sid = sh.id; const cur = () => S.project.value!.circuits[sid] as Sheet;
    const nd: any = Object.values(p.nodes).find((x: any) => x.type === 'sheet' && x.id === sid) || Object.values(p.nodes).find((x: any) => x.type === 'sheet' && x.sheetType === 'hydraulic');
    (window as any).Element.prototype.setPointerCapture = function () {}; (window as any).Element.prototype.releasePointerCapture = function () {}; (window as any).Element.prototype.hasPointerCapture = function () { return false; };
    const root = document.createElement('div'); document.body.appendChild(root); const tick = () => new Promise(r => setTimeout(r, 40)); let err = '';
    const errs: string[] = []; const oe = console.error; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ')); };
    try { render(h(HydDesigner, { tab: { id: 't1', title: 'x', kind: 'designer', nodeId: nd.id } as any }), root); await tick(); await tick(); } catch (e: any) { err = e.stack || e.message; }
    check(!err, 'designer did not render: ' + err.slice(0, 200));
    const svg = root.querySelector('.dcanvas svg') as SVGSVGElement | null;
    if (check(svg, 'no canvas')) {
      st.placing.value = { ref: 'std:h_check', rot: 0, mirror: false }; st.tool.value = 'place'; await tick();
      const slot = IL.slotsFor(cur(), 'std:h_check', cur().grid || 5).find(q => q.mode === 'inline')!; const v = st.views.get(sid) || { z: 2, px: 20, py: 20 };
      const at = (wx: number, wy: number) => ({ clientX: wx * v.z + v.px, clientY: wy * v.z + v.py, bubbles: true, button: 0 });
      svg!.dispatchEvent(new window.MouseEvent('pointermove', at(slot.mark[0] + 1, slot.mark[1] + 1))); await tick();
      const rings = root.querySelectorAll('.dslot').length; const txt = svg!.textContent || '';
      out.canvas = { rings, snapped: st.lineSnap.value, note: (txt.match(/\d+V\d+ into [^·]*/) || [''])[0] };
      check(st.lineSnap.value, 'canvas: part did not snap to the line'); check(/into (working line|return line|pressure line)/.test(txt) || /into /.test(txt), 'canvas: no note naming the line');
      const np = cur().pipes.length; svg!.dispatchEvent(new window.MouseEvent('pointerdown', at(slot.mark[0] + 1, slot.mark[1] + 1))); await tick();
      check(cur().pipes.length === np + 1, 'canvas: click did not put the part in the line'); out.canvas.placed = cur().pipes.length - np;
      // R while on a line turns the flow round before placing
      st.placing.value = { ref: 'std:h_filter', rot: 0, mirror: false }; st.tool.value = 'place'; await tick();
      const sl2 = IL.slotsFor(cur(), 'std:h_filter', cur().grid || 5)[0]; if (sl2) { svg!.dispatchEvent(new window.MouseEvent('pointermove', at(sl2.mark[0], sl2.mark[1]))); await tick(); const before = (svg!.textContent || '').match(/into [^·]*/)?.[0]; st.lineFlip.value = true; await tick(); const after = (svg!.textContent || '').match(/into [^·]*/)?.[0]; out.canvas.flip = [before, after]; check(before && after && before !== after, 'canvas: R did not turn the flow round'); }
      st.tool.value = 'select'; st.placing.value = null; await tick();
      // drag from the Parts panel: a gauge snaps to a tee on the line under the pointer and is joined on drop
      const sl3 = IL.slotsFor(cur(), 'std:h_gauge', cur().grid || 5)[0];
      if (check(sl3, 'canvas: no tee slot for a gauge')) {
        const dev = (type: string) => { const ev: any = new window.MouseEvent(type, { ...at(sl3.mark[0], sl3.mark[1]), cancelable: true }); Object.defineProperty(ev, 'dataTransfer', { value: { dropEffect: '' } }); return ev; };
        st.dragPart.ref = 'std:h_gauge'; svg!.dispatchEvent(dev('dragover')); await tick();
        const snapped = st.lineSnap.value; const np = cur().pipes.length, nj = cur().junctions.length;
        svg!.dispatchEvent(dev('drop')); await tick();
        out.canvas.dragTee = { snapped, pipes: cur().pipes.length - np, junctions: cur().junctions.length - nj };
        check(snapped && cur().pipes.length === np + 2 && cur().junctions.length === nj + 1, 'canvas: drag-and-drop gauge did not tee into the line ' + JSON.stringify(out.canvas.dragTee)); }
      // drag a 4/3 directional valve over a short line of the tight sample: the canvas says there is no room, a drop places it unjoined
      { const pl = cur().pipes.find(pp => pp.kind === 'work' && livePts(cur(), pp).length === 2)!; const q = livePts(cur(), pl); const mid = [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2];
        const dev = (type: string) => { const ev: any = new window.MouseEvent(type, { ...at(mid[0], mid[1]), cancelable: true }); Object.defineProperty(ev, 'dataTransfer', { value: { dropEffect: '' } }); return ev; };
        st.dragPart.ref = 'std:v_43_closed'; svg!.dispatchEvent(dev('dragover')); await tick(); const txt = svg!.textContent || '';
        out.canvas.noRoom = { snapped: st.lineSnap.value, note: (txt.match(/No room for [^·]*/) || [''])[0] };
        check(!st.lineSnap.value && /No room for \d+V\d+/.test(txt), 'canvas: no "no room" note for a valve on a short line ' + JSON.stringify(out.canvas.noRoom));
        svg!.dispatchEvent(dev('dragleave')); st.dragPart.ref = ''; await tick(); }
      // the same circuit drawn wider: the 4/3 valve snaps and goes into the line
      { const q = clone(S.project.value); wide(q.circuits[sid]); S.project.value = q; await tick(); await tick();
        const sl4 = IL.slotsFor(cur(), 'std:v_43_closed', cur().grid || 5)[0];
        if (check(sl4, 'canvas: no slot for a 4/3 valve on the wide circuit')) {
          const dev = (type: string) => { const ev: any = new window.MouseEvent(type, { ...at(sl4.mark[0], sl4.mark[1]), cancelable: true }); Object.defineProperty(ev, 'dataTransfer', { value: { dropEffect: '' } }); return ev; };
          st.dragPart.ref = 'std:v_43_closed'; svg!.dispatchEvent(dev('dragover')); await tick(); const rings = root.querySelectorAll('.dslot').length;
          const snapped = st.lineSnap.value; const note = ((svg!.textContent || '').match(/\d+V\d+ into [^·]*/) || [''])[0]; const np = cur().pipes.length, nc = cur().components.length;
          svg!.dispatchEvent(dev('drop')); await tick();
          const nv = cur().components[cur().components.length - 1]; const pc = (k: string) => cur().pipes.filter(pp => [pp.a, pp.b].some((e: any) => e && e.c === nv.id && geomOf(nv.ref).ports.find(x => x.key === e.p)?.name === k)).length;
          out.canvas.dragValve = { rings, snapped, note, pipes: cur().pipes.length - np, parts: cur().components.length - nc, P: pc('P'), A: pc('A'), B: pc('B'), T: pc('T') };
          check(snapped && cur().pipes.length === np + 1 && cur().components.length === nc + 1 && pc('P') === 1 && pc('A') === 1 && pc('B') === 0, 'canvas: drag-and-drop 4/3 valve did not go into the line ' + JSON.stringify(out.canvas.dragValve)); } }
    }
    render(null, root); console.error = oe; out.canvasErrors = errs.slice(0, 5); check(!errs.some(e => /Error/.test(e)), 'console errors: ' + errs.slice(0, 2).join(' | ')); }
  out.failures = fails.slice(0, 40); out.failCount = fails.length; out.failed = fails.length > 0;
  out.summary = { failures: fails.length, fit: out.fit, dirValves: out.dirValves, sweepValvesHyd: out.sweepValvesHyd, sweepValvesPneu: out.sweepValvesPneu, dcvSlots: out.dcvSlots, dcv: out.dcv, jog: out.jog, sweepHyd: out.sweepHyd, sweepMeterOut: out.sweepMeterOut, sweepPneu: out.sweepPneu, base: out.base, withCheck: out.withCheck, reversed: out.reversed, canvas: out.canvas, first: fails.slice(0, 6), kinds };
  return out;
}
