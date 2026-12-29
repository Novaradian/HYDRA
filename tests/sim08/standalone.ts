// 0.8: each circuit runs on its own; other sheets join only through tags (or a machine sheet's assemblies).
// Presses Simulate the way the Designer does (Sim.simStartSheet; on an older build, the old button logic) and reports
// which sheets ran, whether the electric side ran, pressure and flow.
import * as S from '@app/store';
import * as Sim from '@app/designer/sim';
import { useCore } from '@app/engine/coresim';
import { ELEC } from '@app/elec/esim';
import * as EM from '@app/elec/esim';
import * as E from '@app/designer/elec';
import { sampleProject, addSampleSheets } from '@app/project';
import { buildMachine } from '@app/machines/index';
import { primeValves } from '../node/compare';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');
export async function run(api: any, { appDir }: any) {
  primeValves(api);
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const isNew = typeof (Sim as any).simStartSheet === 'function';
  // the Simulate button: new build -> simStartSheet; older build -> its Designer logic (electric: the solenoid sheet or the first fluid sheet)
  const press = (p: any, id: string) => { if (isNew) return (Sim as any).simStartSheet(id);
    if (E.isElec(p.circuits[id])) { const fl = E.fluidSheets(p).filter((s: any) => (s.components || []).length); const sols = new Set(E.valveSolenoids(p).map(x => x.sheet.id));
      return Sim.simStart((fl.find((s: any) => sols.has(s.id)) || fl[0])?.id || id, { fromElec: true } as any); }
    return Sim.simStart(id); };
  const name = (p: any, id: string) => p.nodes[id]?.name || id;
  const sheetBy = (p: any, nm: string) => Object.keys(p.circuits).find(id => name(p, id) === nm)!;
  const rows: any[] = [];
  const go = (label: string, p: any, sheetName: string, act?: (L: any, s: any) => void) => {
    S.project.value = p; S.notes.value = []; S.toasts.value = []; Sim.simStop(); const id = sheetBy(p, sheetName);
    let started = false, err = ''; try { started = !!press(p, id); } catch (e: any) { err = String(e?.message || e); }
    const s: any = Sim.SIM; const L: any = (EM as any).ELEC || ELEC;
    if (s) { try { s.run(0.3, 1e9); if (act && L?.active) act(L, s); for (let i = 0; i < 6; i++) s.run(0.5, 1e9); } catch (e: any) { err = String(e?.message || e); } }
    const fluidRan = s && s.els.length ? name(p, s.sheet) : 'none';
    const elecSheets = L?.active ? (L.sheets ? [...L.sheets].map((x: string) => name(p, x)) : E.elecSheets(p).map((x: any) => name(p, x.id))) : [];
    const pump = s ? s.els.find((e: any) => e.kind === 'pump' || e.kind === 'compressor' || e.kind === 'source') : null;
    const motor = L?.active ? (L.b.ops.length ? L.liveList().filter((r: any) => /run|stopped|ON|off/.test(r.r.text) && /M|K/.test(r.tag)).map((r: any) => r.tag + ' ' + r.r.text).slice(0, 4) : []) : [];
    rows.push({ label, pressed: sheetName, started, t: s ? +s.t.toFixed(2) : 0, fluidRan, elecRan: elecSheets, pmaxBar: s ? +(Math.max(0, ...Array.from(s.p as number[])) / 1e5).toFixed(1) : 0,
      pump: pump ? pump.read?.(s)?.text : '', elecParts: motor, notes: (s?.issues || []).filter((i: any) => /no pump|has no supply|No supply/.test(i.text)).map((i: any) => i.text).slice(0, 2),
      toasts: S.toasts.value.map((x: any) => x.text).slice(0, 2), err });
    Sim.simStop();
  };
  // A: electric-only project (the direct-on-line starter): press Start, the motor runs
  { const p: any = sampleProject('s_dol'); const elec = E.elecSheets(p)[0]; const onl = E.fluidSheets(p).length;
    go(`A electric-only project (${onl} fluid sheets): Simulate on its electric sheet, press Start`, p, name(p, elec.id), (L, s) => { const b = L.b.ops.find((o: any) => o.tag === '1S3'); if (b) { L.operate(b.comp, true); s.run(0.3, 1e9); L.operate(b.comp, false); } }); }
  // B: a hydraulic circuit and an electric circuit in one project, NOT linked by any tag
  { const mk = () => { const p: any = sampleProject('s_pneu_recip'); addSampleSheets(p, 's_interlock'); return p; };
    const p1 = mk(); go('B1 unlinked hydraulic + electric: Simulate on the hydraulic sheet', p1, name(p1, E.fluidSheets(p1)[0].id));
    const p2 = mk(); go('B2 unlinked hydraulic + electric: Simulate on the electric sheet', p2, name(p2, E.elecSheets(p2)[0].id)); }
  // C: linked by tags (solenoids 1Y1/1Y2, motor 1M1): Simulate on either sheet runs both
  { const p1: any = sampleProject('s_basic_cyl'); go('C1 tag-linked: Simulate on the hydraulic sheet', p1, name(p1, E.fluidSheets(p1)[0].id));
    const p2: any = sampleProject('s_basic_cyl'); go('C2 tag-linked: Simulate on the electric sheet, press Pump start', p2, name(p2, E.elecSheets(p2)[0].id), (L, s) => { const b = L.b.ops.find((o: any) => o.tag === '1S3'); if (b) { L.operate(b.comp, true); s.run(0.3, 1e9); L.operate(b.comp, false); } }); }
  // D: the 400 kN press: a circuit sheet with no pump, and the machine sheet that joins it to the power unit
  { const p1: any = buildMachine('m01_press'); go('D1 press: Simulate on "2 Press cylinder" (no pump on it)', p1, '2 Press cylinder');
    const p2: any = buildMachine('m01_press'); go('D2 press: Simulate on "0 Machine"', p2, '0 Machine');
    const p3: any = buildMachine('m01_press'); go('D3 press: Simulate on electric "E2 PLC inputs 1"', p3, 'E2 PLC inputs 1'); }
  // regression lock: every row as recorded (golden/expected/standalone.json)
  let exp: any[] = []; try { exp = JSON.parse(fs.readFileSync(appDir + '/../golden/expected/standalone.json', 'utf8')).rows; } catch { exp = []; }
  const diff = rows.map((r: any, i: number) => JSON.stringify(r) === JSON.stringify(exp[i]) ? null : (r.label || r.name || String(i))).filter(Boolean);
  return { build: isNew ? 'after' : 'before', summary: { rows: rows.length, asRecorded: rows.length - diff.length, differ: diff }, rows, failed: diff.length };
}
