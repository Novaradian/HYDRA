// Exports every fluid sample sheet and every golden circuit as hydra-core circuit JSON (no reference run), for the
// native bit-identity check: cargo run --release --example run_cases <cases.json> <out.json> (crates/hydra-sim).
// node tests/node/run.mjs app tests/engine/export_core_cases.ts <cases.json>
import { SAMPLES } from '@app/symbols';
import { sampleProject } from '@app/project';
import { exportSheet } from '@app/engine/export';
import { primeValves } from '../node/compare';
import { GOLDEN } from './golden_cases';
import { buildProject } from './golden_lib';

export async function run(api: any) {
  primeValves(api);
  const st = { beta: 1.4e9, rho: 870, pilotAuto: true, nu40: 46, temp: 40, tol: 1e-6, hmax: 1e-3 };
  const cases: any[] = [];
  for (const s of SAMPLES) {
    const p: any = sampleProject(s.id);
    Object.values(p.circuits).forEach((sh: any) => {
      if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') return;
      const c: any = { sample: s.id, sheet: sh.name, type: sh.type };
      try { c.circuit = exportSheet(p, sh.id, st).json; } catch (e: any) { c.exportError = e.message; }
      if (c.circuit) cases.push(c);
    });
  }
  for (const g of GOLDEN) { try { const { p, shId } = buildProject(g); cases.push({ sample: 'golden', sheet: g.id + ' ' + g.name, type: g.type || 'hydraulic', circuit: exportSheet(p, shId, { ...st, ...(g.settings || {}) }).json }); } catch (e: any) { /* golden built from a sample that has no fluid sheet */ } }
  return { summary: { cases: cases.length }, cases };
}
