// The simulation, as the Circuit Designer, the PLC and the electric side import it. It lives in engine/:
//  - engine/coresim.ts: Sim, the fluid simulation of a sheet on hydra-core (the one engine),
//  - engine/parts.ts: the part layer the screen reads (states, readouts, live sliders, valve commands),
//  - engine/run.ts: run control (Simulate, pause, reset, the animation loop, traces, clicks).
export * from '../engine/run';
export { Sim, CoreSim, ENGINE_NAME } from '../engine/coresim';
export type { SimEl, Readout } from '../engine/coresim';
