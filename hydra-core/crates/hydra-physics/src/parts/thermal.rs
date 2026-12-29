//! Tanks (the oil-temperature model) and coolers / heaters.

use super::*;

impl<'a> Build<'a> {
    pub(super) fn tank(&mut self, e: &FEl, h: bool) -> Vec<El> {
        let pt = e.v("pt", 0.0);
        let mut v = vec![];
        for (i, k) in e.port_keys().iter().enumerate() {
            let nn = e.node(k);
            let mut el = El::new(&if i > 0 { format!("{}:{}", e.key, k) } else { e.key.clone() }, &e.tag, "tank", vec![nn]).flow(move |_c, p, _x, out| out[0] = -1e-7 * (p.g(nn) - pt));
            el.no_heat = true;
            v.push(el);
        }
        if h {
            self.th_vol += e.v("vol", 0.06);
            // 0.8: wetted surface and heat transfer coefficient (Q = h · A · ΔT) when the tank gives them
            if e.v("area", 0.0) > 0.0 && e.v("htc", 0.0) > 0.0 {
                self.th_kamb += crate::props::heat::tank_kamb(e.v("htc", 0.0), e.v("area", 0.0));
            } else {
                self.th_kamb += e.v("kth", 15.0) * (e.v("vol", 0.06) / 0.1).max(0.3);
            }
            if self.th_init.is_none() {
                self.th_init = Some((e.v("temp", 313.15) - 273.15, e.v("tamb", 298.15) - 273.15));
            }
        }
        v
    }

    pub(super) fn thermal(&self, e: &FEl, h: bool) -> El {
        let ks = e.port_keys();
        let a = ks.first().map(|k| e.node(k)).unwrap_or(-1);
        let b = ks.get(1).map(|k| e.node(k)).unwrap_or(-1);
        let heat = e.cls == "heater";
        let p0 = e.v("p", if heat { 2000.0 } else { 3000.0 });
        let tset = e.v("tset", (if heat { 35.0 } else { 45.0 }) + 273.15) - 273.15;
        let r = if a >= 0 && b >= 0 { Some(self.rated(e, h, 60.0 / 60000.0, BAR)) } else { None };
        let qr = e.v("q", 60.0 / 60000.0);
        // 0.8 cooler capacity curve: cooling power (W) versus ΔT = oil − coolant inlet (K)
        let ctab = if !heat && e.vs("cmode", "Rated").to_lowercase().contains("curve") { e.table("ctab").map(crate::props::clean_table) } else { None };
        let tcin = if e.has_num("tcin") { Some(e.v("tcin", 298.15) - 273.15) } else { None };
        let ctab = Rc::new(ctab);
        let mut el = El::new(&e.key, &e.tag, "thermal", if r.is_some() { vec![a, b] } else { vec![] });
        el.no_heat = true;
        if let Some(r) = r {
            el = el.flow(move |c, p, _x, out| two!(out, r.q(c.dpt, p.g(a), p.g(b), 1.0)));
        }
        let w = move |c: &Ctx, p: &Pv| {
            let q = r.map(|r| r.q(c.dpt, p.g(a), p.g(b), 1.0)).unwrap_or(qr);
            let f = if r.is_some() { clamp01(q.abs() / qr) } else { 1.0 };
            let t = c.temp;
            if heat {
                if t < tset {
                    p0
                } else {
                    0.0
                }
            } else if t > tset {
                match ctab.as_ref() {
                    Some(tb) => -crate::props::heat::cooler_curve(tb, t - tcin.unwrap_or(c.tamb)) * f,
                    None => -p0 * (t - c.tamb).max(0.0) / 40.0 * f,
                }
            } else {
                0.0
            }
        };
        el.post = Some(Box::new(move |c, p, _x, _dt, acc| acc.heat += w(c, p)));
        el
    }
}
