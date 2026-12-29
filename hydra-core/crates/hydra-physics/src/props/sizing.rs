//! Sizing sheets (Automation Studio "sizing"): what a part can do with its own values and the circuit's pressure and
//! flow, computed with the same laws the simulation uses (crate::props). The app sends
//!   {"kind": "cylinder" | "pump" | "motor" | "line" | "accumulator" | "valve" | "emotor" | "fluid",
//!    "values": {the placed part's values, SI}, "p": working pressure (Pa), "q": flow (m³/s), "settings": {fluid, temp, air}}
//! and gets back {"rows": [{"k", "label", "v", "unit", "ok"?}], key: value …}. All numbers are SI.

use super::efficiency::{motor_torque, pump_torque, Perf};
use super::electric::{prot, rated_current, sync_speed, Motor, Prot};
use super::fluid::{beta_eff, preset};
use super::gas::{accu_usable, exponent};
use super::line::{f_colebrook, f_haaland, guide_velocity, recommended_id, wall_modulus, Pipe};
use super::lerp_table;
use crate::laws::{BAR, G, PATM};
use serde_json::{json, Map, Value};
use std::f64::consts::PI;

fn num(v: &Map<String, Value>, k: &str, d: f64) -> f64 {
    v.get(k).and_then(|x| x.as_f64()).filter(|x| x.is_finite()).unwrap_or(d)
}
fn text(v: &Map<String, Value>, k: &str, d: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).filter(|s| !s.is_empty()).unwrap_or(d).to_string()
}
fn table(v: &Map<String, Value>, k: &str) -> Option<Vec<(f64, f64)>> {
    let a = v.get(k)?.as_array()?;
    let t: Vec<(f64, f64)> = a.iter().filter_map(|r| Some((r.get(0)?.as_f64()?, r.get(1)?.as_f64()?))).collect();
    if t.is_empty() { None } else { Some(super::clean_table(t)) }
}

struct Rows(Vec<Value>, Map<String, Value>);
impl Rows {
    fn add(&mut self, k: &str, label: &str, v: f64, unit: &str) {
        self.0.push(json!({"k": k, "label": label, "v": v, "unit": unit}));
        self.1.insert(k.into(), json!(v));
    }
    fn check(&mut self, k: &str, label: &str, v: f64, unit: &str, ok: bool) {
        self.0.push(json!({"k": k, "label": label, "v": v, "unit": unit, "ok": ok}));
        self.1.insert(k.into(), json!(v));
        self.1.insert(format!("{k}Ok"), json!(ok));
    }
    fn note(&mut self, text: &str) {
        self.0.push(json!({"note": text}));
    }
    fn done(mut self) -> Value {
        self.1.insert("rows".into(), Value::Array(self.0));
        Value::Object(self.1)
    }
}

/// fluid properties of the run (preset at temperature, or the 0.8 classic values)
pub fn fluid_props(st: &Map<String, Value>) -> (f64, f64, f64) {
    let t = num(st, "temp", 40.0);
    match preset(&text(st, "fluid", "")) {
        Some(f) => (f.nu(t), f.rho(t, 0.0), f.bulk(t, 0.0)),
        None => (num(st, "nu40", 46.0) * 1e-6 * (-0.0336 * (t - 40.0)).exp().clamp(0.15, 25.0), num(st, "rho", 870.0), num(st, "beta", 1.4e9)),
    }
}

/// pump / motor performance from the part's values (the same reading as the part model)
pub fn perf_of(v: &Map<String, Value>, ev_d: f64, em_d: f64) -> Perf {
    let curves = text(v, "effm", "").starts_with("Curve");
    Perf {
        ev: if curves { table(v, "evtab").map(|t| t.into_iter().map(|(x, y)| (x, y / 100.0)).collect()) } else { None },
        em: if curves { table(v, "emtab").map(|t| t.into_iter().map(|(x, y)| (x, y / 100.0)).collect()) } else { None },
        nr: num(v, "nrate", num(v, "n", 1450.0)) / 60.0,
        kl: if curves { num(v, "kleak", 0.0) / 60000.0 / BAR } else { 0.0 },
        ev0: num(v, "ev", ev_d) / 100.0,
        em0: num(v, "em", em_d) / 100.0,
    }
}

