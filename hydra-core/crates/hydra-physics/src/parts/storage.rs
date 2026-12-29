//! Accumulators.

use super::*;

impl<'a> Build<'a> {
    pub(super) fn accumulator(&self, e: &FEl) -> El {
        let id = e.id.clone();
        let nn = e.port_keys().first().map(|k| e.node(k)).unwrap_or(-1);
        let v0 = e.v("vol", 0.004);
        let p0 = e.v("pre", 90.0 * BAR) + PATM;
        let gas = id != "h_accu_spring" && id != "h_accu_weight";
        let n = if e.vs("poly", "").starts_with("Iso") { 1.0 } else { 1.4 };
        let pf = e.v("pfull", 130.0 * BAR) + PATM;
        let init = e.vs("init", "Empty");
        let mut el = El::new(&e.key, &e.tag, "accumulator", vec![nn]);
        el.no_heat = true;
        if nn >= 0 && init != "Empty" {
            el.init_p = Some((nn, if init == "Full" { if gas { (p0 - PATM) * 2.5 } else { pf - PATM } } else { p0 - PATM }));
        }
        // The gas (or spring) takes oil only above the precharge. The capacity is blended in over 0.5 bar so the
        // solver sees a smooth change (v0.8.0 switched it on at the precharge within one time step).
        el.cap = Some(Box::new(move |_c, p, _x, cc| {
            if nn < 0 {
                return;
            }
            let pa = p.g(nn) + PATM;
            let w = 0.5 * BAR;
            let sm = |u: f64| if u <= 0.0 { 0.0 } else if u >= 1.0 { 1.0 } else { u * u * (3.0 - 2.0 * u) };
            if gas {
                let q = pa.max(p0);
                cc[nn as usize] += sm((pa - p0) / w + 0.5) * v0 * p0.powf(1.0 / n) / n * q.powf(-1.0 / n - 1.0)
            } else {
                cc[nn as usize] += sm((pa - p0) / w + 0.5) * sm((pf - pa) / w + 0.5) * v0 / BAR.max(pf - p0)
            }
        }));
        el.state = Some(Box::new(move |_c, p, _x| {
            let pa = p.g(nn) + PATM;
            let oil = if gas { if pa > p0 { v0 * (1.0 - (p0 / pa).powf(1.0 / n)) } else { 0.0 } } else { (v0 * (pa - p0) / BAR.max(pf - p0)).clamp(0.0, v0) };
            json!({"oil": oil})
        }));
        el
    }
}
