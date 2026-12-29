//! Pressure valves (relief, reducing, sequence, counterbalance …), regulators, accumulator charging valves, compensators.

use super::*;

impl<'a> Build<'a> {
    // ----- pressure valves -----
    pub(super) fn pressure_valve(&self, e: &FEl, h: bool) -> Option<El> {
        let id = e.id.clone();
        let set = Rc::new(Cell::new(e.v("set", if h { 100.0 * BAR } else { 6.0 * BAR })));
        let live = Live { name: "set".into(), cell: set.clone() };
        let qr = e.v("q", if h { 120.0 / 60000.0 } else { 1500.0 / 60000.0 });
        let band = if h { (0.2 * BAR).max(e.v("dpr", 5.0 * BAR)) } else { e.v("band", 0.25 * BAR) };
        let r = Restr::new(qr, if h { band } else { BAR }, h);
        let ratio = e.v("ratio", 3.0);
        let tau = e.v("presp", 0.0);
        let (pp, tt, aa, xx) = (e.node("P"), e.node("T"), e.node("A"), e.node("X"));
        let wrap = |mut el: El| {
            el.live.push(live.clone());
            Some(el)
        };
        if !h {
            if e.ports.contains_key("2") {
                return Some(self.regulator(e));
            }
            let a = e.node("1");
            let c = c_of_qn(qr);
            let s1 = set.clone();
            return wrap(El::new(&e.key, &e.tag, "pressure", vec![a]).flow(move |_c, p, _x, out| {
                let o = clamp01((p.g(a) - s1.get()) / band);
                out[0] = -sonic(c * o, p.g(a), 0.0);
            }));
        }
        let g = qr / band;
        if id.contains("relief_cross") {
            let (a, b, a1, b1) = (e.node("A"), e.node("B"), e.node("A1"), e.node("B1"));
            let thru = Restr::new(300.0 / 60000.0, 0.5 * BAR, true);
            let s1 = set.clone();
            return wrap(El::new(&e.key, &e.tag, "pressure", vec![a, b, a1, b1]).flow(move |c, p, _x, out| {
                let t1 = thru.q(c.dpt, p.g(a), p.g(a1), 1.0);
                let t2 = thru.q(c.dpt, p.g(b), p.g(b1), 1.0);
                out[0] -= t1;
                out[2] += t1;
                out[1] -= t2;
                out[3] += t2;
                let d1 = p.g(a) - p.g(b) - s1.get();
                let d2 = p.g(b) - p.g(a) - s1.get();
                let q1 = if d1 > 0.0 { g * d1 } else { 0.0 };
                let q2 = if d2 > 0.0 { g * d2 } else { 0.0 };
                out[0] -= q1 - q2;
                out[1] += q1 - q2;
            }));
        }
        if id == "h_reducing3" {
            let s1 = set.clone();
            let fl = Rc::new(move |c: &Ctx, p: &Pv| {
                let pa = p.g(aa);
                let o = clamp01((s1.get() - pa) / band);
                let q = r.q(c.dpt, p.g(pp), pa, o).max(0.0);
                let ro = clamp01((pa - s1.get() - 0.3 * band) / band);
                let qr2 = if ro > 0.0 && tt >= 0 { r.q(c.dpt, pa, p.g(tt), ro).max(0.0) } else { 0.0 };
                (q, qr2)
            });
            let f2 = fl.clone();
            let el = El::new(&e.key, &e.tag, "pressure", vec![pp, aa, tt]).flow(move |c, p, _x, out| {
                let (q, q2) = fl(c, p);
                out[0] -= q;
                out[1] += q - q2;
                out[2] += q2;
            });
            return wrap(el.with_state(move |c, p, _x| { let (q, rel) = f2(c, p); json!({"q": q, "rel": rel}) }));
        }
        if id.contains("reduc") {
            let chk = id.contains("check");
            let s1 = set.clone();
            let fl = Rc::new(move |c: &Ctx, ppv: f64, pa: f64| {
                let o = clamp01((s1.get() - pa) / band);
                let mut q = r.q(c.dpt, ppv, pa, o);
                if q < 0.0 {
                    q = 0.0
                }
                if chk && pa > ppv + 0.5 * BAR {
                    q += r.q(c.dpt, ppv, pa, clamp01((pa - ppv - 0.5 * BAR) / (0.5 * BAR)))
                }
                q
            });
            if tau > 0.0 {
                // 0.8 response time: the opening follows its static value with a first-order lag
                let s2 = set.clone();
                let fl = Rc::new(move |c: &Ctx, ppv: f64, pa: f64, x: f64| {
                    let mut q = r.q(c.dpt, ppv, pa, x.clamp(0.0, 1.0)).max(0.0);
                    if chk && pa > ppv + 0.5 * BAR {
                        q += r.q(c.dpt, ppv, pa, clamp01((pa - ppv - 0.5 * BAR) / (0.5 * BAR)))
                    }
                    q
                });
                let f2 = fl.clone();
                let mut el = El::new(&e.key, &e.tag, "pressure", vec![pp, aa]).flow(move |c, p, x, out| two!(out, fl(c, p.g(pp), p.g(aa), x[0])));
                lag(&mut el, tau, 1.0, move |p: &Pv, _x: f64| clamp01((s2.get() - p.g(aa)) / band));
                return wrap(el.with_state(move |c, p, x| json!({"q": f2(c, p.g(pp), p.g(aa), x[0]), "open": x[0]})));
            }
            let f2 = fl.clone();
            let el = El::new(&e.key, &e.tag, "pressure", vec![pp, aa]).flow(move |c, p, _x, out| two!(out, fl(c, p.g(pp), p.g(aa))));
            return wrap(el.with_state(move |c, p, _x| json!({"q": f2(c, p.g(pp), p.g(aa))})));
        }
        if id.contains("sequence") || id.contains("unloading") {
            let out_ = if id.contains("unloading") { tt } else { aa };
            let pil = if xx >= 0 && (id.contains("ext") || id.contains("unloading")) { xx } else { pp };
            let chk = id.contains("check");
            let s1 = set.clone();
            let fl = Rc::new(move |c: &Ctx, p: &Pv| {
                let o = clamp01((p.g(pil) - s1.get()) / band);
                let mut q = r.q(c.dpt, p.g(pp), p.g(out_), o);
                if chk && p.g(out_) > p.g(pp) + 0.5 * BAR {
                    q += r.q(c.dpt, p.g(pp), p.g(out_), clamp01((p.g(out_) - p.g(pp) - 0.5 * BAR) / (0.5 * BAR)))
                }
                q
            });
            if tau > 0.0 {
                let s3 = set.clone();
                let fl = Rc::new(move |c: &Ctx, p: &Pv, x: f64| {
                    let mut q = r.q(c.dpt, p.g(pp), p.g(out_), x.clamp(0.0, 1.0));
                    if chk && p.g(out_) > p.g(pp) + 0.5 * BAR {
                        q += r.q(c.dpt, p.g(pp), p.g(out_), clamp01((p.g(out_) - p.g(pp) - 0.5 * BAR) / (0.5 * BAR)))
                    }
                    q
                });
                let f2 = fl.clone();
                let mut el = El::new(&e.key, &e.tag, "pressure", vec![pp, out_, pil]).flow(move |c, p, x, out| two!(out, fl(c, p, x[0])));
                lag(&mut el, tau, 0.0, move |p: &Pv, _x: f64| clamp01((p.g(pil) - s3.get()) / band));
                return wrap(el.with_state(move |c, p, x| json!({"q": f2(c, p, x[0]), "open": x[0]})));
            }
            let f2 = fl.clone();
            let s2 = set.clone();
            let el = El::new(&e.key, &e.tag, "pressure", vec![pp, out_, pil]).flow(move |c, p, _x, out| two!(out, fl(c, p)));
            return wrap(el.with_state(move |c, p, _x| json!({"q": f2(c, p), "open": clamp01((p.g(pil) - s2.get()) / band)})));
        }
        if id == "h_counterbal_dual" {
            let (a, b, a1, b1) = (e.node("A"), e.node("B"), e.node("A1"), e.node("B1"));
            let s1 = set.clone();
            let half = Rc::new(move |c: &Ctx, p: &Pv, v: i32, cc: i32, x: i32| {
                let mut q = 0.0;
                if p.g(v) - p.g(cc) > 0.5 * BAR {
                    q += r.q(c.dpt, p.g(v), p.g(cc), 1.0) * clamp01((p.g(v) - p.g(cc) - 0.5 * BAR) / BAR)
                }
                let o = clamp01((p.g(cc) + ratio * p.g(x) - s1.get()) / band);
                if o > 0.0 {
                    q -= r.q(c.dpt, p.g(cc), p.g(v), o).max(0.0)
                }
                q
            });
            let h2 = half.clone();
            let el = El::new(&e.key, &e.tag, "pressure", vec![a, b, a1, b1]).flow(move |c, p, _x, out| {
                let qa = half(c, p, a, a1, b);
                let qb = half(c, p, b, b1, a);
                out[0] -= qa;
                out[2] += qa;
                out[1] -= qb;
                out[3] += qb;
            });
            return wrap(el.with_state(move |c, p, _x| json!({"a": h2(c, p, a, a1, b), "b": h2(c, p, b, b1, a)})));
        }
        if id.contains("counterbal") || id.contains("overcentre") {
            let oc = id == "h_overcentre";
            let a = if oc { e.node("V") } else { e.node("1") };
            let b = if oc { e.node("C") } else { e.node("2") };
            let x = if oc { xx } else { -1 };
            let s1 = set.clone();
            let fl = Rc::new(move |c: &Ctx, p: &Pv| {
                let mut q = 0.0;
                if p.g(a) - p.g(b) > 0.5 * BAR {
                    q += r.q(c.dpt, p.g(a), p.g(b), 1.0) * clamp01((p.g(a) - p.g(b) - 0.5 * BAR) / BAR)
                }
                let o = clamp01((p.g(b) + if x >= 0 { ratio * p.g(x) } else { 0.0 } - s1.get()) / band);
                if o > 0.0 {
                    q -= r.q(c.dpt, p.g(b), p.g(a), o).max(0.0)
                }
                q
            });
            let f2 = fl.clone();
            let el = El::new(&e.key, &e.tag, "pressure", vec![a, b, x]).flow(move |c, p, _x, out| two!(out, fl(c, p)));
            return wrap(el.with_state(move |c, p, _x| json!({"q": f2(c, p)})));
        }
        if pp < 0 && tt < 0 {
            return None;
        }
        let vented = xx >= 0 && self.c.deg[xx as usize] > 1;
        let ventp = e.v("ventp", 3.0 * BAR);
        let s1 = set.clone();
        let eff = move |p: &Pv| if vented { s1.get().min(p.g(xx) + ventp) } else { s1.get() };
        let eff = Rc::new(eff);
        // 0.8 relief data (Automation Studio style): override curve (rise above the cracking pressure versus flow),
        // response time (opening lag) and hysteresis (it re-seats below the cracking pressure)
        let ovt = if e.vs("ovm", "Linear").starts_with("Curve") { e.table("ovtab").map(crate::props::clean_table) } else { None };
        let hyst = (e.v("hyst", 0.0) / 100.0).clamp(0.0, 0.5);
        let tau_r = if hyst > 0.0 && tau <= 0.0 { 0.002 } else { tau };
        if ovt.is_some() || tau_r > 0.0 {
            let ovt = Rc::new(ovt);
            let o1 = ovt.clone();
            let qs = Rc::new(move |d: f64| if d <= 0.0 { 0.0 } else { match o1.as_ref() { Some(t) => super::valves::curve_flow(t, d).max(0.0), None => g * d } });
            let (q1, e3, s4) = (qs.clone(), eff.clone(), set.clone());
            // opening share x of the rated flow; while open it closes only below set · (1 − hysteresis)
            let target = Rc::new(move |p: &Pv, x: f64| {
                let sh = crate::props::smooth(x / 1e-3);
                q1(p.g(pp) - p.g(tt) - (e3(p) - hyst * s4.get() * sh)) / qr
            });
            if tau_r > 0.0 {
                let flow = move |p: &Pv, x: f64| { let dpv = p.g(pp) - p.g(tt); qr * x.max(0.0) * clamp01(dpv / (0.2 * BAR)) + 1e-15 * dpv };
                let mut el = El::new(&e.key, &e.tag, "pressure", vec![pp, tt, xx]).flow(move |_c, p, x, out| two!(out, flow(p, x[0])));
                let t2 = target.clone();
                lag(&mut el, tau_r, 0.0, move |p: &Pv, x: f64| t2(p, x));
                return wrap(el.with_state(move |_c, p, x| json!({"q": flow(p, x[0]), "open": x[0]})));
            }
            let t3 = target.clone();
            let flow = Rc::new(move |p: &Pv| { let dpv = p.g(pp) - p.g(tt); let x = t3(p, 0.0); if x > 0.0 { qr * x } else { 1e-15 * dpv } });
            let fw = flow.clone();
            let el = El::new(&e.key, &e.tag, "pressure", vec![pp, tt, xx]).flow(move |_c, p, _x, out| two!(out, fw(p)));
            return wrap(el.with_state(move |_c, p, _x| json!({"q": flow(p).max(0.0)})));
        }
        let e2 = eff.clone();
        let el = El::new(&e.key, &e.tag, "pressure", vec![pp, tt, xx]).flow(move |_c, p, _x, out| {
            let d = p.g(pp) - p.g(tt) - eff(p);
            let q = if d > 0.0 { g * d } else { 1e-15 * (p.g(pp) - p.g(tt)) };
            two!(out, q)
        });
        wrap(el.with_state(move |_c, p, _x| {
            let d = p.g(pp) - p.g(tt) - e2(p);
            json!({"q": if d > 0.0 { g * d } else { 0.0 }})
        }))
    }

