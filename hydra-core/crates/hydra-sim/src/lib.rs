//! hydra-core solver: the circuit as one ODE system, solved by diffsol's variable-order BDF method with
//! faer sparse LU. Discrete changes (valve shifts, end stops, stick/slip, switches) are events: the solver
//! stops exactly at them, the part changes its mode, and the solver restarts from there.
//!
//! State vector y = [node pressures (Pa gauge) …, part states (cylinder x, v; motor ω, angle) …].
//! dp/dt = (net flow into the node) / (node capacity); part states follow their own derivative.

/// the part models and property laws (re-exported for the C ABI's sizing sheets)
pub use hydra_physics;
use diffsol::{FaerSparseLU, FaerSparseMat, OdeBuilder, OdeEquations, OdeSolverConfig, OdeSolverMethod, OdeSolverStopReason, Vector};
use hydra_physics::*;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::marker::PhantomData;
use std::rc::Rc;

type M = FaerSparseMat<f64>;

mod model;
mod assembly;
mod stepper;
mod events;
mod control;
mod export;
mod plc;
pub use model::*;
pub use plc::*;
use stepper::Stepper;

// ------------------------------------------------------------------ engine ----

pub struct Engine {
    pub m: Rc<Model>,
    stepper: Option<Box<dyn Stepper>>,
    dropper: Option<Box<dyn FnOnce()>>,
    pub t: f64,
    pub y: Vec<f64>,
    pub issues: Issues,
    pub warns: Vec<String>,
    pub tol: f64,
    pub hmax: f64,
    th: Thermal,
    pub events: u64,
    ev_window: Vec<f64>,
    pub chatter: bool,
    pub restarts: u64,
    pub error: Option<String>,
    pub max_p_seen: f64,
    atol: Vec<f64>,
    stop: f64,
    pub plc: Option<PlcRun>,
    pub steps_total: u64,
    /// heat generated in the circuit over the last accepted step (W): valve and line losses, pump and motor losses, coolers / heaters
    pub heat: f64,
}



#[derive(Clone, Debug)]
struct Thermal {
    t: f64,
    tamb: f64,
    vol: f64,
    kamb: f64,
    cth: f64,
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.stepper = None;
        if let Some(d) = self.dropper.take() {
            d();
        }
    }
}

fn vf_of(t: f64) -> f64 {
    (-0.0336 * (t - 40.0)).exp().clamp(0.15, 25.0)
}
