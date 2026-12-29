//! Pneumatic logic (shuttle, AND, quick exhaust, timer) and vacuum parts (ejector, suction cup).

use super::*;

impl<'a> Build<'a> {
    pub(super) fn logic(&self, e: &FEl) -> Option<El> {
        let id = e.id.clone();
        let c = c_of_qn(e.v("q", 400.0 / 60000.0));
        if id == "h_shuttle" {
            let (i1, i2, o) = (e.node("1"), e.node("1·2"), e.node("2"));
            let r = self.rated(e, true, 60.0 / 60000.0, 3.0 * BAR);
            return Some(El::new(&e.key, &e.tag, "logic", vec![i1, i2, o]).flow(move |cx, p, _x, out| {
                let src = if p.g(i1) >= p.g(i2) { 0 } else { 1 };
                let nn = if src == 1 { i2 } else { i1 };
                let q = r.q(cx.dpt, p.g(nn), p.g(o), 1.0);
                out[src] -= q;
                out[2] += q;
            }));
        }
        if id == "p_shuttle" || id == "p_and" {
            let (i1, i2, o) = (e.node("1"), e.node("1·2"), e.node("2"));
            let sh = id == "p_shuttle";
            return Some(El::new(&e.key, &e.tag, "logic", vec![i1, i2, o]).flow(move |_cx, p, _x, out| {
                if sh {
                    let src = if p.g(i1) >= p.g(i2) { 0 } else { 1 };
                    let nn = if src == 1 { i2 } else { i1 };
                    let q = sonic(c, p.g(nn), p.g(o));
                    out[src] -= q;
                    out[2] += q;
                } else {
                    let lo = if p.g(i1) <= p.g(i2) { 0 } else { 1 };
                    let nn = if lo == 1 { i2 } else { i1 };
                    let q = sonic(c, p.g(nn), p.g(o));
                    out[lo] -= q;
                    out[2] += q;
                }
            }));
        }
        if id == "p_quickexh" {
            let (a, b, x) = (e.node("1"), e.node("2"), e.node("3"));
            let cx = c_of_qn(e.v("qx", 1500.0 / 60000.0));
            return Some(El::new(&e.key, &e.tag, "logic", vec![a, b, x]).flow(move |_c, p, _x, out| {
                // supply side vs. exhaust side, blended over 0.1 bar around v0.8.0's switch point (pb − 0.05 bar)
                let s = clamp01((p.g(a) - p.g(b) + 0.1 * BAR) / (0.1 * BAR));
                if s > 0.0 {
                    let q = s * sonic(c, p.g(a), p.g(b));
                    out[0] -= q;
                    out[1] += q;
                }
                if s < 1.0 {
                    let q = (1.0 - s) * sonic(cx, p.g(b), if x >= 0 { p.g(x) } else { 0.0 });
                    out[1] -= q;
                    if x >= 0 {
                        out[2] += q
                    }
                }
            }));
        }
        if id == "p_timer" {
            let (pl, a, b) = (e.node("12"), e.node("1"), e.node("2"));
            let delay = e.v("delay", 2.0);
            let since = Rc::new(Cell::new(-1.0f64));
            let on = Rc::new(Cell::new(false));
            let o1 = on.clone();
            let mut el = El::new(&e.key, &e.tag, "logic", vec![a, b]).flow(move |_c, p, _x, out| {
                if o1.get() {
                    let q = sonic(c, p.g(a), p.g(b));
                    out[0] -= q;
                    out[1] += q;
                } else {
                    let q = sonic(c, p.g(b), 0.0);
                    out[1] -= q;
                }
            });
            el.nr = 1;
            el.roots = Some(Box::new(move |_c, p, _x, g| g[0] = if pl >= 0 { p.g(pl) - 1.5 * BAR } else { -1.0 }));
            let (s1, s2, o2, o3) = (since.clone(), since.clone(), on.clone(), on.clone());
            el.disc = Some(Box::new(move |c, p, _x, _w, fired| {
                let was = (s1.get(), o2.get());
                let sig = pl >= 0 && p.g(pl) > 1.5 * BAR;
                if sig {
                    if s1.get() < 0.0 {
                        s1.set(c.t)
                    }
                    o2.set(c.t - s1.get() >= delay - 1e-12);
                } else {
                    s1.set(-1.0);
                    o2.set(false);
                }
                was != (s1.get(), o2.get())
            }));
            el.next = Some(Box::new(move |_c| if s2.get() >= 0.0 && !o3.get() { Some(s2.get() + delay) } else { None }));
            let (s3, o4) = (since.clone(), on.clone());
            el.state = Some(Box::new(move |_c, _p, _x| json!({"since": s3.get(), "on": o4.get()})));
            return Some(el);
        }
        None
    }

    pub(super) fn vacuum(&self, e: &FEl) -> Option<El> {
        let id = e.id.clone();
        if id == "p_ejector" {
            let (a, vv) = (e.node("1"), e.node("V"));
            let c = c_of_qn(e.v("q", 150.0 / 60000.0));
            let cv = c_of_qn(e.v("qv", 80.0 / 60000.0));
            let pv = e.v("pvac", -0.85 * BAR);
            return Some(El::new(&e.key, &e.tag, "vacuum", vec![a, vv]).flow(move |_c, p, _x, out| {
                let q = sonic(c, p.g(a), 0.0);
                out[0] -= q;
                let on = clamp01(p.g(a) / (4.0 * BAR));
                if vv >= 0 && on > 0.0 {
                    out[1] -= sonic(cv * on, p.g(vv), pv * on).max(0.0)
                }
            }));
        }
        if id == "p_suction_cup" {
            let vv = e.node("V");
            let vc = e.v("vol", 2e-5);
            let mut el = El::new(&e.key, &e.tag, "vacuum", vec![vv]);
            let nrt = if self.env.gas.is_some() { Some(self.env.nrt()) } else { None };
            el.cap = Some(Box::new(move |_c, _p, _x, cc| {
                if vv >= 0 {
                    cc[vv as usize] += match nrt { Some(k) => vc / k, None => vc / (KAP * RT) }
                }
            }));
            return Some(el);
        }
        None
    }
}
