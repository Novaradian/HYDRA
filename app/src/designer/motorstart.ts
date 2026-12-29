// 0.8: start and stop a motor from the sheet it is drawn on, while simulating — no electric sheet needed.
// A prime mover drawn on a hydraulic / pneumatic sheet (electric motor, servo motor, engine) is clicked like a valve:
//  - a motor with no electric wiring and no tag link runs from the moment Simulate starts (it is the prime mover drawn);
//    a click stops it, the next click starts it again (the same switch as the Simulation tab's "running");
//  - a motor wired on this sheet or tag-linked to an electric sheet is run by its circuit: a click presses its start
//    button (or its stop button when it runs) for a moment, as a hand on the panel would. A circuit with no such button
//    (a PLC output drives the contactor) is switched by hand; the Simulation tab says so.
// The electric motor symbol (IEC, on a mixed or electric sheet) works the same way when the electric simulation runs.
import { geomOf, isConn, isAsm } from './geom';
import * as R from '../engine/run';
import { ELEC } from '../elec/esim';
import { sheetName } from './scope';

export type MotorRow = { comp: string; tag: string; label: string; on: boolean; ctl: 'local' | 'circuit'; how: string; pumps: string[]; stalled: boolean; tripped: boolean; /** 0.8: the sheet the motor is drawn on (whole-machine runs) */ sheet?: string };
const tagOf = (c: any) => String(c?.tag || '').trim();
/** a prime mover symbol on a fluid sheet (ISO 1219-1 M symbol, engine) */
export function isPrimeMover(c: any): boolean { if (!c || isConn(c.ref) || isAsm(c.ref)) return false; try { const g = geomOf(c.ref); return g.cls === 'drive' && g.domain !== 'electrical'; } catch { return false; } }
/** an electric motor symbol (IEC) */
export function isElecMotor(c: any): boolean { if (!c || isConn(c.ref) || isAsm(c.ref)) return false; try { const g: any = geomOf(c.ref); const id = g.item?.simAs || g.item?.id || ''; return g.domain === 'electrical' && (id === 'e_motor3' || id === 'e_motor_dc'); } catch { return false; } }

/** the drive rows of the running simulation that this motor (by its tag) turns */
const rowsOf = (tag: string) => ((R.DRV?.rows || []) as any[]).filter(r => r.d?.drive && (r.d.drive.tag === tag || r.d.drive.elecTag === tag));

/** the live state of a motor drawn on the simulated sheet, or null when it turns no pump in this run */
export function motorState(c: any): MotorRow | null {
  const tag = tagOf(c); if (!tag || !R.SIM) return null;
  const rows = rowsOf(tag); const L = ELEC?.active ? ELEC : null;
  if (!rows.length) { // an electric motor that drives no pump here (its run still shows on the electric side)
    if (isElecMotor(c) && L) { const sp = L.motorSpeedByTag(tag); if (sp == null) return null; return { comp: c.id, tag, label: tag + ' electric motor', on: sp > 0.05, ctl: 'circuit', how: howOf(tag), pumps: [], stalled: false, tripped: false }; }
    return null; }
  const elec = rows.some(r => r.d.drive.kind === 'elec');
  const on = elec ? (L ? L.motorOn(rows[0].d.drive.elecTag || tag) : true) : rows.some(r => r.on);
  return { comp: c.id, tag, label: rows[0].d.drive.label, on: on && !rows.every(r => r.stalled || r.tripped), ctl: elec ? 'circuit' : 'local', how: elec ? howOf(rows[0].d.drive.elecTag || tag) : 'Click the motor to start or stop it',
    pumps: rows.map(r => r.d.el.tag), stalled: rows.some(r => r.stalled), tripped: rows.some(r => r.tripped) };
}
function howOf(tag: string) {
  const L = ELEC?.active ? ELEC : null; if (!L) return 'Taken as running: the electric simulation is not running';
  if (L.hand.has(tag)) return 'Switched by hand from this sheet (its circuit has no start / stop button)';
  const c = L.motorCtl(tag); const nm = (id: string | null) => id ? (L.b.ops.find(o => o.comp === id)?.tag || '') : '';
  if (c.start || c.stop) return `Started by its circuit: a click presses ${[c.start && 'start ' + nm(c.start), c.stop && 'stop ' + nm(c.stop)].filter(Boolean).join(' / ')}${c.coil ? ' (contactor ' + c.coil + ')' : ''}`;
  return c.coil ? `Run by contactor ${c.coil}; a click switches it by hand` : 'A click switches it by hand';
}
/** start (on = true), stop (false) or toggle (undefined) a motor; returns a short note for the toast, '' when nothing happened */
export function motorSet(c: any, on?: boolean): string {
  const st = motorState(c); if (!st) return ''; const want = on ?? !st.on; const tag = st.tag;
  if (st.ctl === 'local') {
    rowsOf(tag).forEach(r => { const L = R.SIM?.live.get(r.key)?.drv; if (L) L.set(want ? 1 : 0); else { r.on = want; if (want) { r.stalled = false; r.over = 0; r.tripped = false; r.heat = 0; } } });
    R.simFrame.value++; return `${tag} ${want ? 'started' : 'stopped'}`; }
  const L = ELEC?.active ? ELEC : null; if (!L) return '';
  const rows = rowsOf(tag); const etag = rows[0]?.d.drive.elecTag || tag;
  if (want) rows.forEach(r => { r.stalled = false; r.over = 0; r.tripped = false; r.heat = 0; });
  const how = L.motorSet(etag, want); R.simFrame.value++;
  return how === 'button' ? `${tag}: ${want ? 'start' : 'stop'} pressed` : how === 'hand' ? `${tag} ${want ? 'started' : 'stopped'} by hand` : '';
}
/** every motor that turns a pump in the running simulation, for the Simulation tab */
export function runMotors(sheetComps: any[]): MotorRow[] {
  const out: MotorRow[] = []; const seen = new Set<string>();
  sheetComps.forEach(c => { if (!isPrimeMover(c) && !isElecMotor(c)) return; const s = motorState(c); if (s && !seen.has(s.tag)) { seen.add(s.tag); out.push(s); } });
  return out;
}
/** 0.8 (Dec 28 evening): every motor of the running simulation, on whichever sheet of the run it is drawn: the simulated
 *  sheet, the circuit sheets placed on it (a whole machine) and the electric sheets in its run. One row per motor tag (a
 *  motor drawn on the fluid sheet comes before its electric symbol with the same tag), with the sheet it is on and the
 *  drawn part to click (MotorRow.comp, MotorRow.sheet). */
export function machineMotors(p: any): (MotorRow & { c: any; sheetName: string })[] {
  if (!p || !R.SIM || !R.simView.value) return [];
  const sheets = [...R.runFluidSheets(), ...(ELEC?.active && ELEC.sheets ? [...ELEC.sheets] : [])].filter((id, i, a) => a.indexOf(id) === i);
  if (!sheets.length) sheets.push(R.simView.value.sheet);
  const out: (MotorRow & { c: any; sheetName: string })[] = []; const seen = new Set<string>();
  for (const pass of [0, 1]) sheets.forEach(id => (p.circuits?.[id]?.components || []).forEach((c: any) => {
    if (pass === 0 ? !isPrimeMover(c) : !isElecMotor(c)) return; const s = motorState(c); if (!s || seen.has(s.tag)) return; seen.add(s.tag);
    out.push({ ...s, sheet: id, c, sheetName: sheetName(p, id) }); }));
  return out;
}
