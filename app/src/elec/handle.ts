// The running electric simulation (set by elec/esim.ts while a simulation runs with Electric simulation on).
// Kept in its own file so the PLC link can read it without importing the electric code (no import cycle).
export type ElecHandle = {
  active: boolean;
  hasPlcIn(compId: string): boolean;
  hasPlcOut(compId: string): boolean;
  plcIn(compId: string): boolean;
  setPlcOut(compId: string, on: boolean): void;
  // 0.8: PLC cards (plc/cards.ts): solver parts by id, card outputs with relay times and short-circuit protection,
  // the CPU's supply, the safety relay's state, drives by tag
  has?(partId: string): boolean;
  pst?(partId: string): any;
  setPart?(partId: string, key: string, v: number): void;
  cardOut?(compId: string, ch: number, on: boolean, relay?: { ton: number; toff: number }): void;
  cardFault?(compId: string): boolean;
  cpuPowered?(compId: string): boolean | null;
  safety?(compId: string): { ok: boolean; c1: boolean; c2: boolean; flt: boolean } | null;
  driveByTag?(tag: string): string | null;
  driveKind?(compId: string): 'vfd' | 'servo' | null;
  setValue?(compId: string, key: any, v: number): void;
  part?(compId: string): any;
};
export const elecHandle: { link: ElecHandle | null } = { link: null };
