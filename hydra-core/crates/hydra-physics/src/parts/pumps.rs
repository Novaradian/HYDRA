//! Pumps, compressors and vacuum pumps.

use super::*;

impl<'a> Build<'a> {
    // ----- pumps and compressors -----
    pub(super) fn pump(&self, e: &FEl, h: bool) -> Vec<El> {
        let id = e.id.clone();
        if !h {
            if id == "p_vacpump" {
                let a = e.node("V");
                let c = c_of_qn(e.v("q", 100.0 / 60000.0));
                let pv = e.v("pvac", -0.95 * BAR);
                let mut el = El::new(&e.key, &e.tag, "vacpump", vec![a]).flow(move |_c, p, _x, out| out[0] = -sonic(c, p.g(a), pv).max(0.0));
                el.no_heat = true;
                return vec![el];
            }
            let a = e.node("1");
            let qm = RHO0 * e.v("q", 300.0 / 60000.0);
            let pmax = e.v("pmax", 8.0 * BAR);
            let band = e.v("band", BAR);
            let on = Rc::new(Cell::new(true));
            let (o1, o2, o3, o4) = (on.clone(), on.clone(), on.clone(), on.clone());
            let q = move |p: &Pv, on: bool| if on { qm * clamp01((pmax + 0.05 * BAR - p.g(a)) / (0.2 * BAR)) } else { 0.0 };
            let mut el = El::new(&e.key, &e.tag, "compressor", vec![a]).flow(move |_c, p, _x, out| out[0] = q(p, o1.get()));
            el.no_heat = true;
            el.nr = 1;
            el.roots = Some(Box::new(move |_c, p, _x, g| {
                let pa = p.g(a);
                g[0] = if o2.get() { pmax - pa } else { pa - (pmax - band) };
            }));
            el.disc = Some(Box::new(move |_c, p, _x, _w, fired| {
                let pa = if a >= 0 { p.g(a) } else { 0.0 };
                let was = o3.get();
                if fired == Some(0) {
                    o3.set(!was);
                } else if pa >= pmax - 1e-6 {
                    o3.set(false)
                } else if pa <= pmax - band + 1e-6 {
                    o3.set(true)
                }
                was != o3.get()
            }));
            el.state = Some(Box::new(move |_c, p, _x| json!({"on": o4.get(), "q": q(p, o4.get())})));
            return vec![el];
        }
        let ev = e.v("ev", 95.0) / 100.0;
        let em = e.v("em", 90.0) / 100.0;
        let pstall = e.v("pstall", 350.0 * BAR);
        let n = Rc::new(Cell::new(e.v("n", 1450.0)));
        let disp = Rc::new(Cell::new(e.v("disp", 100.0) / 100.0));
        let var_p = id.contains("var") || id.contains("pc");
        let b_out = e.vs("dir", "A out").starts_with('B');
        let pairs: Vec<(&str, &str, f64)> = if id == "h_double_pump" {
            vec![("S1", "P1", e.v("vg", 25e-6)), ("S2", "P2", e.v("vg2", 8e-6))]
        } else if e.ports.contains_key("P") {
            vec![("S", "P", e.v("vg", 16e-6))]
        } else if b_out {
            vec![("A", "B", e.v("vg", 16e-6))]
        } else {
            vec![("B", "A", e.v("vg", 16e-6))]
        };
        let pc = if id == "h_pump_pc" || id == "h_pump_var_ctrl" { e.v("pc", 180.0 * BAR) } else { 0.0 };
        let pcb = e.v("pcb", 6.0 * BAR);
        let leak_g = e.v("leak", 0.0) / (100.0 * BAR);
        // 0.8 technical preferences (Automation Studio style): efficiency curves ηv(Δp), ηhm(Δp) at the rated speed, or a
        // laminar leakage coefficient; and the compensator's response time (displacement follows with a first-order lag)
        let curves = e.vs("effm", "Constant").starts_with("Curve");
        let perf = if curves { Some(Rc::new(perf_of(e, ev, em))) } else { None };
        let pctau = if pc > 0.0 { e.v("pctau", 0.0) } else { 0.0 };
        let mut out = vec![];
        for (kx, (si, so, vg)) in pairs.into_iter().enumerate() {
            let (a, b, l) = (e.node(si), e.node(so), e.node("L"));
            if perf.is_some() || pctau > 0.0 {
                out.push(self.pump_tp(e, if kx > 0 { format!("{}:{}", e.key, so) } else { e.key.clone() }, kx, (a, b, l), vg, (n.clone(), disp.clone()), perf.clone(), (pc, pcb, pctau), pstall, leak_g, em, ev, var_p));
                continue;
            }
            let (n1, d1) = (n.clone(), disp.clone());
            let qof = Rc::new(move |c: &Ctx, pb: f64| {
                let mut q = vg * n1.get() / 60.0 * d1.get() * (1.0 - (1.0 - ev) * pb.max(0.0) / (200.0 * BAR) / c.vf).max(0.0);
                if pc > 0.0 {
                    q *= clamp01((pc - pb) / pcb);
                }
                q *= clamp01((pstall - pb) / (0.03 * pstall + BAR));
                q
            });
            let (q1, q2, q3) = (qof.clone(), qof.clone(), qof.clone());
            let mut el = El::new(&if kx > 0 { format!("{}:{}", e.key, so) } else { e.key.clone() }, &e.tag, "pump", vec![a, b, l]).flow(move |c, p, _x, out| {
                let pb = p.g(b);
                let q = q1(c, pb);
                out[0] = -q;
                out[1] = q;
                if l >= 0 && leak_g != 0.0 {
                    let lk = leak_g / c.vf * (pb - p.g(l)).max(0.0);
                    out[1] -= lk;
                    out[2] += lk;
                }
            });
            el.no_heat = true;
            let tag = e.tag.clone();
            el.post = Some(Box::new(move |c, p, _x, _dt, acc| {
                let pb = p.g(b);
                let q = q2(c, pb);
                if pb > pstall * 0.98 {
                    acc.warns.push(format!("Pump {} stalls at {} — no pressure relief on its outlet", tag, fmt_p(pstall)));
                }
                if b >= 0 && c.hyd[b as usize] && pb > 0.0 {
                    acc.heat += q * (pb - p.g(a)) * (1.0 / em - 1.0);
                }
            }));
            el.state = Some(Box::new(move |c, p, _x| json!({"q": q3(c, p.g(b))})));
            if kx == 0 {
                el.live.push(if var_p { Live { name: "disp".into(), cell: disp.clone() } } else { Live { name: "n".into(), cell: n.clone() } });
            }
            out.push(el);
        }
        out
    }

