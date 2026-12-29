// Electric simulation on by default (no browser): a fresh profile and an older save that was off only by default both
// start with it on; a user who switched it off in Settings keeps it off; with the default settings, Simulate on the
// s_dol sample starts the electric sheets with the fluid sheet (the same path as Settings › Electric simulation on).
// node tests/node/run.mjs app tests/engine/elec_default.ts out.json
import * as S from '@app/store';
import { kvSet } from '@app/db';
import { useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { ELEC } from '@app/elec/esim';
import * as SimMod from '@app/designer/sim';
import * as E from '@app/designer/elec';

const fs = (globalThis as any).process.getBuiltinModule('node:fs');

export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok: !!ok, info: JSON.stringify(info) });
  check('built-in defaults: electric simulation on', S.defaultSettings.elecSolver === true);
  await kvSet('settings', {}); await S.loadProfile(); check('fresh profile: on', S.settings.value.elecSolver === true);
  await kvSet('settings', { elecSolver: false, solver: { dt: 1 } }); await S.loadProfile(); check('older save, off only by default: on', S.settings.value.elecSolver === true);
  await kvSet('settings', { elecSolver: false, elecSet: true }); await S.loadProfile(); check('switched off by the user: stays off', S.settings.value.elecSolver === false);
  await kvSet('settings', { elecSolver: true, elecSet: true }); await S.loadProfile(); check('switched on by the user: on', S.settings.value.elecSolver === true);
  await kvSet('settings', {}); await S.loadProfile();
  const g: any = globalThis; if (!g.requestAnimationFrame) { g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => {}; }
  const p: any = sampleProject('s_dol'); S.project.value = p; const fl = E.fluidSheets(p)[0]?.id || E.elecSheets(p)[0].id;
  let started = false, running = false, active = false, stopped = false, err = '';
  try { started = !!SimMod.simStart(fl); running = SimMod.ELECSIM.running(); active = !!ELEC?.active; SimMod.simStop(); stopped = !SimMod.ELECSIM.running() && !ELEC?.active; } catch (e: any) { err = e?.message || String(e); }
  check('default settings: Simulate starts the electric sheets with the fluid sheet and stops them', started && running && active && stopped, { started, running, active, stopped, err });
  const p2: any = sampleProject('s_regen'); S.project.value = p2;
  let ok2 = false; try { ok2 = !!SimMod.simStart(E.fluidSheets(p2)[0].id) && !SimMod.ELECSIM.running(); SimMod.simStop(); } catch (e: any) { err = e?.message; }
  check('a circuit with no electric sheet runs as before (fluid only)', ok2, err);
  const fails = R.filter(r => !r.ok); return { ok: !fails.length, fails: fails.length, rows: R };
}
