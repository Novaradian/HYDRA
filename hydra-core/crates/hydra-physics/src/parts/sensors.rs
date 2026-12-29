//! Gauges, pressure switches and sensors.

use super::*;

impl<'a> Build<'a> {
    pub(super) fn sensor(&self, e: &FEl, h: bool) -> Option<El> {
        let id = e.id.clone();
        let ks = e.port_keys();
        if (id.contains("flowmeter") || id.contains("flowind") || id.contains("contam")) && ks.len() == 2 {
            return self.passthrough(e, h, 100.0 / 60000.0, 0.3 * BAR);
        }
        let a = ks.first().map(|k| e.node(k)).unwrap_or(-1);
        let damp = e.v("damp", 0.0);
        let hyst = e.v("hyst", 5.0) / 100.0;
        let has_set = e.has_num("set");
        let sp = e.v("set", 0.0);
        let temp = id.contains("temp");
        let vac = id.contains("vac");
        let hy = if temp { ((sp - 273.15) * hyst).max(0.5) } else { sp.abs() * hyst + 0.05 * BAR };
        let on = Rc::new(Cell::new(false));
        let disp = Rc::new(Cell::new(0.0));
        let mut el = El::new(&e.key, &e.tag, if e.cls == "gauge" { "gauge" } else if e.cls == "switch" { "switch" } else { "sensor" }, vec![]);
        let o1 = on.clone();
        if has_set && !temp && a >= 0 {
            el.nr = 1;
            el.roots = Some(Box::new(move |_c, p, _x, g| {
                let v = p.g(a);
                g[0] = if vac { if o1.get() { v - (sp + hy) } else { v - sp } } else if o1.get() { v - (sp - hy) } else { v - sp };
            }));
        }
        let o2 = on.clone();
        if has_set {
            el.disc = Some(Box::new(move |c, p, _x, _w, fired| {
                let raw = if a >= 0 { p.g(a) } else { 0.0 };
                let val = if temp { c.temp + 273.15 } else { raw };
                let was = o2.get();
                if fired == Some(0) {
                    o2.set(!was);
                } else if vac {
                    if val < sp {
                        o2.set(true)
                    } else if val > sp + hy {
                        o2.set(false)
                    }
                } else if val >= sp {
                    o2.set(true)
                } else if val < sp - hy {
                    o2.set(false)
                }
                was != o2.get()
            }));
        }
        let d1 = disp.clone();
        el.post = Some(Box::new(move |_c, p, _x, dt, _acc| {
            let raw = if a >= 0 { p.g(a) } else { 0.0 };
            d1.set(if damp > 0.0 { d1.get() + (raw - d1.get()) * (dt / damp).min(1.0) } else { raw });
        }));
        let (o3, d2) = (on.clone(), disp.clone());
        el.state = Some(Box::new(move |_c, _p, _x| json!({"on": o3.get(), "disp": d2.get()})));
        Some(el)
    }
}
