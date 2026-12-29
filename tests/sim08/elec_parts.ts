// 0.8 audit: every electric symbol (stock IEC 60617 set) on hydra-core's electric solver. Each symbol is drawn on its
// own sheet between a +24V rail and 0V (its first two pins; mains and motor parts between L1 and N), the netlist is
// built as Simulate builds it, and the solver runs 1 s. Checked per symbol:
//  - the netlist builds and the solver runs without an error
//  - the symbol becomes an electric part in the solver, or is a wiring item (label, terminal, earth, plug) that only
//    joins wires
// node tests/node/run.mjs app tests/sim08/elec_parts.ts out.json
import { STD } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { sampleProject } from '@app/project';
import { useCore } from '@app/engine/coresim';
import { buildNet } from '@app/elec/esim';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');

const WIRING = new Set(['e_label', 'e_terminal', 'e_earth', 'e_pe', 'e_plug']);
let nid = 0; const id = (p: string) => p + 'E' + (nid++);
export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const rows: any[] = []; const fails: string[] = [];
  const ids = (Object.values(STD as any) as any[]).filter((g: any) => /^e_/.test(g.id)).map((g: any) => g.id);
  for (const sid of ids) {
    const ref = 'std:' + sid; const g: any = geomOf(ref);
    const p: any = sampleProject('s_dol'); const sh: any = Object.values(p.circuits).find((s: any) => s.type === 'electric');
    sh.components = []; sh.pipes = []; sh.junctions = []; Object.values(p.circuits).forEach((s: any) => { if (s !== sh) { s.components = []; s.pipes = []; s.junctions = []; } });
    const mains = /motor3|vfd|servo|heater|transformer|psu|isolator|mpcb|overload$/.test(sid);
    const lab = (tag: string, x: number) => { const c = { id: id('c'), ref: 'std:e_label', tag, x, y: 40, rot: 0, mirror: false, values: { ...defaults(geomOf('std:e_label')) } }; sh.components.push(c); return c; };
    const part = { id: id('c'), ref, tag: sid === 'e_label' ? '+24V' : 'UUT', x: 200, y: 120, rot: 0, mirror: false, values: { ...defaults(g) } }; sh.components.push(part);
    const hi = lab(mains ? 'L1' : '+24V', 100), lo = lab(mains ? 'N' : '0V', 300);
    const lk = geomOf('std:e_label').ports[0].key;
    const wire = (a: any, b: any) => sh.pipes.push({ id: id('w'), kind: 'wire', a, b, pts: [[0, 0], [1, 1]] });
    if (g.ports[0]) wire({ c: hi.id, p: lk }, { c: part.id, p: g.ports[0].key });
    if (g.ports[1]) wire({ c: part.id, p: g.ports[1].key }, { c: lo.id, p: lk });
    let err = '', model = false, parts = 0, issues: string[] = [];
    try {
      const b = buildNet(p); parts = b.net.parts.length; model = !!b.partOf.get(part.id)?.length; issues = b.issues.map(i => i.text);
      const el = core.elec(b.net); el.run(0.5); el.run(1); el.free();
    } catch (e: any) { err = String(e?.message || e); }
    const ok = !err && (model || WIRING.has(sid));
    rows.push({ id: sid, name: g.name, ports: g.ports.length, model, wiring: WIRING.has(sid), parts, err, issues: issues.slice(0, 3) });
    if (!ok) fails.push(`${sid} (${g.name}): ${err || 'not an electric part in the solver'}`);
  }
  return { summary: { symbols: ids.length, withModel: rows.filter(r => r.model).length, wiringOnly: rows.filter(r => !r.model && r.wiring).length, failures: fails.length }, rows, failures: fails, failed: fails.length > 0 };
}
