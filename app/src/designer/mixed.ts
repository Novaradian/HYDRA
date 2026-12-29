// 0.8: one sheet, every kind of part. A hydraulic or pneumatic sheet may hold electric parts and wires beside its fluid
// circuit (a small control circuit needs no sheet of its own). Each side is read through a view of the sheet:
//   fluidView(sh): the fluid parts and fluid lines (pipes, pilot and drain lines) — the fluid simulation and rule check
//   elecView(sh):  the electric parts and wires (control, power, PE), plus the fluid parts whose electric terminals are
//                  wired there (a valve's solenoid terminals) — the electric simulation, wire numbers, cross-reference
// A view keeps the sheet's id, so everything that looks a part up by sheet and part id keeps working. Fluid lines and
// wires never join: a line only connects ports of its own kind (designer/Canvas.tsx, state.addPipe).
// Electric sheets are unchanged (their view is the sheet itself).
import { geomOf, isConn, isAsm } from './geom';

export const WIRE_KINDS = new Set(['wire', 'power', 'pe']);
export const isWireKind = (k?: string | null) => WIRE_KINDS.has(String(k || ''));
const domainOf = (ref: string) => { try { return geomOf(ref).domain; } catch { return ''; } };
/** an electric part (IEC symbol): not a connector or an assembly instance */
export const isElecComp = (c: { ref: string }) => !!c && !isConn(c.ref) && !isAsm(c.ref) && domainOf(c.ref) === 'electrical';
/** a hydraulic / pneumatic sheet that also holds electric parts or wires */
const hc = new WeakMap<object, boolean>(); // sheets are immutable (Immer): one answer per sheet object
export function hasElecContent(sh: any): boolean {
  if (!sh || typeof sh !== 'object' || sh.type === 'electric') return false; const k = hc.get(sh); if (k != null) return k;
  const v = (sh.components || []).some((c: any) => c && c.ref && isElecComp(c)) || (sh.pipes || []).some((p: any) => isWireKind(p?.kind)); hc.set(sh, v); return v;
}
/** the domain a line kind belongs to */
export const lineDomain = (kind: string) => isWireKind(kind) ? 'electrical' : 'fluid';
/** can a line of this kind end on a port of this domain? (fluid lines on fluid ports, wires on electric terminals) */
export const kindFitsPort = (kind: string, portDomain?: string) => !portDomain || (isWireKind(kind) ? portDomain === 'electrical' : portDomain !== 'electrical');

const fv = new WeakMap<object, any>(), ev = new WeakMap<object, any>();
/** the fluid side of a sheet (the sheet itself when it has no electric parts) */
export function fluidView<T extends { components: any[]; pipes: any[]; type?: string }>(sh: T): T {
  if (!sh || sh.type === 'electric' || !hasElecContent(sh)) return sh;
  let v = fv.get(sh); if (v) return v;
  v = { ...sh, components: sh.components.filter(c => !isElecComp(c)), pipes: sh.pipes.filter(p => !isWireKind(p.kind)) };
  fv.set(sh, v); return v;
}
/** the electric side of a mixed sheet, drawn as an electric sheet (null when the sheet has no electric parts) */
export function elecView<T extends { id: string; components: any[]; pipes: any[]; type?: string }>(sh: T): (T & { mixedOf?: string }) | null {
  if (!sh) return null; if (sh.type === 'electric') return sh;
  if (!hasElecContent(sh)) return null;
  let v = ev.get(sh); if (v) return v;
  const wires = sh.pipes.filter(p => isWireKind(p.kind));
  const wired = new Set<string>(); wires.forEach(w => [w.a, w.b].forEach((e: any) => { if (e && 'c' in e) wired.add(e.c); }));
  // fluid parts whose electric terminals are wired here (a valve's solenoid terminals) take part on the electric side
  const comps = sh.components.filter(c => isElecComp(c) || (wired.has(c.id) && !isConn(c.ref) && !isAsm(c.ref) && hasElecPorts(c.ref)));
  v = { ...sh, type: 'electric', mixedOf: sh.type || 'hydraulic', components: comps, pipes: wires };
  ev.set(sh, v); return v;
}
const hasElecPorts = (ref: string) => { try { return geomOf(ref).ports.some(q => q.domain === 'electrical'); } catch { return false; } };
/** solenoid terminals that the valve symbols carry (designer/geom.ts): key → side and pin of the solenoid coil */
export const SOL_PORT = /^y([ab])([12])$/;
export function solPort(key: string): { side: 'a' | 'b'; pin: 1 | 2 } | null { const m = SOL_PORT.exec(key); return m ? { side: m[1] as 'a' | 'b', pin: +m[2] as 1 | 2 } : null; }