    /// 0.8: a hydraulic pump with performance curves / leakage coefficient and / or a compensator with a response time.
    ///   delivery  Q = Vg · n · disp · ε − Q_L(Δp)        (ε compensator displacement share; Q_L see props::efficiency)
    ///   torque    T = Vg · disp · ε · Δp / (2π ηhm(Δp)),  input power P = T · ω,  heat = P − Q · Δp
    ///   compensator  dε/dt = (clamp01((pc − p) / band) − ε) / τ      (ε = the static share when τ = 0)
    #[allow(clippy::too_many_arguments)]
    fn pump_tp(&self, e: &FEl, key: String, kx: usize, (a, b, l): (i32, i32, i32), vg: f64, (n, disp): (Rc<Cell<f64>>, Rc<Cell<f64>>), perf: Option<Rc<Perf>>,
               (pc, pcb, tau): (f64, f64, f64), pstall: f64, leak_g: f64, em: f64, ev: f64, var_p: bool) -> El {
        let dynamic = tau > 0.0;
        let pf = perf.unwrap_or_else(|| Rc::new(Perf { ev: None, em: None, nr: e.v("n", 1450.0) / 60.0, kl: 0.0, ev0: ev, em0: em }));
        let curves = pf.ev.is_some() || pf.em.is_some() || pf.kl > 0.0;
        // (geometric flow, leak, effective displacement share) at the outlet pressure pb, suction pa, compensator state eps
        let (n1, d1, pf1) = (n.clone(), disp.clone(), pf.clone());
        let core = Rc::new(move |c: &Ctx, pa: f64, pb: f64, eps: f64| -> (f64, f64, f64) {
            let mut sh = d1.get();
            if pc > 0.0 {
                sh *= if dynamic { eps.clamp(0.0, 1.0) } else { clamp01((pc - pb) / pcb) };
            }
            sh *= clamp01((pstall - pb) / (0.03 * pstall + BAR));
            let qg = vg * n1.get() / 60.0 * sh;
            let dp = (pb - pa).max(0.0);
            let lk = if curves { pf1.leak(vg, dp, c.vf) } else { qg * (1.0 - ev) * pb.max(0.0) / (200.0 * BAR) / c.vf };
            (qg, lk.min(qg.max(0.0)), sh)
        });
        let st = move |x: &[f64]| if dynamic { x[0] } else { 1.0 };
        let c1 = core.clone();
        let mut el = El::new(&key, &e.tag, "pump", vec![a, b, l]).flow(move |c, p, x, out| {
            let (pa, pb) = (p.g(a), p.g(b));
            let (qg, lk, _) = c1(c, pa, pb, st(x));
            let q = (qg - lk).max(0.0);
            out[0] = -q;
            out[1] = q;
            if l >= 0 && leak_g != 0.0 {
                let lk = leak_g / c.vf * (pb - p.g(l)).max(0.0);
                out[1] -= lk;
                out[2] += lk;
            }
        });
        if dynamic {
            el.ns = 1;
            el.x0 = vec![1.0];
            el.atol = vec![1e-4];
            el.deriv = Some(Box::new(move |_c, p, x, dx| {
                let tgt = clamp01((pc - p.g(b)) / pcb);
                dx[0] = (tgt - x[0]) / tau;
            }));
        }
        el.no_heat = true;
        let tag = e.tag.clone();
        let (c2, n2, pf2) = (core.clone(), n.clone(), pf.clone());
        let torque = Rc::new(move |c: &Ctx, pa: f64, pb: f64, eps: f64| -> (f64, f64, f64, f64) {
            let (qg, lk, sh) = c2(c, pa, pb, eps);
            let dp = (pb - pa).max(0.0);
            let ehm = pf2.eta_hm(dp);
            let t = crate::props::efficiency::pump_torque(vg * sh, dp, ehm);
            (t, t * 2.0 * std::f64::consts::PI * n2.get() / 60.0, (qg - lk).max(0.0), ehm)
        });
        let t1 = torque.clone();
        el.post = Some(Box::new(move |c, p, x, _dt, acc| {
            let (pa, pb) = (p.g(a), p.g(b));
            let (_, pin, q, _) = t1(c, pa, pb, st(x));
            if pb > pstall * 0.98 {
                acc.warns.push(format!("Pump {} stalls at {} — no pressure relief on its outlet", tag, fmt_p(pstall)));
            }
            if b >= 0 && c.hyd[b as usize] && pb > 0.0 {
                acc.heat += (pin - q * (pb - pa)).max(0.0);
            }
        }));
        let t2 = torque.clone();
        let c3 = core.clone();
        el.state = Some(Box::new(move |c, p, x| {
            let (pa, pb) = (p.g(a), p.g(b));
            let (t, pin, q, ehm) = t2(c, pa, pb, st(x));
            let (qg, _, _) = c3(c, pa, pb, st(x));
            json!({"q": q, "T": t, "Pin": pin, "ev": if qg > 0.0 { q / qg } else { 0.0 }, "ehm": ehm, "eps": st(x)})
        }));
        if kx == 0 {
            el.live.push(if var_p { Live { name: "disp".into(), cell: disp } } else { Live { name: "n".into(), cell: n } });
        }
        el
    }
}

/// pump / motor performance curves of a placed part (field values: tables in Pa and %, rated speed in rpm)
pub(super) fn perf_of(e: &FEl, ev: f64, em: f64) -> Perf {
    let pct = |k: &str| e.table(k).map(|t| crate::props::clean_table(t.into_iter().map(|(x, y)| (x, y / 100.0)).collect()));
    Perf { ev: pct("evtab"), em: pct("emtab"), nr: e.v("nrate", e.v("n", 1450.0)) / 60.0, kl: e.v("kleak", 0.0) / 60000.0 / BAR, ev0: ev, em0: em }
}
