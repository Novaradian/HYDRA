//! HYDRA part models. A port of the element models of HYDRA v0.8.0 (`app/src/designer/sim.ts`) to Rust, rewritten
//! for a variable-step BDF solver with events:
//! * every part sends flow between its nodes as a function of node pressures (and of its own continuous states),
//! * moving parts (cylinders, semi-rotary actuators, hydraulic motors) carry position and speed as solver states,
//! * anything that switches (end stops, stick/slip, valve shifts, pilot thresholds, hysteresis switches) is a
//!   discrete mode that only changes at an event: a root of a switching function, a timed event, or a step end.
//! Pressures are gauge (Pa). Hydraulic flows are m³/s, pneumatic flows are mass flows (kg/s).

pub mod laws;
pub mod parts;
pub mod props;

pub use laws::*;
pub use parts::*;
