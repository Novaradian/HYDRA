//! Non-return valves and flow controls (throttles, compensated FCVs, dividers).

use super::*;

impl<'a> Build<'a> {
    pub(super) fn check_valve(&self, e: &FEl, h: bool) -> El {
        let id = e.id.clone();
        let crack = e.v("crack", if h { 0.5 * BAR } else { 0.1 * BAR });
        let ratio = e.v("ratio", 3.0);
        let r = self.rated(e, h, if h { 60.0 / 60000.0 } else { 1500.0 / 60000.0 }, (if h { 3.0 } else { 1.0 }) * BAR);
        let band = if h { 0.5 * BAR } else { 0.1 * BAR };
        // h_dpoc: double pilot-operated check (A → A1 free, B → B1 free, each released by the other line's pressure);
        // e_V11_5_4_04: non-return valve block, both directions (A → A1, B → B1 free, no pilots; Dec 28 fix: it was built
        // as a plain check with ports 1 / 2 and did nothing)
        if id == "h_dpoc" || id == "e_V11_5_4_04" {
            let piloted = id == "h_dpoc";
            let (a, b, a1, b1) = (e.node("A"), e.node("B"), e.node("A1"), e.node("B1"));
            return El::new(&e.key, &e.tag, "check", vec![a, a1, b, b1]).flow(move |c, p, _x, out| {
                let mut one = |x: i32, y: i32, pil: i32, i: usize, j: usize| {
                    let dpp = p.g(x) - p.g(y);
                    let mut q = if dpp > crack { r.q(c.dpt, p.g(x), p.g(y), clamp01((dpp - crack) / band)) } else { 0.0 };
                    // pilot opening blended over the check's band (was a hard switch inside the flow, no event)
                    let po = if piloted { clamp01((p.g(pil) * ratio - p.g(y) - crack * ratio) / (band * ratio)) } else { 0.0 };
                    if po > 0.0 {
                        q = q * (1.0 - po) + r.q(c.dpt, p.g(x), p.g(y), 1.0) * po
                    }
                    out[i] -= q;
                    out[j] += q;
                };
                one(a, a1, b, 0, 1);
                one(b, b1, a, 2, 3);
            });
        }
        let (a, b, x) = (e.node("1"), e.node("2"), e.node("X"));
        let fl = Rc::new(move |c: &Ctx, p: &Pv| {
            let dpp = p.g(a) - p.g(b);
            let mut q = if dpp > crack { r.q(c.dpt, p.g(a), p.g(b), clamp01((dpp - crack) / band)) } else { 0.0 };
            // pilot opening / closing blended over the check's band (was a hard switch inside the flow, no event)
            if id == "h_poc" && x >= 0 {
                let po = clamp01((p.g(x) * ratio - p.g(b) - crack * ratio) / (band * ratio));
                if po > 0.0 {
                    q = q * (1.0 - po) + r.q(c.dpt, p.g(a), p.g(b), 1.0) * po
                }
            }
            if id == "h_poc_close" && x >= 0 {
                q *= 1.0 - clamp01((p.g(x) * ratio - p.g(a)) / band)
            }
            q
        });
        let f2 = fl.clone();
        El::new(&e.key, &e.tag, "check", vec![a, b, x]).flow(move |c, p, _x, out| two!(out, fl(c, p))).with_state(move |c, p, _x| json!({"q": f2(c, p)}))
    }

    pub(super) fn flow_valve(&self, e: &FEl, h: bool) -> Option<El> {
        let id = e.id.clone();
        let qr = e.v("q", if h { 20.0 / 60000.0 } else { 100.0 / 60000.0 });
        let dpr = e.v("dpr", 5.0 * BAR);
        let r0 = Restr::new(qr, if h { dpr } else { BAR }, h);
        let full = Restr::new(4.0 * qr, if h { dpr } else { BAR }, h);
        let dpc = e.v("dpc", 6.0 * BAR);
        let vexp = if h {
            if id == "h_throttle_fixed" {
                1.0
            } else if id == "h_throttle" || id == "h_oneway" {
                0.5
            } else {
                0.0
            }
        } else {
            0.0
        };
        let r = move |c: &Ctx, pa: f64, pb: f64, o: f64| r0.q(c.dpt, pa, pb, o * if vexp != 0.0 { c.vf.powf(-vexp) } else { 1.0 });
        let open = Rc::new(Cell::new(e.v("open", 50.0) / 100.0));
        let live = Live { name: "open".into(), cell: open.clone() };
        let free = Restr::new(e.v("qfree", if h { 60.0 / 60000.0 } else { 600.0 / 60000.0 }), if h { 3.0 * BAR } else { BAR }, h);
        let crack = e.v("crack", if h { 0.3 * BAR } else { 0.1 * BAR });
        if id == "h_divider" || id == "h_divcomb" {
            let (p_, a, b) = (e.node("P"), e.node("A"), e.node("B"));
            let sh = e.v("ratio", 50.0) / 100.0;
            let acc = e.v("acc", 3.0) / 100.0;
            let mut el = El::new(&e.key, &e.tag, "flow", vec![p_, a, b]).flow(move |c, p, _x, out| {
                let qa = full.q(c.dpt, p.g(p_), p.g(a), 1.0);
                let qb = full.q(c.dpt, p.g(p_), p.g(b), 1.0);
                let tot = qa + qb;
                let ta = tot * sh;
                let fa = if (qa - ta).abs() > acc * tot.abs() { ta } else { qa };
                let fb = tot - fa;
                out[0] -= tot;
                out[1] += fa;
                out[2] += fb;
            });
            el.live.push(live);
            return Some(el);
        }
        if id == "h_fcv3" {
            let (p_, a, t) = (e.node("P"), e.node("A"), e.node("T"));
            let qs = qr * open.get();
            let mut el = El::new(&e.key, &e.tag, "flow", vec![p_, a, t]).flow(move |c, p, _x, out| {
                let mut qa = full.q(c.dpt, p.g(p_), p.g(a), 1.0);
                if qa > qs {
                    qa = qs
                }
                let ex = clamp01((p.g(p_) - p.g(a) - dpc) / (2.0 * BAR));
                let qt = if ex > 0.0 { full.q(c.dpt, p.g(p_), p.g(t), ex) } else { 0.0 };
                out[0] -= qa + qt;
                out[1] += qa;
                out[2] += qt;
            });
            el.live.push(live);
            return Some(el);
        }
        let (a, b) = (e.node("1"), e.node("2"));
        let comp = id.contains("fcv");
        let oneway = id.contains("oneway") || id == "h_fcv2_check";
        let o1 = open.clone();
        let fl = Rc::new(move |c: &Ctx, pa: f64, pb: f64| {
            let op = o1.get();
            let qs = qr * op;
            let mut q;
            if comp {
                let raw = full.q(c.dpt, pa, pb, 1.0);
                q = if (pa - pb).abs() < dpc { raw * (qs / full.q(c.dpt, dpc, 0.0, 1.0).abs().max(1e-12)).min(1.0) } else { raw.signum() * raw.abs().min(qs) };
            } else {
                q = r(c, pa, pb, op);
            }
            if oneway && pa - pb > crack {
                q += free.q(c.dpt, pa, pb, clamp01((pa - pb - crack) / (0.5 * BAR)))
            }
            q
        });
        let f2 = fl.clone();
        let mut el = El::new(&e.key, &e.tag, "flow", vec![a, b]).flow(move |c, p, _x, out| two!(out, fl(c, p.g(a), p.g(b))));
        el.live.push(live);
        Some(el.with_state(move |c, p, _x| json!({"q": f2(c, p.g(a), p.g(b))})))
    }
}