    pub(super) fn regulator(&self, e: &FEl) -> El {
        let set = Rc::new(Cell::new(e.v("set", 6.0 * BAR)));
        let (a, b, x) = (e.node("1"), e.node("2"), e.node("3"));
        let c = c_of_qn(e.v("q", 2500.0 / 60000.0));
        let band = e.v("band", 0.25 * BAR);
        let s1 = set.clone();
        let fl = Rc::new(move |p: &Pv| {
            let o = clamp01((s1.get() - p.g(b)) / band);
            sonic(c * o, p.g(a), p.g(b)).max(0.0)
        });
        let f1 = fl.clone();
        let s2 = set.clone();
        let mut el = El::new(&e.key, &e.tag, "regulator", vec![a, b, x]).flow(move |_c, p, _x, out| {
            let q = f1(p);
            out[0] -= q;
            out[1] += q;
            let ro = clamp01((p.g(b) - s2.get() - 0.15 * BAR) / band);
            if ro > 0.0 {
                let qx = sonic(c * 0.5 * ro, p.g(b), if x >= 0 { p.g(x) } else { 0.0 }).max(0.0);
                out[1] -= qx;
                if x >= 0 {
                    out[2] += qx
                }
            }
        });
        el.live.push(Live { name: "set".into(), cell: set });
        el.with_state(move |_c, p, _x| json!({"q": fl(p)}))
    }

