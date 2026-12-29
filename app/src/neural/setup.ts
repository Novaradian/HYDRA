// HYDRA 0.8 neural networks: which ones run, and hooking them onto a new simulation.
// Every network here only advises and none of them changes a pressure, position, flow or PLC value the engine computes:
//  Arrow direction (flow arrows: hide an arrow that is about to stop), Number smoothing (what the flow readouts and line
//  colours show), Value check (a note under a part's value) and PDF part finder (PDF / screenshot import).
// Dec 28: the failure early-warning network and the hydra-core step guide were removed (asked: "cance out these").
// Each kept network learns while you work (neural/learning.ts); defaults come from the held-out measurements in
// tools/neural (NN_ON in weights.ts).
import { NETS, NN_ON } from './weights';
import { lineLearnFor, specsKept, pdfCheckSheets, ensureLearned, NET_IDS, netFor } from './learning';
export type NnKey = 'flow' | 'smooth' | 'specs' | 'pdf';
export type NnSettings = Record<NnKey, boolean> & { learn: Record<NnKey, boolean>; /** Dec 28 (evening): the one switch for all learning (absent = on) */ learning: boolean };
export const NN_KEYS: NnKey[] = ['flow', 'smooth', 'specs', 'pdf'];
/** the settings the user has (Settings › Solver & fluid › Neural networks), filled with the measured defaults. Older
 *  saves may still carry health / guide flags: they are ignored. */
export function nnOf(so: any): NnSettings {
  const u = so?.nn || {}; const o: any = { learn: {}, learning: u.learning !== false };
  for (const k of NN_KEYS) { o[k] = typeof u[k] === 'boolean' ? u[k] : k === 'pdf' ? true : !!(NN_ON as any)[k]; o.learn[k] = typeof u.learn?.[k] === 'boolean' ? u.learn[k] : true; }
  return o;
}
export function nnAvailable(k: NnKey) { return k === 'pdf' ? true : !!(NETS as any)[k === 'flow' ? 'flowdir' : k]; }
/** called by simStart once the solver exists; core = hydra-core in a worker. p / sheetId: the project and sheet that
 *  runs (values kept since the last run teach the value check; imported sheets teach the PDF part finder) */
export function attachNets(sim: any, so: any, core: boolean, p?: any, sheetId?: string) {
  void core; const n = nnOf(so); void ensureLearned();
  const flow = n.flow && nnAvailable('flow'), smooth = n.smooth && nnAvailable('smooth');
  sim.nnLines = flow || smooth ? { flow, smooth, learn: lineLearnFor(flow && n.learn.flow, smooth && n.learn.smooth), stats: { hidden: 0, shown: 0, refused: 0, ms: 0 } } : null;
  if (p && sheetId) { try { if (n.specs) specsKept(p.circuits?.[sheetId]); pdfCheckSheets(p); } catch { /* advice only */ } }
}
/** total neurons (hidden + output) and nodes including inputs of the networks in this build */
export function nnSize() {
  let neurons = 0, nodes = 0;
  for (const id of NET_IDS) { const m = netFor(id); if (!m) continue; const s = m.sizes(); nodes += s[0]; for (const r of s.slice(1)) { neurons += r; nodes += r; } }
  return { neurons, nodes, nets: NET_IDS.filter(id => netFor(id)).length };
}
