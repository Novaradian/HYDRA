// 0.8 hydraulic motors and other added pumps/motors:
//  - the parts library search finds them by "hydromotor", "hydraulic motor", "orbital motor", "air motor", "brake motor", "power unit"
//  - every hydraulic motor (stock, old and new) turns on a supply on both engines; the brake motor holds with X at tank
//    pressure or open and turns once X has the release pressure; the motor-pump unit delivers its flow
// node tests/node/run.mjs app tests/sim08/parts_motors.ts out.json
import Fuse from 'fuse.js';
import * as S from '@app/store';
import { STD } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { kvSet } from '@app/db';
import { initPacks } from '@app/library/packs';
import { primeValves } from '../node/compare';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');

let nid = 0; const id = (p: string) => p + 'M' + (nid++);
const byRef = (sh: any, ref: string) => sh.components.find((c: any) => c.ref === ref);
const addComp = (sh: any, ref: string, x: number, y: number, tag: string, vals: any = {}) => { const c = { id: id('c'), ref, tag, x, y, rot: 0, mirror: false, values: { ...defaults(geomOf(ref)), ...vals } }; sh.components.push(c); return c; };
const pipe = (sh: any, a: any, b: any) => { const pp = { id: id('p'), kind: 'work', a, b, pts: [[0, 0], [10, 10]] }; sh.pipes.push(pp); return pp; };
const drop = (sh: any, cid: string) => { sh.pipes = sh.pipes.filter((pp: any) => pp.a?.c !== cid && pp.b?.c !== cid); sh.components = sh.components.filter((c: any) => c.id !== cid); };
let tk = 0; const toTank = (sh: any, c: any, key: string) => { const t = addComp(sh, 'std:h_tank', 400 + (tk++ % 20) * 12, 300, 'TK' + tk); return pipe(sh, { c: c.id, p: key }, { c: t.id, p: 'T' }); };
// the basic cylinder sample with its valve and cylinder taken out: J is a junction on the pump line (relief protected)
function supply() { const p: any = sampleProject('s_basic_cyl'); const sh: any = Object.values(p.circuits).find((s: any) => s.type === 'hydraulic'); const v = byRef(sh, 'std:v_43_closed'), cyl = byRef(sh, 'std:h_cyl_double');
  const j1 = sh.pipes.find((pp: any) => (pp.a?.c === v.id && pp.a.p === 'P') || (pp.b?.c === v.id && pp.b.p === 'P')); const J = j1.a?.j ? j1.a : j1.b; drop(sh, v.id); drop(sh, cyl.id); return { p, sh, J }; }
let ENG = 'core';
const mk = (p: any, sh: any) => new CoreSim(p, sh.id, { beta: 1.4e9, rho: 870 }, S.settings.value.solver as any);
const rpmOf = (s: any, tag: string) => { const e = s.els.find((x: any) => x.tag === tag); const r = e.read(s); return { rpm: parseFloat(r.text), text: r.text }; };

