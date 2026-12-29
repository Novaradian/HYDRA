# The engine and its settings

**Where:** Settings › Solver & fluid › **Engine** shows the engine; there is nothing to choose any more.

Since 0.8, **hydra-core** is the only simulation engine: variable-step BDF with exact events, compiled to WebAssembly. The classic
v0.8.0 solver (fixed step, implicit Euler, Newton) and its part equations are removed. A project or settings file saved by a
build that still had the classic solver (`"engine": "classic"`) opens and runs on hydra-core; the old setting is ignored.

**If hydra-core cannot load** (for example `lib/hydra-core.js` is missing from a build), Simulate does not start and the
notifications (the bell) say why. **If hydra-core stops on an error while running**, the run pauses at that time and the
notifications give the time and the reason; Reset starts it again from 0 s. No other solver takes over.

The first time you press Simulate, HYDRA loads the engine (about 1 MB). This takes a moment once per session, then the simulation starts by itself. It is built to work when HYDRA is opened straight from the file (file://), from HYDRA.bat, and in the desktop app: the engine is packed inside `lib/hydra-core.js`, so nothing is fetched. (So far this is checked in Node, not yet in a browser.)

**Where it runs.** hydra-core runs as WebAssembly inside the HYDRA page, on the same thread as the screen; a Web Worker is not used yet. The desktop app opens the same page, so it uses the same WebAssembly engine; a native desktop build of the engine is not wired yet.

## Settings hydra-core uses

| Setting | Effect in hydra-core |
|---|---|
| Time step (ms) | The largest step the solver may take (it takes smaller ones where needed). |
| Tolerance | The local error limit of every step (relative and absolute). Tighter is slower and more exact. |
| Oil, temperature, density, viscosity | The fluid model (bulk modulus, density, viscosity against temperature). |
| Pilot pressure switches pilot-operated valves | Pilot ports above their switching pressure shift the valve. |
| Simulation step (ms) | Only used while a PLC or electric sheet is linked: hydra-core stops at every such step so the PLC scans as before. |

## What the screen reads from hydra-core

Pressures and part states after every step; port flows, part chamber volumes, each net's storage rate and the heat generated through `flows()` (line flows, flow arrows, readouts, the oil temperature). Valve clicks, live sliders, shut-off taps, PLC and electric solenoids go to hydra-core. The AI/MCP `simSummary` command names the engine (`hydra-core`).

**Source:** `hydra-core/crates/hydra-physics/src/parts/` (one file per kind of part) and `hydra-core/crates/hydra-sim/src/` (model, assembly, stepper, events, control, export, plc); in the app, `app/src/engine/coresim.ts` (the simulation object), `engine/parts.ts` (what each part shows) and `engine/run.ts` (Simulate, pause, reset).