    pub(super) fn charging(&self, e: &FEl) -> El {
        let (p_, a, t) = (e.node("P"), e.node("A"), e.node("T"));
        let poff = Rc::new(Cell::new(e.v("poff", 160.0 * BAR)));
        let pon = e.v("pon", 140.0 * BAR);
        let r = self.rated(e, true, 60.0 / 60000.0, 3.0 * BAR);
        let ch = Rc::new(Cell::new(true));
        let (c1, c2, c3, c4) = (ch.clone(), ch.clone(), ch.clone(), ch.clone());
        let fl = move |c: &Ctx, p: &Pv, charging: bool| {
            let qa = if charging && p.g(p_) - p.g(a) > 0.3 * BAR { r.q(c.dpt, p.g(p_), p.g(a), clamp01((p.g(p_) - p.g(a) - 0.3 * BAR) / (0.5 * BAR))) } else { 0.0 };
            let qt = if charging { 0.0 } else if t >= 0 { r.q(c.dpt, p.g(p_), p.g(t), 1.0) } else { 0.0 };
            (qa, qt)
        };
        let mut el = El::new(&e.key, &e.tag, "charging", vec![p_, a, t]).flow(move |c, p, _x, out| {
            let (qa, qt) = fl(c, p, c1.get());
            out[0] -= qa + qt;
            out[1] += qa;
            out[2] += qt;
        });
        let (o1, o2) = (poff.clone(), poff.clone());
        el.nr = 1;
        el.roots = Some(Box::new(move |_c, p, _x, g| {
            let pa = p.g(a);
            g[0] = if c2.get() { o1.get() - pa } else { pa - pon.min(o1.get() - BAR) };
        }));
        el.disc = Some(Box::new(move |_c, p, _x, _w, fired| {
            let pa = if a >= 0 { p.g(a) } else { 0.0 };
            let was = c3.get();
            if fired == Some(0) {
                c3.set(!was);
            } else if c3.get() && pa >= o2.get() - 1e-6 {
                c3.set(false)
            } else if !c3.get() && pa <= pon.min(o2.get() - BAR) + 1e-6 {
                c3.set(true)
            }
            was != c3.get()
        }));
        el.state = Some(Box::new(move |_c, _p, _x| json!({"charging": c4.get()})));
        el.live.push(Live { name: "poff".into(), cell: poff });
        el
    }

    pub(super) fn compensator(&self, e: &FEl, h: bool) -> El {
        let (a, b, x) = (e.node("1"), e.node("2"), e.node("3"));
        let dp = e.v("dpc", 10.0 * BAR);
        let band = 2.0 * BAR;
        let r = self.rated(e, h, 100.0 / 60000.0, 3.0 * BAR);
        El::new(&e.key, &e.tag, "compensator", vec![a, b, x]).flow(move |c, p, _x, out| {
            let o = clamp01((dp - (p.g(b) - if x >= 0 { p.g(x) } else { 0.0 })) / band);
            two!(out, r.q(c.dpt, p.g(a), p.g(b), o).max(0.0))
        })
    }
}

/// 0.8: a valve opening (own state x[0]) that follows its static value with a first-order lag of time constant tau
fn lag(el: &mut El, tau: f64, x0: f64, target: impl Fn(&Pv, f64) -> f64 + 'static) {
    el.ns = 1;
    el.x0 = vec![x0];
    el.atol = vec![1e-4];
    el.deriv = Some(Box::new(move |_c, p, x, dx| dx[0] = (target(p, x[0]) - x[0]) / tau));
}