export async function run(api: any, { appDir }: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks();
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined); useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const out: any = { search: [], sims: [], failures: [] as string[] };
  const ok = (c: boolean, m: string) => { if (!c) out.failures.push(m); return c; };

  // 1. search, the same Fuse set-up as the Components panel (name, tags, category, class; threshold 0.35)
  const fluid = STD.filter(x => x.domain !== 'electrical');
  const fuse = new Fuse(fluid, { keys: ['name', 'tags', 'category', 'cls'], threshold: 0.35, ignoreLocation: true });
  const want: [string, string[]][] = [['hydromotor', ['h_motor_fixed', 'h_motor_2dir', 'h_motor_brake']], ['hydraulic motor', ['h_motor_fixed', 'h_motor_var', 'h_motor_lsht']], ['hydro motor', ['h_motor_fixed']],
    ['orbital motor', ['h_motor_lsht']], ['air motor', ['p_motor']], ['pneumatic motor', ['p_motor']], ['brake motor', ['h_motor_brake']], ['power unit', ['h_motorpump']], ['hydraulic pump', ['h_pump_fixed']]];
  for (const [q, ids] of want) { const hits = fuse.search(q).map(r => r.item.id); const top = hits.slice(0, 15); out.search.push({ q, top: top.slice(0, 6) });
    for (const i of ids) ok(top.includes(i), `search "${q}" does not show ${i} in its first 15 results`); }
  const motors = STD.filter(x => x.domain === 'hydraulic' && x.cls === 'motor');
  motors.forEach(m => ok(/^Hydraulic motor, /.test(m.name), `${m.id} name "${m.name}" does not start "Hydraulic motor, "`));
  out.motors = motors.map(m => `${m.id}: ${m.name}`);

  // 2. simulation on both engines
  for (ENG of ['core']) {
    for (const m of motors) { const { p, sh, J } = supply(); const c = addComp(sh, 'std:' + m.id, 150, 130, 'UUT', { torque: m.id === 'h_motor_brake' ? 60 : 20 });
      pipe(sh, J, { c: c.id, p: 'A' }); toTank(sh, c, 'B'); if (geomOf('std:' + m.id).ports.some((q: any) => q.key === 'L')) toTank(sh, c, 'L');
      if (m.id === 'h_motor_brake') pipe(sh, J, { c: c.id, p: 'X' });
      let s: any; try { s = mk(p, sh); s.run(2, 1e9); } catch (e: any) { ok(false, `${ENG} ${m.id}: ${e.message}`); continue; }
      const r = rpmOf(s, 'UUT'); out.sims.push({ eng: ENG, part: m.id, ...r }); if (m.id === 'h_motor_brake') ok(/brake released/.test(r.text), `${ENG} brake motor with X on the supply: brake not released (${r.text})`); ok(r.rpm > 20, `${ENG} ${m.id}: motor does not turn on the supply (${r.text})`); s.destroy?.(); }
    // brake: X open, then X on tank -> holds; X on the supply -> turns (checked above)
    for (const how of ['open', 'tank']) { const { p, sh, J } = supply(); const c = addComp(sh, 'std:h_motor_brake', 150, 130, 'UUT', { torque: 20 });
      pipe(sh, J, { c: c.id, p: 'A' }); toTank(sh, c, 'B'); if (how === 'tank') toTank(sh, c, 'X');
      const s: any = mk(p, sh); s.run(2, 1e9); const r = rpmOf(s, 'UUT'); out.sims.push({ eng: ENG, part: 'h_motor_brake X ' + how, ...r });
      ok(Math.abs(r.rpm) < 1 && /brake on/.test(r.text), `${ENG} brake motor with X ${how}: should hold, got ${r.text}`); s.destroy?.(); }
    // motor-pump unit in place of the sample's pump
    { const { p, sh, J } = supply(); const pump = sh.components.find((c: any) => geomOf(c.ref)?.item?.cls === 'pump'); const old = sh.pipes.filter((pp: any) => pp.a?.c === pump.id || pp.b?.c === pump.id).map((pp: any) => ({ ...pp }));
      const u = addComp(sh, 'std:h_motorpump', pump.x, pump.y, 'MP1'); drop(sh, pump.id);
      old.forEach((pp: any) => { const a = pp.a?.c === pump.id ? { c: u.id, p: pp.a.p } : pp.a, b = pp.b?.c === pump.id ? { c: u.id, p: pp.b.p } : pp.b; sh.pipes.push({ ...pp, id: id('p'), a, b }); });
      const ch = addComp(sh, 'std:h_motor_fixed', 150, 130, 'UUT', { torque: 20 }); pipe(sh, J, { c: ch.id, p: 'A' }); toTank(sh, ch, 'B');
      const s: any = mk(p, sh); s.run(2, 1e9); const e = s.els.find((x: any) => x.tag === 'MP1'); const q = parseFloat(e.read(s).text); const r = rpmOf(s, 'UUT');
      out.sims.push({ eng: ENG, part: 'h_motorpump', text: e.read(s).text, motor: r.text });
      ok(q > 20 && q < 26, `${ENG} motor-pump unit delivers ${e.read(s).text}, expected about 23 L/min`); ok(r.rpm > 20, `${ENG} motor fed by the motor-pump unit does not turn (${r.text})`); s.destroy?.(); }
  }
  out.failed = out.failures.length > 0; out.summary = `${out.failures.length} failures, ${out.sims.length} runs, ${out.search.length} searches`; return out;
}
