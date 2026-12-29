//! The BDF stepper (diffsol, faer sparse LU, error control) behind a small object-safe trait, its (re)start at
//! the current (t, y).

use crate::*;

// ------------------------------------------------------------------ solver holder ----

pub(crate) trait Stepper {
    fn step(&mut self) -> Result<OdeSolverStopReason<f64>, String>;
    fn set_stop(&mut self, t: f64) -> Result<(), String>;
    fn t(&self) -> f64;
    fn h(&self) -> f64;
    fn y(&self) -> Vec<f64>;
    fn back(&mut self, t: f64) -> Result<(), String>;
    fn set_y(&mut self, y: &[f64]);
    fn order(&self) -> usize;
    fn stats(&self) -> Value;
}

pub(crate) struct Holder<'a, Eqn, S>
where
    Eqn: OdeEquations + 'a,
    S: OdeSolverMethod<'a, Eqn>,
{
    s: S,
    _p: PhantomData<&'a Eqn>,
}

impl<'a, Eqn, S> Stepper for Holder<'a, Eqn, S>
where
    Eqn: OdeEquations<T = f64> + 'a,
    S: OdeSolverMethod<'a, Eqn>,
{
    fn step(&mut self) -> Result<OdeSolverStopReason<f64>, String> {
        self.s.step().map_err(|e| e.to_string())
    }
    fn set_stop(&mut self, t: f64) -> Result<(), String> {
        self.s.set_stop_time(t).map_err(|e| e.to_string())
    }
    fn t(&self) -> f64 {
        self.s.state().t
    }
    fn h(&self) -> f64 {
        self.s.state().h
    }
    fn y(&self) -> Vec<f64> {
        self.s.state().y.clone_as_vec()
    }
    fn back(&mut self, t: f64) -> Result<(), String> {
        self.s.state_mut_back(t).map_err(|e| e.to_string())
    }
    fn set_y(&mut self, y: &[f64]) {
        let st = self.s.state_mut();
        for (i, v) in y.iter().enumerate() {
            st.y.set_index(i, *v);
        }
    }
    fn order(&self) -> usize {
        self.s.order()
    }
    fn stats(&self) -> Value {
        let s = self.s.get_statistics();
        json!({"steps": s.number_of_steps, "errFails": s.number_of_error_test_failures, "newtonFails": s.number_of_nonlinear_solver_fails,
               "newtonIters": s.number_of_nonlinear_solver_iterations, "linSetups": s.number_of_linear_solver_setups})
    }
}

impl Engine {
    /// (re)build the BDF solver at the current (t, y)
    pub(crate) fn start(&mut self) -> Result<(), String> {
        self.stepper = None;
        if let Some(d) = self.dropper.take() {
            d();
        }
        self.m.invalidate();
        // a sheet with nothing that has a state (empty, or only parts with no pressure or position) has no equations:
        // the solver is not started and run() only moves the clock (PLC scans and timed events still happen)
        if self.m.nv == 0 {
            return Ok(());
        }
        let m1 = self.m.clone();
        let m2 = self.m.clone();
        let m3 = self.m.clone();
        let y0 = self.y.clone();
        let nv = self.m.nv;
        let nr = self.m.nr.max(1);
        let has_roots = self.m.nr > 0;
        let t0 = self.t;
        let problem = OdeBuilder::<M>::new()
            .t0(t0)
            .rtol(self.tol)
            .atol(self.atol.clone())
            .h0(1e-6)
            .rhs_implicit(move |x, _p, t, y| m1.rhs(x, t, y), move |x, _p, t, v, y| m2.jac_mul(x, t, v, y))
            .init(move |_p, _t, y| y.copy_from_slice(&y0), nv)
            .root(
                move |x, _p, t, g| {
                    if has_roots {
                        m3.roots(x, t, g)
                    } else {
                        g[0] = 1.0
                    }
                },
                nr,
            )
            .build()
            .map_err(|e| format!("solver setup: {}", e))?;
        let raw = Box::into_raw(Box::new(problem));
        // SAFETY: the problem lives until `dropper` runs, and the solver (which borrows it) is always dropped first.
        let pr: &'static _ = unsafe { &*raw };
        let state = pr.bdf_state::<FaerSparseLU<f64>>().map_err(|e| format!("solver start: {}", e))?;
        // diffsol picks its own first step from the derivatives (h0 above only sets the direction)
        let mut solver = pr.bdf_solver::<FaerSparseLU<f64>>(state).map_err(|e| format!("solver start: {}", e))?;
        // a run is open-ended (the app steps it frame by frame): no step limit per solver start
        *solver.config_mut().as_base_mut().maximum_number_timesteps = usize::MAX;
        self.stepper = Some(Box::new(Holder { s: solver, _p: PhantomData }));
        self.dropper = Some(Box::new(move || unsafe { drop(Box::from_raw(raw)) }));
        self.stop = f64::NAN;
        self.restarts += 1;
        Ok(())
    }

    /// after each accepted solver step
    pub(crate) fn after_step(&mut self) {
        self.steps_total += 1;
    }
}