const IEC_KW: [f64; 24] = [0.37, 0.55, 0.75, 1.1, 1.5, 2.2, 3.0, 4.0, 5.5, 7.5, 11.0, 15.0, 18.5, 22.0, 30.0, 37.0, 45.0, 55.0, 75.0, 90.0, 110.0, 132.0, 160.0, 200.0];
/// the next IEC standard motor size (W) at or above p
pub fn iec_motor(p: f64) -> f64 {
    IEC_KW.iter().map(|k| k * 1000.0).find(|k| *k >= p * 0.999).unwrap_or(p)
}

/// Euler buckling load (N) of a rod of diameter d, free length l, mounting case 1 … 4
pub fn euler(d: f64, l: f64, case: u32, e: f64) -> (f64, f64) {
    let k = match case { 1 => 2.0, 3 => 0.7, 4 => 0.5, _ => 1.0 };
    let lk = k * l;
    let i = PI * d.powi(4) / 64.0;
    (PI * PI * e * i / (lk * lk), lk)
}

pub fn sizing(req: &Value) -> Value {
    let empty = Map::new();
    let v = req.get("values").and_then(|x| x.as_object()).unwrap_or(&empty);
    let st = req.get("settings").and_then(|x| x.as_object()).unwrap_or(&empty);
    let p = req.get("p").and_then(|x| x.as_f64()).unwrap_or(100.0 * BAR);
    let q = req.get("q").and_then(|x| x.as_f64()).unwrap_or(0.0);
    let kind = req.get("kind").and_then(|x| x.as_str()).unwrap_or("");
    let mut r = Rows(vec![], Map::new());
    let (nu, rho, kl) = fluid_props(st);
    match kind {
        "cylinder" => {
            let d = num(v, "bore", 0.063);
            let dr = num(v, "rod", 0.0).min(0.95 * d);
            let stroke = num(v, "stroke", 0.3);
            let ac = PI * d * d / 4.0;
            let ar = PI * (d * d - dr * dr) / 4.0;
            let fr = if text(v, "fmodel", "").starts_with("Stribeck") { num(v, "fs", num(v, "friction", 400.0)) + num(v, "fsp", 0.0) * p / BAR } else { num(v, "friction", 400.0) };
            let m = num(v, "load", 0.0) + num(v, "mpist", 0.0);
            let fg = m * G * (num(v, "angle", 0.0) * PI / 180.0).sin();
            r.add("Aext", "Piston area", ac, "m²");
            r.add("Aret", "Annulus area", ar, "m²");
            r.add("phi", "Area ratio", ac / ar.max(1e-12), "");
            r.add("Fext", "Force extending at the working pressure (less friction)", p * ac - fr, "N");
            r.add("Fret", "Force retracting (less friction)", p * ar - fr, "N");
            if fg != 0.0 {
                r.add("Fnet", "Net force extending (less the load weight)", p * ac - fr - fg, "N");
            }
            if q > 0.0 {
                r.add("vext", "Speed extending at the supply flow", q / ac, "m/s");
                r.add("vret", "Speed retracting at the supply flow", q / ar.max(1e-12), "m/s");
                r.add("text", "Time for the full stroke extending", stroke * ac / q, "s");
                r.add("qout", "Flow out of the rod side while extending", q * ar / ac, "m³/s");
            }
            let vt = num(v, "vtarget", 0.0);
            if vt > 0.0 {
                r.add("qneed", "Flow needed for the target speed (extending)", vt * ac, "m³/s");
            }
            if dr > 0.0 {
                let case = v.get("mcase").and_then(|x| x.as_f64().or_else(|| x.as_str().and_then(|s| s.trim().chars().next()?.to_digit(10).map(|d| d as f64)))).unwrap_or(2.0).round() as u32;
                let (fk, lk) = euler(dr, stroke + num(v, "lmount", 0.0), case, num(v, "erod", 2.1e11));
                let sf = num(v, "sfb", 3.5);
                r.add("Lk", "Buckling length", lk, "m");
                r.add("Fk", "Euler buckling load", fk, "N");
                r.check("Fadm", "Allowed rod force (buckling load ÷ safety factor)", fk / sf, "N", p * ac <= fk / sf);
                let lam = 4.0 * lk / dr;
                r.add("slender", "Slenderness λ = 4 Lk / d", lam, "");
                if lam < 100.0 {
                    r.note("λ below 100: the rod is short, Euler over-estimates the buckling load (use Tetmajer).");
                }
            }
        }
        "pump" => {
            let vg = num(v, "vg", 16e-6);
            let n = num(v, "n", 1450.0) / 60.0;
            let disp = num(v, "disp", 100.0) / 100.0;
            let pf = perf_of(v, 95.0, 90.0);
            let dp = p;
            let curves = text(v, "effm", "").starts_with("Curve");
            let qg = vg * n * disp;
            let qq = if curves { (qg - pf.leak(vg * disp, dp, 1.0)).max(0.0) } else { qg * pf.ev0 };
            let ehm = pf.eta_hm(dp);
            let t = pump_torque(vg * disp, dp, ehm);
            let pin = t * 2.0 * PI * n;
            r.add("qgeo", "Geometric flow Vg · n", qg, "m³/s");
            r.add("q", "Delivery at the working pressure", qq, "m³/s");
            r.add("ev", "Volumetric efficiency", if qg > 0.0 { qq / qg } else { 0.0 }, "");
            r.add("ehm", "Hydro-mechanical efficiency", ehm, "");
            r.add("T", "Shaft torque", t, "N·m");
            r.add("Pin", "Drive power (input)", pin, "W");
            r.add("Phyd", "Hydraulic power Q · Δp", qq * dp, "W");
            r.add("Ploss", "Losses (heat into the oil)", pin - qq * dp, "W");
            r.add("Pmotor", "Next IEC motor size", iec_motor(pin), "W");
        }
        "motor" => {
            let vg = num(v, "vg", 25e-6) * num(v, "disp", 100.0) / 100.0;
            let pf = perf_of(v, 96.0, 92.0);
            let curves = text(v, "effm", "").starts_with("Curve");
            let leak = if curves { pf.leak(vg, p, 1.0) } else { 0.0 };
            let n = if curves { (q - leak).max(0.0) / vg } else { q * pf.ev0 / vg };
            let ehm = pf.eta_hm(p);
            let t = motor_torque(vg, p, ehm);
            r.add("n", "Speed at the supply flow", n * 60.0, "rpm");
            r.add("T", "Output torque at the working pressure", t, "N·m");
            r.add("P", "Output power", t * 2.0 * PI * n, "W");
            r.add("ehm", "Hydro-mechanical efficiency", ehm, "");
            let tl = num(v, "torque", 0.0);
            if tl > 0.0 {
                r.check("Tload", "Load torque (must be below the output torque)", tl, "N·m", tl < t);
                r.add("pneed", "Pressure needed for the load", tl * 2.0 * PI / (vg * ehm), "Pa");
            }
        }
        "line" => {
            let d = num(v, "lid", 0.012);
            let l = num(v, "llen", 2.0);
            let pipe = Pipe { l, d, eps: num(v, "rough", 1.5e-6), kw: wall_modulus(&text(v, "lmat", "")).unwrap_or(num(v, "lbw", 0.0)) };
            let vel = q / pipe.area();
            let re = pipe.re(q, nu);
            r.add("v", "Flow velocity", vel, "m/s");
            r.add("Re", "Reynolds number", re, "");
            r.add("fH", "Friction factor (Haaland)", if re > 2000.0 { f_haaland(re, pipe.eps / d) } else { 64.0 / re.max(1e-9) }, "");
            if re > 2000.0 {
                r.add("fC", "Friction factor (Colebrook)", f_colebrook(re, pipe.eps / d), "");
            }
            r.add("dp", "Pressure drop over the line", pipe.dp(q, nu, rho), "Pa");
            r.add("V", "Line volume", pipe.volume(), "m³");
            r.add("C", "Line capacitance (fluid + wall)", pipe.cap(kl), "m³/Pa");
            r.add("Keff", "Effective bulk modulus in the line", pipe.volume() / pipe.cap(kl), "Pa");
            for (k, lab) in [("pressure", "Recommended ID, pressure line"), ("return", "Recommended ID, return line"), ("suction", "Recommended ID, suction line")] {
                let gv = guide_velocity(k, p);
                r.add(&format!("id_{k}"), lab, recommended_id(q, gv), "m");
            }
            let kind = text(v, "lkind", "pressure").to_lowercase().split_whitespace().next().unwrap_or("pressure").to_string();
            r.check("vok", "Velocity within the guideline for this line", vel, "m/s", vel.abs() <= guide_velocity(&kind, p));
        }
        "accumulator" => {
            let v0 = num(v, "vol", 0.004);
            let p0 = num(v, "pre", 90.0 * BAR) + PATM;
            let p1 = num(v, "pmin", (p0 - PATM) / 0.9) + PATM;
            let p2 = num(v, "pmax", p.max(p1 - PATM + BAR)) + PATM;
            let n = exponent(&text(v, "poly", "Adiabatic"), 0.0);
            r.add("dVi", "Usable volume p1 → p2, isothermal (slow)", accu_usable(v0, p0, p1, p2, 1.0), "m³");
            r.add("dVa", "Usable volume p1 → p2, adiabatic (fast)", accu_usable(v0, p0, p1, p2, 1.4), "m³");
            r.add("dV", "Usable volume with the part's gas law", accu_usable(v0, p0, p1, p2, n), "m³");
            r.check("p0ok", "Pre-charge ≤ 0.9 × lowest working pressure", p0 - PATM, "Pa", p0 <= 0.9 * p1 + 0.1 * PATM);
        }
        "valve" => {
            let mode = text(v, "sizing", "Rated");
            let dpf = |qq: f64| -> f64 {
                if mode.starts_with("Orifice") {
                    let a = PI * num(v, "dor", 0.004).powi(2) / 4.0 * num(v, "cd", 0.7);
                    rho / 2.0 * (qq / a).powi(2)
                } else if mode.to_lowercase().contains("curve") {
                    table(v, "dpq").map(|t| lerp_table(&t, qq.abs())).unwrap_or(0.0)
                } else {
                    let (qr, dpr) = (num(v, "q", 40.0 / 60000.0), num(v, "dp", num(v, "dpr", 5.0 * BAR)));
                    dpr * (qq / qr).powi(2)
                }
            };
            r.add("dp", "Pressure drop per path at the flow", dpf(q), "Pa");
            r.add("dp2", "Pressure drop P → A → B → T (two paths)", 2.0 * dpf(q), "Pa");
            r.add("Ploss", "Power lost in the valve (two paths)", 2.0 * dpf(q) * q, "W");
        }
        "emotor" => {
            let pn = num(v, "p", 5500.0);
            let n = num(v, "n", 1450.0);
            let u = num(v, "un", 400.0);
            let eta = num(v, "eta", 0.0) / 100.0;
            let pf = num(v, "pf", 0.0);
            let i_n = if num(v, "inr", 0.0) > 0.0 { num(v, "inr", 0.0) } else { rated_current(pn, u, if eta > 0.0 { eta } else { 0.88 }, if pf > 0.0 { pf } else { 0.85 }) };
            let m = Motor { p: pn, n, ns: sync_speed(n), kbd: num(v, "kbd", 2.5), kst: num(v, "kst", 2.0), klr: num(v, "klr", 6.5), i0: 0.4, i_n };
            r.add("Tn", "Rated torque", m.tn(), "N·m");
            r.add("Tk", "Breakdown torque", m.tk(), "N·m");
            r.add("Tst", "Starting torque", m.kst * m.tn(), "N·m");
            r.add("In", "Rated current", i_n, "A");
            let t = req.get("T").and_then(|x| x.as_f64()).unwrap_or(0.0);
            if t > 0.0 {
                match m.slip(t) {
                    Some(s) => {
                        let i = m.current(s);
                        r.check("nload", "Speed at the pump torque", m.ns * (1.0 - s), "rpm", true);
                        r.add("Iload", "Current at the pump torque", i, "A");
                        let pr = prot(&text(v, "brk", "None"));
                        if pr != Prot::None {
                            let ir = num(v, "ibr", i_n);
                            r.check("ttrip", "Protection trip time at this current", pr.trip_time(i, ir), "s", pr.trip_time(i, ir).is_infinite());
                        }
                    }
                    None => r.check("nload", "Speed at the pump torque (above breakdown torque: stalls)", 0.0, "rpm", false),
                }
            }
        }
        "fluid" => {
            let a = num(st, "air", 0.0) / 100.0;
            r.add("nu", "Kinematic viscosity", nu, "m²/s");
            r.add("rho", "Density", rho, "kg/m³");
            r.add("K", "Liquid bulk modulus at 0 bar", kl, "Pa");
            r.add("Be", "Effective bulk modulus at the working pressure", beta_eff(kl, a, 1.0, p), "Pa");
        }
        _ => r.note("No sizing sheet for this part."),
    }
    r.done()
}
