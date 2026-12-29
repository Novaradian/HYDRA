//! Time stepping with events: the run loop (PLC scans, timed events, root crossings, hmax pieces), the
//! discrete updates of every part, the per-step post pass (heat, warnings, oil temperature) and solver restarts.

use crate::*;

impl Engine {
    pub(crate) fn world(&self, y: &[f64]) -> World {
        let mut w = World::default();
        for (k, e) in self.m.els.iter().enumerate() {
            if e.kind == "actuator" {
                w.act.insert(e.tag.clone(), (y[self.m.n + self.m.off[k]], e.stroke));
            }
        }
        w
    }

    /// discrete updates of every part at the current (t, y); true when anything changed
    pub(crate) fn discrete(&mut self, fired: Option<usize>) -> bool {
        let m = self.m.clone();
        let w = self.world(&self.y);
        let mut ctx = m.ctx.borrow_mut();
        ctx.t = self.t;
        let n = m.n;
        let (p, xs) = self.y.split_at_mut(n);
        let pv = Pv(p);
        let mut changed = false;
        // which part's root fired
        let mut fe: Option<(usize, usize)> = None;
        if let Some(gi) = fired {
            for (k, e) in m.els.iter().enumerate() {
                if e.nr > 0 && gi >= m.roff[k] && gi < m.roff[k] + e.nr {
                    fe = Some((k, gi - m.roff[k]));
                }
            }
        }
        for (k, e) in m.els.iter().enumerate() {
            if let Some(d) = &e.disc {
                let o = m.off[k];
                let f = match fe {
                    Some((kk, li)) if kk == k => Some(li),
                    _ => None,
                };
                if d(&ctx, &pv, &mut xs[o..o + e.ns], &w, f) {
                    changed = true;
                }
            }
        }
        changed
    }

    pub(crate) fn post(&mut self, dt: f64) {
        let m = self.m.clone();
        let n = m.n;
        let mut acc = Acc::default();
        {
            let ctx = m.ctx.borrow();
            let pv = Pv(&self.y[..n]);
            let mut out = vec![];
            for (k, e) in m.els.iter().enumerate() {
                let xs = &self.y[n + m.off[k]..n + m.off[k] + e.ns];
                let skip = e.no_heat || matches!(e.kind, "pump" | "actuator" | "motor" | "tank" | "accumulator" | "thermal");
                if !skip {
                    if let Some(ff) = &e.f {
                        out.clear();
                        out.resize(e.nodes.len(), 0.0);
                        ff(&ctx, &pv, xs, &mut out);
                        let mut w = 0.0;
                        for (a, &nn) in e.nodes.iter().enumerate() {
                            if nn >= 0 && m.hyd[nn as usize] {
                                w -= out[a] * pv.g(nn);
                            }
                        }
                        if w > 0.0 {
                            acc.heat += w;
                        }
                    }
                }
                if let Some(pf) = &e.post {
                    pf(&ctx, &pv, xs, dt, &mut acc);
                }
            }
        }
        for w in acc.warns {
            if !self.warns.contains(&w) {
                self.warns.push(w);
            }
        }
        self.heat = acc.heat;
        if self.th.vol > 0.0 && dt > 0.0 {
            self.th.t += dt * (acc.heat - self.th.kamb * (self.th.t - self.th.tamb)) / self.th.cth;
            let mut ctx = m.ctx.borrow_mut();
            ctx.temp = self.th.t;
            ctx.vf = vf_of(self.th.t);
            // 0.8 fluid preset: viscosity, density and the cavitation limit follow the oil temperature
            m.env.set_temp(self.th.t, ctx.vf);
            let fl = m.env.fl.borrow();
            if fl.f.is_some() {
                ctx.vf = fl.vf().unwrap_or(ctx.vf);
                ctx.rho = fl.rho().unwrap_or(ctx.rho);
                if let Some(lo) = fl.cav_p() {
                    m.cav_lo.set(lo);
                }
            }
            drop(fl);
            ctx.dpt = 0.15 * BAR * (ctx.vf * ctx.vf).clamp(0.1, 20.0);
        }
        for i in 0..n {
            if self.y[i] > self.max_p_seen {
                self.max_p_seen = self.y[i];
            }
        }
    }

    pub(crate) fn next_event(&self) -> f64 {
        let mut t = self.plc_next();
        let ctx = self.m.ctx.borrow();
        for e in &self.m.els {
            if let Some(nf) = &e.next {
                if let Some(x) = nf(&ctx) {
                    if x < t {
                        t = x;
                    }
                }
            }
        }
        t
    }

