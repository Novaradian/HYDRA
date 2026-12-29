// 0.8: Machine tags with + / − / rename on the m01 press. Takes a valve solenoid's coil off (the program must move to the
// valve's own signal), puts it back through the Tag links sheet (the program must move to the new PLC output), runs
// homing and one AUTO cycle after that, renames a tag (sheets + Structured Text code), adds a cylinder end sensor and a
// pressure switch link, and checks that Undo takes every step back exactly.
import * as S from '@app/store';
import * as SimMod from '@app/designer/sim';
import * as PS from '@app/plc/state';
import { buildMachine } from '@app/machines';
import { signals } from '@app/plc/signals';
import * as E from '@app/designer/elec';
import * as TL from '@app/designer/taglinks';
import { blocksToST, stProgramFrom } from '@app/plc/toST';
import { stName } from '@app/plc/st';
import { loadAppCore } from '../node/core';

export async function run(_api: any, ctx: { appDir: string }) {
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => { };
  await loadAppCore(ctx.appDir); // the runs below are hydra-core runs
  const base = S.settings.value; S.settings.value = { ...base, elecSolver: false, solver: { ...base.solver } } as any;
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok: !!ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 900) });
  const p0: any = buildMachine('m01_press'); S.project.value = p0; S.readOnly.value = false; S.resetHistory();
  const progId = PS.activeProgId(p0)!; const j0 = JSON.stringify(p0);
  const refs = (p: any) => { const out = new Set<string>(); Object.values(p.programs).forEach((pr: any) => { const { code, ...r } = pr; (JSON.stringify(r).match(/"((?:plc|sol|drv|psw|pg|prop|disp|pos|vel|cyl):[^"]+)"/g) || []).forEach(m => out.add(JSON.parse(m))); }); return out; };
  const missing = (p: any) => { const t = signals(p); return [...refs(p)].filter(id => !t.byId.has(id) && !t.cylById.has(id)); };
  check('m01 to start with: every program signal exists', !missing(p0).length, missing(p0));
  const rows0 = E.machineTags(p0);
  // the same operator script (homing + one AUTO cycle) on any project: output changes by tag
  const script = (p: any) => { S.project.value = p; const T2 = signals(p); const st2 = T2.sigs.find(s => s.tag === '0S2')?.id; const c2 = PS.run(progId); if (!c2?.ok) return { ok: false, issues: c2?.issues?.filter((i: any) => i.level === 'err') } as any;
    const rt: any = PS.RT.value?.rt; const sim: any = SimMod.SIM; if (!rt || !sim || !st2) return { ok: false, why: 'no link' } as any;
    const until = (cond: () => boolean, tMax: number) => { const t0 = sim.t; while (!cond() && sim.t - t0 < tMax) sim.run(0.02, 1e9); return cond(); };
    const press = () => { until(() => false, 0.3); PS.setInput(progId, st2, true); until(() => false, 0.2); PS.setInput(progId, st2, false); };
    until(() => false, 0.5); rt.v.v_mode = 2; press(); const homed = until(() => !!rt.v.v_homed, 60);
    rt.v.v_mode = 0; until(() => false, 0.2); const cv0 = rt.counters['Parts']?.CV ?? 0; press(); const cyc = until(() => (rt.counters['Parts']?.CV ?? 0) > cv0, 120);
    const evs: string[] = rt.events.map((e: any) => `${e.t.toFixed(2)} ${T2.byId.get(e.id)?.tag || e.id}=${e.v ? 1 : 0}`);
    PS.stop(); SimMod.simStop(); return { ok: true, homed, cyc, evs, fault: rt.fault?.text || '' }; };
  const runA: any = script(JSON.parse(j0)); S.project.value = p0;
  const solRow = rows0.find(r => r.status === 'linked' && /solenoid/.test(r.fluid) && runA.evs?.some((e: string) => e.endsWith(' ' + r.tag + '=1')))!;
  check('m01 has a linked valve solenoid row', !!solRow, rows0.slice(0, 5));
  const X = solRow.tag; const plcBefore = signals(p0).sigs.find(s => s.src === 'plc' && s.tag === X)!;
  check(`${X} is reached through a PLC output and the program uses it`, !!plcBefore && refs(p0).has(plcBefore.id), plcBefore);
  // −
  const rm = TL.planRemove(p0, X); check(`− ${X}: plan`, rm.ok && rm.hand.length > 0, rm);
  TL.applyRemove(rm); const p1: any = S.project.value;
  const r1 = E.machineTags(p1).find(r => r.tag === X); check(`− ${X}: row now open (no coil)`, r1?.status === 'open', r1);
  const solSig = signals(p1).sigs.find(s => s.src === 'sol' && s.tag === X);
  check(`− ${X}: program moved to the valve's own signal`, !!solSig && refs(p1).has(solSig.id) && !refs(p1).has(plcBefore.id), { solSig, missing: missing(p1) });
  check(`− ${X}: no program signal missing`, !missing(p1).length, missing(p1));
  // +
  const ad = TL.planAdd(p1, X); check(`+ ${X}: plan`, ad.ok, ad); const sh = TL.applyAdd(ad); const p2: any = S.project.value;
  const r2 = E.machineTags(p2).find(r => r.tag === X); check(`+ ${X}: row linked again with a PLC address`, r2?.status === 'linked' && !!r2.plc, r2);
  const gsh = p2.circuits[sh as string]; check('+ made a "Tag links — PLC outputs" sheet in the tree', !!gsh && gsh.gen?.role === 'out' && !!p2.nodes[sh as string] && /Tag links/.test(p2.nodes[sh as string].name), p2.nodes[sh as string]);
  const plcAfter = signals(p2).sigs.find(s => s.src === 'plc' && s.tag === X);
  check(`+ ${X}: program moved to the new PLC output`, !!plcAfter && refs(p2).has(plcAfter.id) && !refs(p2).has(solSig!.id), { plcAfter, missing: missing(p2) });
  check(`+ ${X}: no program signal missing`, !missing(p2).length, missing(p2));
  const usedAddr = E.plcIo(p2).map(r => r.addr); check('+ used a PLC address that was free', new Set(usedAddr).size === usedAddr.length, usedAddr);
  check('+ the new rung passes the electric rule check without errors', !E.elecRules(gsh, p2).some(i => i.level === 'err'), E.elecRules(gsh, p2));
  // run homing and one AUTO cycle with the relinked solenoid
  const T = signals(p2); const start = T.sigs.find(s => s.tag === '0S2')?.id;
  const runB: any = script(p2); S.project.value = p2; const fired = (r: any) => (r.evs || []).filter((e: string) => e.endsWith(' ' + X + '=1')).length;
  check(`same operator script before and after − / +: homes, cycles, same output changes (${X} switched on ${fired(runA)} times both runs)`, runA.ok && runB.ok && runA.homed && runA.cyc && runB.homed && runB.cyc && fired(runA) > 0 && JSON.stringify(runA.evs) === JSON.stringify(runB.evs), { a: [runA.homed, runA.cyc, fired(runA), runA.evs?.length], b: [runB.homed, runB.cyc, fired(runB), runB.evs?.length], fault: [runA.fault, runB.fault] });
  // undo both
  S.undo(); S.undo(); check('Undo twice gives the project back exactly', JSON.stringify(S.project.value) === j0);
  // rename, with a Structured Text copy in the project
  S.project.value = JSON.parse(j0); S.resetHistory(); let p3: any = S.project.value;
  const tr = blocksToST(p3.programs[progId], signals(p3)); check('ST copy translates', tr.ok, [...tr.missing, ...tr.problems]);
  S.mutate('ST copy', d => { d.programs['pg_stcopy'] = stProgramFrom(d.programs[progId], tr, 'pg_stcopy', 'Press (ST)'); }); p3 = S.project.value;
  const usesOld = new RegExp(`\\b${stName(X)}\\b`).test(p3.programs['pg_stcopy'].code);
  const Y = X + 'R'; check(`rename ${X} → ${Y}: allowed`, TL.planRename(p3, X, Y).ok); const taken = rows0.find(r => r.tag !== X)!.tag;
  check(`rename ${X} → ${taken}: refused (tag taken)`, !TL.planRename(p3, X, taken).ok);
  TL.applyRename(p3, X, Y); const p4: any = S.project.value;
  const sol4 = E.valveSolenoids(p4).filter(s => s.tag === Y); const coil4 = E.elecParts(p4).filter(e => e.comp.tag === Y);
  check(`rename: valve solenoid and coil both carry ${Y}, nothing keeps ${X}`, sol4.length === 1 && coil4.length === 1 && !E.valveSolenoids(p4).some(s => s.tag === X) && !E.elecParts(p4).some(e => e.comp.tag === X), { sol4: sol4.length, coil4: coil4.length });
  check(`rename: row ${Y} linked`, E.machineTags(p4).find(r => r.tag === Y)?.status === 'linked');
  const code = p4.programs['pg_stcopy'].code; check(`rename: Structured Text code uses ${stName(Y)}${usesOld ? '' : ' (the code did not use the tag)'}`, !usesOld || (new RegExp(`\\b${stName(Y)}\\b`).test(code) && !new RegExp(`\\b${stName(X)}\\b`).test(code)));
  check('rename: Blocks program signals all still there', !missing(p4).length, missing(p4));
  check('rename: programs-using column names the programs', TL.programsUsing(p4, Y).length >= (usesOld ? 2 : 1), TL.programsUsing(p4, Y));
  // position sensor
  // every cylinder end already has a sensor in m01: take one off first (− on a position sensor row)
  const senRow = E.machineTags(p4).find(r => r.status === 'linked' && /^\S+[+−]|at \d+ mm/.test(r.fluid) && TL.planRemove(p4, r.tag).ok);
  check('− on a position sensor row; the programs that use it are named', !!senRow && TL.programsUsing(p4, senRow.tag).length > 0, E.machineTags(p4).map(r => r.fluid).slice(0, 12)); if (senRow) TL.applyRemove(TL.planRemove(p4, senRow.tag));
  const cyls = TL.cylinders(S.project.value); let sp: any = null; const p4b: any = S.project.value; for (const cy of cyls) { for (const e of ['+', '-'] as const) { const pl = TL.planSensor(p4b, cy, e); if (pl.ok) { sp = { cy, e, pl }; break; } } if (sp) break; }
  check('a cylinder end without a sensor is found and gets one', !!sp, cyls);
  if (sp) { TL.applyAdd(sp.pl); const p5: any = S.project.value; const sens = E.elecParts(p5).find(e => String(e.comp.values?.watch) === sp.cy && E.POS_SENSORS.has(e.g.item?.id || '') && String(e.comp.values?.wend).startsWith(sp.e === '+' ? 'Ext' : 'Ret'));
    const row = sens && E.machineTags(p5).find(r => r.tag === sens.comp.tag); check('sensor row is linked with a PLC input', row?.status === 'linked' && /^I/.test(row.plc), row);
    const t5 = signals(p5); check('sensor is a PLC input signal the program can use', t5.sigs.some(s => s.src === 'plc' && s.dir === 'in' && s.tag === sens?.comp.tag)); }
  // a pressure switch: take its contact off, put it back
  const pr = E.machineTags(S.project.value).find(r => r.status === 'linked' && /switch/i.test(r.fluid));
  if (pr) { const p6: any = S.project.value; const miss0 = missing(p6).join(); TL.applyRemove(TL.planRemove(p6, pr.tag)); const a = TL.planAdd(S.project.value, pr.tag); check(`switch ${pr.tag}: − then + plan`, a.ok && a.ok && (a as any).role === 'in', a); TL.applyAdd(a);
    check(`switch ${pr.tag}: linked again, no program signal missing`, E.machineTags(S.project.value).find(r => r.tag === pr.tag)?.status === 'linked' && missing(S.project.value).join() === miss0, { before: miss0, after: missing(S.project.value) }); }
  else check('m01 has a linked switch row (skipped)', true, 'none');
  S.settings.value = base;
  const failed = R.filter(r => !r.ok).length; return { summary: { checks: R.length, failed }, rows: R, failed };
}
