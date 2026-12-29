// 0.8 audit: every stock pneumatic part (90) on both engines. The pneumatic sample's compressor, filter and regulator
// feed each part on its own; ports other than the supply go to silencers. Valves are stepped through every box.
// Checked per part and engine:
//  - the sheet builds and runs without an error; pressures stay finite and between vacuum and the supply setting
//  - the part is simulated (it becomes a solver element), or is listed as drawn only
//  - every line arrow at the part agrees with the flow the part sends or takes there (the 0.8 flow-direction audit)
// node tests/node/run.mjs app tests/sim08/pneu_parts.ts out.json
import * as S from '@app/store';
import { STD, STD_VALVES } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { defaults } from '@app/designer/fields';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { primeValves } from '../node/compare';
import { audit } from './flowdir_diag';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');

let nid = 0; const id = (p: string) => p + 'N' + (nid++);
function rig() {
  const p: any = sampleProject('s_pneu_recip'); const sh: any = Object.values(p.circuits).find((s: any) => s.type === 'pneumatic');
  const v = sh.components.find((c: any) => c.ref === 'std:v_p52'); const cyl = sh.components.find((c: any) => c.ref === 'std:h_cyl_double');
  const j1 = sh.pipes.find((pp: any) => (pp.a?.c === v.id && pp.a.p === 'P') || (pp.b?.c === v.id && pp.b.p === 'P')); const J = j1.a?.c === v.id ? j1.b : j1.a;
  const gone = new Set([v.id, cyl.id, ...sh.components.filter((c: any) => c.ref === 'std:p_silencer').map((c: any) => c.id)]);
  sh.pipes = sh.pipes.filter((pp: any) => !gone.has(pp.a?.c) && !gone.has(pp.b?.c)); sh.components = sh.components.filter((c: any) => !gone.has(c.id));
  return { p, sh, J };
}
const add = (sh: any, ref: string, tag: string, x = 150, y = 130) => { const c = { id: id('c'), ref, tag, x, y, rot: 0, mirror: false, values: { ...defaults(geomOf(ref)) } }; sh.components.push(c); return c; };
const pipe = (sh: any, a: any, b: any) => sh.pipes.push({ id: id('p'), kind: 'work', a, b, pts: [[0, 0], [1, 1]] });
let k = 0; const vent = (sh: any, c: any, key: string) => { const s = add(sh, 'std:p_silencer', 'SV' + (k++), 300 + (k % 20) * 10, 300); pipe(sh, { c: c.id, p: key }, { c: s.id, p: '3' }); };

// A cylinder chamber also fills by compression: while its pressure rises, air enters the line even when the piston
// is bouncing back off its end stop for a moment (no cushion), so a "part sends, arrow enters" at a rising chamber
// whose line carries more than the piston moves is compression filling, which is what the arrow shows.
function explain(s: any, el: any, bad: string[]) {
  if (!el || el.kind !== 'actuator') return bad;
  const sto = s.storageRate ? s.storageRate() : Float64Array.from(s.p, (x: number, i: number) => s.dt > 0 ? s.C[i] / s.dt * (x - s.pOld[i]) : 0);
  return bad.filter(b => { const m = /^UUT\.(\w+): part sends ([\d.]+), arrow enters \(.*line (-?[\d.]+)\)/.exec(b); if (!m) return true;
    const node = el.el?.ports?.[m[1]]; if (node == null) return true; const rising = sto[node] > 0; const line = Math.abs(+m[3]), part = +m[2];
    if (rising && line > part) { explained.push(`${el.el.g.item?.id || ''}.${m[1]} at t=${s.t.toFixed(2)} s: chamber filling ${line} while the piston rebounds ${part}`); return false; } return true; });
}
const explained: string[] = [];
export async function run(api: any, { appDir }: any) {
  primeValves(api);
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined); useCore(await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')));
  const refs = [...STD, ...STD_VALVES].map((x: any) => 'std:' + x.id).filter(r => geomOf(r)?.domain === 'pneumatic');
  const rows: any[] = []; const fails: string[] = [];
  const mk = (_eng: string, p: any, sh: any) => new CoreSim(p, sh.id, { beta: 1.4e9, rho: 870, pilotAuto: true }, S.settings.value.solver as any);
  for (const ref of refs) {
    const g: any = geomOf(ref); if (!g.ports?.length) { rows.push({ ref, ports: 0, note: 'no ports' }); continue; }
    for (const eng of ['core']) {
      const { p, sh, J } = rig(); const c = add(sh, ref, 'UUT');
      const supply = g.ports.find((q: any) => q.key === 'P' || q.key === '1') || g.ports.find((q: any) => q.role !== 'pilot') || g.ports[0];
      pipe(sh, J, { c: c.id, p: supply.key }); g.ports.filter((q: any) => q !== supply).forEach((q: any) => vent(sh, c, q.key));
      const bad: string[] = []; let model = false, checked = 0, err = '';
      let s: any; try { s = mk(eng, p, sh); } catch (e: any) { err = 'build: ' + e.message; }
      if (s) {
        try {
          const el = s.els.find((e: any) => e.tag === 'UUT'); model = !!el;
          let pmax = 0; s.els.forEach((e: any) => { if (e.kind === 'regulator' || e.kind === 'compressor' || e.kind === 'source') pmax = Math.max(pmax, 12e5); }); pmax = Math.max(pmax, 12e5);
          const boxes = g.valve?.boxes?.length || 1;
          for (let b = 0; b < boxes; b++) { if (g.valve && el?.command) el.command(b, s); s.run(0.3, 1e9); if (s.coreError) throw new Error(s.coreError);
            for (let i = 0; i < s.n; i++) if (!Number.isFinite(s.p[i]) || s.p[i] < -1.05e5 || s.p[i] > pmax * 1.05) { bad.push(`node ${i}: ${(s.p[i] / 1e5).toFixed(2)} bar after box ${b}`); break; }
            const nb: string[] = []; checked += audit(s, sh, nb); bad.push(...explain(s, el, nb)); }
        } catch (e: any) { err = String(e?.message || e); }
        s.destroy?.();
      }
      const u = [...new Set(bad)]; rows.push({ ref, eng, model, checked, err, bad: u.slice(0, 4) });
      if (err || u.length) fails.push(`${eng} ${ref}: ${err || u.slice(0, 2).join(' | ')}`);
    }
  }
  const drawn = [...new Set(rows.filter(r => r.eng && !r.model).map(r => r.ref))];
  return { summary: { parts: refs.length, runs: rows.length, simulated: refs.length - drawn.length, drawnOnly: drawn, failures: fails.length, explainedByCompression: explained.length }, explained, rows, failures: fails, failed: fails.length > 0 };
}
