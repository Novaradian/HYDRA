// Field list for the spec-field network: every number field of every part (stock symbols, stock valves and the
// built-in libraries) with its quantity, default, limits, part class and domain.
// NNOUT=<dir> node tests/node/run.mjs app tests/sim08/nn_specs.ts out.json -> <dir>/spec_fields.json
import { STD, STD_VALVES } from '@app/symbols';
import { geomOf } from '@app/designer/geom';
import { fieldsFor } from '@app/designer/fields';
import { packItems, initPacks } from '@app/library/packs';
import { kvSet } from '@app/db';
import { primeValves } from '../node/compare';
const proc = (globalThis as any).process; const fs = proc.getBuiltinModule('node:fs');
export async function run(api: any) {
  primeValves(api); await kvSet('hydra.libraryPacks.v1', []); await initPacks();
  const refs = [...new Set([...[...STD, ...STD_VALVES].map((x: any) => 'std:' + x.id), ...packItems.value.map((x: any) => 'std:' + x.id)])];
  const rows: any[] = []; let parts = 0;
  for (const ref of refs) { const g: any = geomOf(ref); if (!g) continue; parts++;
    for (const f of fieldsFor(g)) { if (['select', 'text', 'table'].includes(f.qty as string) || typeof f.def !== 'number') continue;
      rows.push({ ref, cls: g.cls || '', domain: g.domain || (/^p_|v_p/.test(ref.slice(4)) ? 'pneumatic' : /^e_/.test(ref.slice(4)) ? 'electrical' : 'hydraulic'), key: f.key, label: f.label, qty: f.qty, def: f.def, min: f.min ?? null, max: f.max ?? null, unit: f.unit || '' }); } }
  fs.writeFileSync((proc.env.NNOUT || '/tmp/nn') + '/spec_fields.json', JSON.stringify(rows));
  const cls: any = {}; rows.forEach(r => cls[r.cls] = (cls[r.cls] || 0) + 1); const q: any = {}; rows.forEach(r => q[r.qty] = (q[r.qty] || 0) + 1);
  return { parts, fields: rows.length, cls, qty: q, failed: false };
}
