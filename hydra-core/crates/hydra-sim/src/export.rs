//! What the app reads: the state export (pressures, part states, warnings, solver statistics) and flow diagnostics.

use crate::*;

impl Engine {
    pub fn state(&self) -> Value {
        let m = &self.m;
        let n = m.n;
        let ctx = m.ctx.borrow();
        let pv = Pv(&self.y[..n]);
        let els: Vec<Value> = m
            .els
            .iter()
            .enumerate()
            .map(|(k, e)| {
                let xs = &self.y[n + m.off[k]..n + m.off[k] + e.ns];
                let st = e.state.as_ref().map(|f| f(&ctx, &pv, xs)).unwrap_or(Value::Null);
                json!({"key": e.key, "tag": e.tag, "kind": e.kind, "state": st})
            })
            .collect();
        let stats = self.stepper.as_ref().map(|s| s.stats()).unwrap_or(Value::Null);
        json!({"t": self.t, "p": &self.y[..n], "T": self.th.t, "els": els, "warns": self.warns, "error": self.error,
               "issues": self.issues.0.iter().map(|(l, t)| format!("{}:{}", l, t)).collect::<Vec<_>>(),
               "stats": {"solver": stats, "events": self.events, "restarts": self.restarts, "rhs": m.n_rhs.get(), "jac": m.n_jac.get(), "nv": m.nv, "nnz": m.pat.len(), "steps": self.steps_total}, "plc": self.plc.as_ref().map(|p| json!({"scans": p.vm.scans, "fault": p.vm.fault})).unwrap_or(Value::Null)})
    }
}

impl Engine {
    /// 0.8 speed: the state the app needs after every engine step, without what never changes during a run (part keys,
    /// tags, kinds, the build issues): `t`, node pressures `p`, oil temperature `T`, the part states `s` in the order of
    /// `layout()` (null for a part without one), the warnings from number `nw` on (`w`; `nw` = how many the app has),
    /// `error`, and the solver statistics `stats` when asked for. Same numbers as `state()`. `quiet`: only `t`, the new
    /// warnings and `error` (a step whose state nobody reads: the app asks for the state again before it is read).
    pub fn state_lite(&self, nw: usize, with_stats: bool, quiet: bool) -> Value {
        if quiet {
            let w: &[String] = if nw < self.warns.len() { &self.warns[nw..] } else { &[] };
            return json!({"t": self.t, "w": w, "nw": self.warns.len(), "error": self.error, "q": 1});
        }
        let m = &self.m;
        let n = m.n;
        let ctx = m.ctx.borrow();
        let pv = Pv(&self.y[..n]);
        let s: Vec<Value> = m
            .els
            .iter()
            .enumerate()
            .map(|(k, e)| {
                let xs = &self.y[n + m.off[k]..n + m.off[k] + e.ns];
                e.state.as_ref().map(|f| f(&ctx, &pv, xs)).unwrap_or(Value::Null)
            })
            .collect();
        let w: &[String] = if nw < self.warns.len() { &self.warns[nw..] } else { &[] };
        let mut o = json!({"t": self.t, "p": &self.y[..n], "T": self.th.t, "s": s, "w": w, "nw": self.warns.len(), "error": self.error});
        if with_stats {
            let st = self.state();
            o["stats"] = st["stats"].clone();
        }
        o
    }
}

impl Engine {
    /// per part: (tag, nodes, flow out of each node into the part … sign as the part reports), node capacities
    pub fn debug_flows(&self) -> (Vec<(String, Vec<i32>, Vec<f64>)>, Vec<f64>) {
        let m = &self.m;
        let ctx = m.ctx.borrow();
        let pv = Pv(&self.y[..m.n]);
        let mut r = vec![];
        let mut c: Vec<f64> = m.cb.clone();
        for (k, e) in m.els.iter().enumerate() {
            let xs = &self.y[m.n + m.off[k]..m.n + m.off[k] + e.ns];
            let mut out = vec![0.0; e.nodes.len()];
            if let Some(f) = &e.f {
                f(&ctx, &pv, xs, &mut out);
            }
            if let Some(cf) = &e.cap {
                cf(&ctx, &pv, xs, &mut c);
            }
            r.push((format!("{}:{}", e.tag, e.kind), e.nodes.clone(), out));
        }
        (r, c)
    }
}

impl Engine {
    /// The fixed layout the app needs once per run: for every part (same order as `state().els`) its key and its
    /// nodes, the order in which `flows()` reports its port flows.
    pub fn layout(&self) -> Value {
        let m = &self.m;
        json!({"n": m.n, "els": m.els.iter().map(|e| json!({"key": e.key, "kind": e.kind, "nodes": e.nodes})).collect::<Vec<_>>()})
    }

    /// What the screen draws, from the current (t, y), in one compact call:
    /// * `q`: per part (same order as `state().els`), the flow it sends into each of its nodes (m³/s oil, kg/s air;
    ///   + = into the node, − = out of the node into the part), one value per entry of its `nodes`;
    /// * `c`: per part, the capacity it adds at its nodes as `[node, C]` pairs (chambers, accumulators, receivers …),
    ///   empty for parts without a chamber; `C`: every node's total capacity (base volume + parts);
    /// * `sto`: per node, the rate the node stores oil (air): C·dp/dt = its net inflow through the cavitation gate;
    /// * `heat`: heat generated over the last accepted step (W).
    pub fn flows(&self) -> Value {
        let m = &self.m;
        let n = m.n;
        let ctx = m.ctx.borrow();
        let pv = Pv(&self.y[..n]);
        let mut q: Vec<Value> = Vec::with_capacity(m.els.len());
        let mut caps: Vec<Value> = Vec::with_capacity(m.els.len());
        let mut f = vec![0.0; n];
        let mut ctot: Vec<f64> = m.cb.clone();
        if m.varb {
            for i in 0..n {
                if m.hyd[i] {
                    ctot[i] = m.vbase[i] / m.env.beta_at(self.y[i]) + m.cwall[i];
                }
            }
        }
        let mut one = vec![0.0; n];
        for (k, e) in m.els.iter().enumerate() {
            let xs = &self.y[n + m.off[k]..n + m.off[k] + e.ns];
            let mut out = vec![0.0; e.nodes.len()];
            if let Some(ff) = &e.f {
                ff(&ctx, &pv, xs, &mut out);
            }
            for (a, &nn) in e.nodes.iter().enumerate() {
                if nn >= 0 {
                    f[nn as usize] += out[a];
                }
            }
            q.push(json!(out));
            if let Some(cf) = &e.cap {
                one.iter_mut().for_each(|v| *v = 0.0);
                cf(&ctx, &pv, xs, &mut one);
                let mut pairs: Vec<Value> = vec![];
                for (i, &v) in one.iter().enumerate() {
                    if v != 0.0 {
                        pairs.push(json!([i, v]));
                        ctot[i] += v;
                    }
                }
                caps.push(json!(pairs));
            } else {
                caps.push(json!([]));
            }
        }
        let lo = m.cav_lo.get();
        let sto: Vec<f64> = (0..n).map(|i| if m.hyd[i] && f[i] < 0.0 { f[i] * cav_at(self.y[i], lo).0 } else { f[i] }).collect();
        json!({"t": self.t, "q": q, "c": caps, "C": ctot, "sto": sto, "heat": self.heat})
    }
}
