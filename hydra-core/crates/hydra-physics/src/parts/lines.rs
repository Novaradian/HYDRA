//! Line parts: hoses, couplings, dryers, custom two-port parts and filters.

use super::*;

impl<'a> Build<'a> {
    // ----- line parts -----
    pub(super) fn passthrough(&self, e: &FEl, h: bool, q0: f64, dp0: f64) -> Option<El> {
        let ks = e.port_keys();
        if ks.len() < 2 {
            return None;
        }
        let id = e.id.as_str();
        if id == "h_qc_disc" || id == "h_plug" || id == "h_blind_plate" {
            return Some(El::new(&e.key, &e.tag, "blocked", vec![]));
        }
        if h && ks.len() == 2 && e.vs("lmodel", "Rated").starts_with("Pipe") {
            return Some(self.line(e));
        }
        let pairs: Vec<(i32, i32)> = (1..ks.len()).map(|i| (e.node(&ks[0]), e.node(&ks[i]))).collect();
        let r = self.rated(e, h, q0, dp0);
        let mut nodes: Vec<i32> = vec![];
        for (a, b) in &pairs {
            for x in [a, b] {
                if !nodes.contains(x) {
                    nodes.push(*x);
                }
            }
        }
        let ix: Vec<(usize, usize)> = pairs.iter().map(|(a, b)| (nodes.iter().position(|x| x == a).unwrap(), nodes.iter().position(|x| x == b).unwrap())).collect();
        let pr = pairs.clone();
        let el = El::new(&e.key, &e.tag, "pass", nodes).flow(move |c, p, _x, out| {
            for (k, (a, b)) in pr.iter().enumerate() {
                let q = r.q(c.dpt, p.g(*a), p.g(*b), 1.0);
                out[ix[k].0] -= q;
                out[ix[k].1] += q;
            }
        });
        let (a, b) = pairs[0];
        Some(el.with_state(move |c, p, _x| json!({"q": r.q(c.dpt, p.g(a), p.g(b), 1.0), "dp": p.g(a) - p.g(b)})))
    }

    pub(super) fn filter(&self, e: &FEl, h: bool) -> Option<El> {
        let ks = e.port_keys();
        let a = ks.first().map(|k| e.node(k)).unwrap_or(-1);
        let b = ks.get(1).map(|k| e.node(k)).unwrap_or(-1);
        let id = e.id.clone();
        if b < 0 && a >= 0 && id == "h_filter_suction" {
            // suction strainer in the tank (one port S): oil comes from the tank (0 bar) through the strainer
            // (Dec 28 fix: the one-port strainer was dropped and the pump drew from a closed line)
            let clog = 1.0 / (1.0 - e.v("clog", 0.0) / 100.0).max(0.01);
            let r = self.rated(e, h, 100.0 / 60000.0, 0.05 * BAR);
            let fl = move |c: &Ctx, ps: f64| r.q(c.dpt, 0.0, ps, 1.0 / clog.sqrt());
            let el = El::new(&e.key, &e.tag, "strainer", vec![a]).flow(move |c, p, _x, out| out[0] = fl(c, p.g(a)));
            return Some(el.with_state(move |c, p, _x| json!({"q": fl(c, p.g(a)), "dp": -p.g(a), "bypass": false})));
        }
        if b < 0 {
            return None;
        }
        let clog = 1.0 / (1.0 - e.v("clog", 0.0) / 100.0).max(0.01);
        let r = self.rated(e, h, if h { 100.0 / 60000.0 } else { 1500.0 / 60000.0 }, (if h { 0.5 } else { 0.1 }) * BAR);
        let byp = e.v("dp", (if h { 3.0 } else { 0.5 }) * BAR);
        let has_by = id.contains("bypass");
        let full = Restr::new(if h { 200.0 / 60000.0 } else { 3000.0 / 60000.0 }, BAR, h);
        let fl = move |c: &Ctx, pa: f64, pb: f64| {
            let mut q = r.q(c.dpt, pa, pb, 1.0 / clog.sqrt());
            if has_by && pa - pb > byp {
                q += full.q(c.dpt, pa, pb, clamp01((pa - pb - byp) / (0.5 * BAR)));
            }
            q
        };
        let el = El::new(&e.key, &e.tag, "pass", vec![a, b]).flow(move |c, p, _x, out| two!(out, fl(c, p.g(a), p.g(b))));
        Some(el.with_state(move |c, p, _x| json!({"q": fl(c, p.g(a), p.g(b)), "dp": p.g(a) - p.g(b), "bypass": p.g(a) - p.g(b) > byp})))
    }

    /// 0.8 pipe / hose model (Automation Studio style line data): length, inner Ø, roughness and wall material.
    /// Flow from the Darcy–Weisbach pressure drop (laminar 64/Re, Haaland turbulent, props::line) at the oil's
    /// viscosity and density now; the line's volume is a capacitance V · (1/Be + 1/K_wall), half at each end.
    pub(super) fn line(&self, e: &FEl) -> El {
        use crate::props::line::{wall_modulus, Pipe};
        let ks = e.port_keys();
        let (a, b) = (e.node(&ks[0]), e.node(&ks[1]));
        let kw = wall_modulus(&e.vs("lmat", "Steel tube")).unwrap_or(e.v("lbw", 0.0));
        let pipe = Pipe { l: e.v("llen", 2.0).max(1e-3), d: e.v("lid", 0.012).max(1e-4), eps: e.v("rough", 1.5e-6).max(0.0), kw };
        let env = self.env.clone();
        let fl = Rc::new(move |pa: f64, pb: f64| pipe.q(pa - pb, env.nu.get().max(1e-8), env.rho.get().max(1.0)));
        let f1 = fl.clone();
        let mut el = El::new(&e.key, &e.tag, "line", vec![a, b]).flow(move |_c, p, _x, out| two!(out, f1(p.g(a), p.g(b))));
        let env2 = self.env.clone();
        el.cap = Some(Box::new(move |c, p, _x, cc| {
            for nn in [a, b] {
                if nn >= 0 {
                    let be = if env2.variable() { env2.beta_at(p.g(nn)) } else { c.beta };
                    cc[nn as usize] += 0.5 * pipe.cap(be);
                }
            }
        }));
        let env3 = self.env.clone();
        el.state = Some(Box::new(move |_c, p, _x| {
            let q = fl(p.g(a), p.g(b));
            let nu = env3.nu.get().max(1e-8);
            let re = pipe.re(q, nu);
            json!({"q": q, "dp": p.g(a) - p.g(b), "v": q / pipe.area(), "Re": re, "f": crate::props::line::f_any(re, pipe.eps / pipe.d)})
        }));
        el
    }
}