    pub(crate) fn note_event(&mut self) {
        self.events += 1;
        self.ev_window.push(self.t);
        let t0 = self.t - 0.01;
        self.ev_window.retain(|&x| x >= t0);
        if self.ev_window.len() > 50 && !self.chatter {
            self.chatter = true;
            self.warns.push(format!("Chatter: more than 50 switching events within 10 ms near t = {:.4} s", self.t));
        }
    }

    /// advance the simulation by `dt` seconds
    pub fn run(&mut self, dt: f64) -> Result<(), String> {
        if let Some(e) = &self.error {
            return Err(e.clone());
        }
        let t_end = self.t + dt;
        let mut guard = 0u64;
        let mut tiny = 0u32;
        while self.t < t_end - 1e-12 {
            guard += 1;
            if guard > 5_000_000 {
                return Err("too many steps".into());
            }
            // a PLC scan due exactly now
            if self.plc_due()? {
                self.note_event();
                self.restart()?;
            }
            // stopped at a PLC breakpoint: time stands still at the scan until the host resumes
            if self.plc_paused() {
                return Ok(());
            }
            // a valve due to shift (or a timer) exactly now
            let ne = self.next_event();
            if ne <= self.t + 1e-12 {
                let ch = self.discrete(None);
                self.note_event();
                if ch {
                    self.restart()?;
                    continue;
                }
            }
            // next stop: the end of this call or the next event, cut into hmax pieces without leaving a sliver
            // (a sliver step a few ulp long would reset the solver's step size to almost nothing)
            let cand = t_end.min(ne);
            let rem = cand - self.t;
            let ts = if rem <= self.hmax * 1.000001 { cand } else if rem < 2.0 * self.hmax { self.t + rem / 2.0 } else { self.t + self.hmax };
            if self.stepper.is_none() {
                self.t = ts;
                continue;
            }
            let s = self.stepper.as_mut().unwrap();
            if self.stop.is_nan() || ts < self.stop - 1e-15 || self.stop <= self.t + 1e-15 {
                if ts > s.t() + 1e-15 {
                    s.set_stop(ts)?;
                    self.stop = ts;
                }
            }
            let t_prev = self.t;
            let r = match s.step() {
                Ok(r) => r,
                Err(e) => {
                    let msg = format!("The solver could not continue at t = {:.6} s: {}", self.t, e);
                    self.error = Some(msg.clone());
                    return Err(msg);
                }
            };
            let mut fired = None;
            let mut at_stop = false;
            match r {
                OdeSolverStopReason::RootFound(tr, idx) => {
                    s.back(tr)?;
                    fired = Some(idx);
                }
                OdeSolverStopReason::TstopReached => {
                    self.stop = f64::NAN;
                    at_stop = true;
                }
                OdeSolverStopReason::InternalTimestep => {}
            }
            self.t = s.t();
            self.y = s.y();
            self.after_step();
            let s = self.stepper.as_mut().unwrap();
            if s.h().abs() < 1e-9 && self.t - t_prev < 1e-9 && fired.is_none() && !at_stop { tiny += 1; } else { tiny = 0; }
            if tiny > 200 {
                if std::env::var("HC_DEBUG").is_ok() { eprintln!("tiny step: t_prev={t_prev:.17} t={:.17} h={:e} stop={:.17} t_end={t_end:.17} ts={ts:.17}", self.t, s.h(), self.stop); }
                let msg = format!("The solver step fell below 1 ns at t = {:.6} s (the circuit does not converge here)", self.t);
                self.error = Some(msg.clone());
                return Err(msg);
            }
            self.post(self.t - t_prev);
            let ch = self.discrete(fired);
            if fired.is_some() || ch {
                self.note_event();
                self.restart()?;
            } else if self.stepper.as_ref().map(|s| s.h() < 0.0).unwrap_or(false) {
                // diffsol can end a step a few ulp past its stop time without reporting the stop, and then aims its next
                // step backwards (negative h) at that stop; the next stop time set would then be refused ("stop time is
                // less than current state time"). Start the solver again from here so it steps forward.
                self.stop = f64::NAN;
                self.restart()?;
            }
        }
        // a scan due exactly at the end of this call runs now, before the host changes anything (as v0.8.0 did)
        if self.plc_due()? {
            self.note_event();
            self.restart()?;
        }
        Ok(())
    }

    pub(crate) fn restart(&mut self) -> Result<(), String> {
        // the parts changed mode: start the solver again from here (order 1, small first step)
        self.start()
    }
}
