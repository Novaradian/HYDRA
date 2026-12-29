// 0.8 (Dec 28, "motor start is in another sheet … add electric circuit right beside hydraulic one"): electric parts on the
// same sheet as the hydraulic circuit, and a motor started without any electric sheet. Presses Simulate the app's way.
//  X1 hydraulic sheet with its motor and no electric sheet: Simulate starts the motor, the pump gives flow; clicking the
//     motor stops it (0 L/min) and starts it again
//  X2 one mixed sheet: start / stop buttons, contactor 1K1, motor 1M1 terminals and the valve's solenoid terminals wired on
//     the hydraulic sheet: no flow before Start; clicking the motor presses Start (seal-in) → rated flow; holding the
//     solenoid button moves the cylinder; clicking the motor again presses Stop → no flow
//  X3 the same circuit split over two sheets (tags): Start on the electric sheet runs the pump, the coil tagged 1Y1 moves the cylinder
//  X4 an old project with its electric sheet opens unchanged and runs as before (motor started by its circuit)
//  X5 a fluid line cannot end on an electric terminal, a wire cannot end on a fluid port; a wire to a terminal is drawn
//  X6 rule check of a mixed sheet: no "place it on an electric sheet" warnings; the electric side is checked
//  X7 a PLC program runs the PLC inputs / outputs drawn on the mixed sheet: Extend button → I0.0 → program → Q0.0 → coil 1Y1 → cylinder
import * as S from '@app/store';
import * as Sim from '@app/designer/sim';
import * as st from '@app/designer/state';
import { useCore } from '@app/engine/coresim';
import '@app/elec/esim';
import * as EM from '@app/elec/esim';
import * as E from '@app/designer/elec';
import * as MS from '@app/designer/motorstart';
import { geomOf, portWorld } from '@app/designer/geom';
import { ruleCheck } from '@app/designer/model';
import { sampleProject, toZip, fromZip } from '@app/project';
import { uid } from '@app/util';
import * as PL from '@app/plc/state';
import { mkNode } from '@app/store';
import { primeValves } from '../node/compare';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
export async function run(api: any, { appDir }: any) {
  primeValves(api);
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {};
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const R: any[] = []; const check = (name: string, ok: any, info: any = '') => { R.push({ name, ok: !!ok, info: JSON.stringify(info).slice(0, 700) }); return !!ok; };
  const base = S.settings.value; S.settings.value = { ...base, elecSolver: true, solver: { ...base.solver } } as any;
  const hyd = (p: any) => Object.values(p.circuits).find((c: any) => c.type === 'hydraulic') as any;
  const elc = (p: any) => Object.values(p.circuits).find((c: any) => c.type === 'electric') as any;
  const dropSheet = (p: any, id: string) => { delete p.circuits[id]; Object.values(p.nodes).forEach((x: any) => { x.children = (x.children || []).filter((c: string) => c !== id); }); delete p.nodes[id]; };
  const comp = (sh: any, tag: string, ref?: RegExp) => sh.components.find((c: any) => c.tag === tag && (!ref || ref.test(c.ref)));
  const step = (sec: number) => { const s: any = Sim.SIM; const n = Math.round(sec / 0.02); for (let i = 0; i < n; i++) { (Sim as any).drivesTick?.(0.02); s.run(0.02, 1e9); } };
  const pumpQ = () => { const s: any = Sim.SIM; const e = s?.els.find((x: any) => x.kind === 'pump'); return e ? +((e.read?.(s)?.val ?? 0) * 60000).toFixed(2) : null; };
  const cylX = () => { const s: any = Sim.SIM; const a = s?.els.find((x: any) => x.kind === 'actuator'); return a ? +(a.state.x * 1000).toFixed(1) : null; };
  const start = (p: any, sheet: string) => { S.project.value = p; Sim.simStop(); S.notes.value = []; return Sim.simStartSheet(sheet); };
  const L = () => (EM as any).ELEC as EM.ElecLink | null;
  // a wire between two pins (component id + port key), drawn as an L
  const pinAt = (sh: any, c: any, key: string) => { const q = geomOf(c.ref).ports.find(x => x.key === key)!; const w = portWorld(c, q); return [w.x, w.y]; };
  const wire = (sh: any, a: [any, string], b: [any, string], kind = 'wire') => { const A = pinAt(sh, a[0], a[1]), B = pinAt(sh, b[0], b[1]); sh.pipes.push({ id: uid('p'), kind, a: { c: a[0].id, p: a[1] }, b: { c: b[0].id, p: b[1] }, pts: [A, [B[0], A[1]], B] }); };
  const part = (sh: any, ref: string, tag: string, x: number, y: number, values: any = {}) => { const c = { id: uid('c'), ref, tag, x, y, rot: 0, values }; sh.components.push(c); return c; };
  // a button that energises the valve's solenoid a: +24V → 1S5 → (target a) … (target b) → 0V
  const solRung = (sh: any, x: number, y: number, a: [any, string], b: [any, string], tagPb = '1S5') => {
    const lp = part(sh, 'std:e_label', '+24V', x, y), pb = part(sh, 'std:e_pb_no', tagPb, x + 20, y + 30, { func: 'Extend' }), l0 = part(sh, 'std:e_label', '0V', x + 60, y + 80);
    const pbTop = geomOf(pb.ref).ports[0].key, pbBot = geomOf(pb.ref).ports[1].key; const lk = geomOf(lp.ref).ports[0].key;
    wire(sh, [lp, lk], [pb, pbTop]); wire(sh, [pb, pbBot], a); wire(sh, b, [l0, lk]); return pb; };

  // ---------- X1: no electric sheet ----------
  { const p = sampleProject('s_basic_cyl'); dropSheet(p, elc(p).id); const h = hyd(p); const m = comp(h, '1M1');
    start(p, h.id); step(1.0); const on = pumpQ(); const st0 = MS.motorState(m);
    const msg1 = MS.motorSet(m); step(1.0); const off = pumpQ(); const st1 = MS.motorState(m);
    const msg2 = MS.motorSet(m); step(1.0); const again = pumpQ();
    check('X1 hydraulic sheet, no electric sheet: Simulate starts the motor (rated flow); clicking the motor stops it (0 L/min) and starts it again',
      on! > 20 && st0?.on && st0.ctl === 'local' && off === 0 && st1 && !st1.on && again! > 20, { on, off, again, st0, st1, msg1, msg2 }); }

  // ---------- X2: one mixed sheet ----------
  let mixedP: any = null;
  { const p = sampleProject('s_basic_cyl'); const h = hyd(p), e = elc(p); const dx = 420;
    // the electric sheet's circuit moved beside the hydraulic circuit, on the hydraulic sheet; the electric sheet removed
    e.components.forEach((c: any) => { c.x += dx; h.components.push(c); }); e.junctions.forEach((j: any) => { j.x += dx; h.junctions.push(j); });
    e.pipes.forEach((w: any) => { w.pts = w.pts.map((q: number[]) => [q[0] + dx, q[1]]); h.pipes.push(w); }); (e.texts || []).forEach((t: any) => { t.x += dx; h.texts.push(t); }); dropSheet(p, e.id);
    const v = comp(h, '1V1'); const pb = solRung(h, 300, 40, [v, 'ya1'], [v, 'ya2']); mixedP = p;
    const mixed = E.hasElecContent(h); const m = comp(h, '1M1', /h_emotor/); const em = comp(h, '1M1', /e_motor3/);
    const ok0 = start(p, h.id); step(0.5); const before = pumpQ(); const inRun = !!L()?.active && !!L()?.sheets?.has(h.id); const ctl = L()?.motorCtl('1M1');
    const msg = MS.motorSet(m, true); step(1.5); const after = pumpQ(); const st1 = MS.motorState(m);
    const x0 = cylX(); L()!.operate(pb.id, true); step(2.0); const x1 = cylX(); L()!.operate(pb.id, false); const coil = L()!.partRead(v.id);
    const msg2 = MS.motorSet(m, false); step(1.5); const stopped = pumpQ();
    check('X2 mixed sheet: the hydraulic sheet holds the electric circuit (no electric sheet) and runs it in the same Simulate', mixed && ok0 && inRun && !!em, { mixed, ok0, inRun, sheets: Object.keys(p.circuits).length });
    check('X2 mixed sheet: no flow before Start; clicking the motor presses Start 1S3 (seal-in 1K1) → rated flow', before === 0 && after! > 20 && st1?.ctl === 'circuit' && ctl?.start && ctl?.coil === '1K1', { before, after, msg, ctl, st1 });
    check('X2 mixed sheet: holding 1S5 energises the valve solenoid wired on the same sheet; the cylinder moves', x1! - x0! > 20, { x0, x1, coil });
    check('X2 mixed sheet: clicking the motor again presses Stop 1S4 → 0 L/min', stopped === 0, { stopped, msg2 }); }

  // ---------- X3: the same circuit over two sheets, linked by tags ----------
  { const p = sampleProject('s_basic_cyl'); const h = hyd(p), e = elc(p);
    const sol = part(e, 'std:e_sol', '1Y1', 380, 160, { u: 24 }); const pb = solRung(e, 340, 40, [sol, geomOf(sol.ref).ports[0].key], [sol, geomOf(sol.ref).ports[1].key]);
    start(p, h.id); step(0.5); const before = pumpQ(); const s3 = L()?.b.ops.find(o => o.tag === '1S3'); if (s3) { L()!.operate(s3.comp, true); step(0.4); L()!.operate(s3.comp, false); } step(1.5); const after = pumpQ();
    const x0 = cylX(); L()!.operate(pb.id, true); step(2.0); const x1 = cylX(); L()!.operate(pb.id, false);
    check('X3 split over two sheets (tags): Start 1S3 on the electric sheet runs the pump; coil 1Y1 there moves the cylinder', before === 0 && after! > 20 && x1! - x0! > 20, { before, after, x0, x1 }); }

  // ---------- X4: an old project opens unchanged and runs as before ----------
  { const p0 = sampleProject('s_basic_cyl'); const raw = JSON.stringify(p0.circuits); const back = await fromZip(await toZip(p0)); const p = back.p;
    const same = JSON.stringify(p.circuits) === raw; const types = Object.values(p.circuits).map((c: any) => c.type).sort().join(',');
    start(p, hyd(p).id); step(0.5); const before = pumpQ(); const m = comp(hyd(p), '1M1'); MS.motorSet(m, true); step(1.5); const after = pumpQ();
    check('X4 old project with a separate electric sheet: opens unchanged; motor 1M1 waits for its circuit, a click on the motor (Start 1S3) runs the pump', same && types === 'electric,hydraulic' && before === 0 && after! > 20, { same, types, before, after }); }

  // ---------- X5: fluid lines and wires never join ----------
  { const p = JSON.parse(JSON.stringify(mixedP)); S.project.value = p; S.readOnly.value = false; S.resetHistory(); Sim.simStop(); const h = hyd(p); const v = comp(h, '1V1'); const pump = comp(h, '1P1'); const k1 = h.components.find((c: any) => /e_pb_no/.test(c.ref));
    const n0 = h.pipes.length;
    const a = st.addPipe(h.id, 'work', { c: v.id, p: 'yb1' }, { c: pump.id, p: 'P' }, [[0, 0], [10, 0]]);
    const b = st.addPipe(h.id, 'wire', { c: k1.id, p: geomOf(k1.ref).ports[0].key }, { c: v.id, p: 'P' }, [[0, 0], [10, 0]]);
    const n1 = (S.project.value!.circuits[h.id] as any).pipes.length;
    const c = st.addPipe(h.id, 'wire', { c: k1.id, p: geomOf(k1.ref).ports[0].key }, { c: v.id, p: 'yb1' }, [[0, 0], [10, 0]]);
    const n2 = (S.project.value!.circuits[h.id] as any).pipes.length;
    check('X5 a fluid line cannot end on an electric terminal, a wire cannot end on a fluid port; a wire to a solenoid terminal is drawn', !a && !b && n1 === n0 && !!c && n2 === n0 + 1, { a, b, c, n0, n1, n2 }); }

  // ---------- X6: rule check of a mixed sheet ----------
  { const h = hyd(mixedP); const fl = ruleCheck(h, mixedP); const el = E.elecRules(E.elecView(h)!, mixedP);
    const bad = fl.filter(i => /electric(al)? sheet|electrical part/.test(i.text) && i.level !== 'info' && i.level !== 'ok');
    check('X6 rule check of a mixed sheet: no "place it on an electric sheet" warnings; its electric side is checked too', !bad.length && el.length > 0 && !el.some(i => /hydraulic part/.test(i.text)), { bad: bad.map(i => i.text), el: el.map(i => i.level + ':' + i.text).slice(0, 6) }); }

  // ---------- X7: the PLC program with the I/O on the mixed sheet ----------
  { const p = JSON.parse(JSON.stringify(mixedP)); const h = hyd(p); const progs: any = Object.values(p.nodes).find((n: any) => n.type === 'programs');
    const n = mkNode('program', 'Extend', progs.id, { language: 'ST' } as any); p.nodes[n.id] = n; progs.children.push(n.id);
    p.programs[n.id] = { id: n.id, name: 'Extend', language: 'ST', code: 'PROGRAM Extend\n_1Y1 := _1S1;\n_1Y2 := _1S2;\nEND_PROGRAM' };
    S.project.value = p; Sim.simStop(); const c = PL.run(n.id, 'auto', h.id); const linked = !!PL.RT.value?.link && !!L()?.active;
    const m = comp(h, '1M1', /h_emotor/); MS.motorSet(m, true); step(1.5); const q = pumpQ();
    const s1 = comp(h, '1S1', /e_pb_no/); const x0 = cylX(); if (s1) L()!.operate(s1.id, true); step(2.0); const x1 = cylX(); if (s1) L()!.operate(s1.id, false);
    const q0 = comp(h, 'Q0.0'); const out = q0 ? L()!.partRead(q0.id) : null; PL.stop();
    check('X7 PLC program with the I/O on the mixed sheet: Extend 1S1 → I0.0 → program → Q0.0 → 1Y1 moves the cylinder', !!c?.ok && linked && q! > 20 && x1! - x0! > 20, { ok: c?.ok, issues: (c as any)?.issues?.slice(0, 3), linked, q, x0, x1, out }); }

  Sim.simStop(); S.settings.value = base;
  const failed = R.filter(x => !x.ok).length; return { summary: { checks: R.length, failed }, rows: R, failed };
}
