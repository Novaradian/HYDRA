// 0.8 (Dec 28): how well the value check works today. Every number field of every part in the library (std parts and
// the packs): hint on the default value (should be none), on ×1000 and ÷1000 slips (should be one), and on ×2 / ×10
// (honest values a user may type: a hint there is a false alarm unless it is far outside the part's range).
// node tests/node/run.mjs app tests/sim08/nn_measure_specs.ts out.json
import { kvSet } from '@app/db';
import { initPacks, packItems } from '@app/library/packs';
import { STD, STD_VALVES } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { fieldsFor } from '@app/designer/fields';
import { primeValves } from '../node/compare';
import { specScore, domainOf } from '@app/neural/specs';
export async function run(api: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks();
  const refs = [...new Set([...[...STD, ...STD_VALVES].map((x: any) => 'std:' + x.id), ...packItems.value.map((x: any) => 'std:' + x.id)])];
  let fields = 0; const c = { def: 0, x1000: 0, d1000: 0, x2: 0, x10: 0, d10: 0 }; const defList: string[] = [];
  for (const ref of refs) { let g: any; try { g = geomOf(ref); } catch { continue; } if (!g) continue;
    for (const f of fieldsFor(g)) { if (typeof f.def !== 'number' || !(f.def > 0)) continue; const r = { qty: String(f.qty), cls: g.cls || '', domain: domainOf(ref, g), def: f.def, min: (f as any).min ?? null, max: (f as any).max ?? null };
      const s0 = specScore(r, f.def); if (s0 == null) continue; fields++; const fl = (v: number) => (specScore(r, v) ?? 1) < 0.5 ? 1 : 0;
      if (s0 < 0.5) { c.def++; if (defList.length < 20) defList.push(ref + ' ' + f.key); }
      c.x1000 += fl(f.def * 1000); c.d1000 += fl(f.def / 1000); c.x2 += fl(f.def * 2); c.x10 += fl(f.def * 10); c.d10 += fl(f.def / 10); } }
  const pc = (x: number) => +(100 * x / Math.max(1, fields)).toFixed(2);
  return { failed: false, summary: { fields, falseHintOnDefault: pc(c.def), caughtX1000: pc(c.x1000), caughtDiv1000: pc(c.d1000), hintOnX2: pc(c.x2), hintOnX10: pc(c.x10), hintOnDiv10: pc(c.d10), defList, unit: '% of fields' } };
}
