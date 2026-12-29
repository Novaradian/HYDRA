// Hydraulic part models against their textbook laws, each over a grid of its parameters and operating points.
mod common;
use common::*;
use hydra_physics::*;
use serde_json::json;

const LPM: f64 = 1.0 / 60000.0;

// ---------------------------------------------------------------- pumps ----

/// delivery of a fixed pump: Q = Vg·n/60 · (1 − (1 − ηv)·p/200 bar / vf), cut by the stall band near pstall
fn pump_law(vg: f64, n: f64, ev: f64, p: f64, vf: f64, pstall: f64) -> f64 {
    vg * n / 60.0 * (1.0 - (1.0 - ev) * p.max(0.0) / (200.0 * BAR) / vf).max(0.0) * clamp01((pstall - p) / (0.03 * pstall + BAR))
}

#[test]
fn pump_flow_is_displacement_times_speed_times_efficiency() {
    let mut c = Check::default();
    for &vg in &[4e-6, 16e-6, 28e-6, 63e-6, 125e-6] {
        for &n in &[480.0, 960.0, 1450.0, 2900.0] {
            for &ev in &[85.0, 92.0, 95.0, 100.0] {
                for &vf in &[0.6, 1.0, 2.5] {
                    let mut o = one("pump", "h_pump_fixed", &[("P", 1), ("S", 0)], json!({"vg": vg, "n": n, "ev": ev, "pstall": 350.0 * BAR}), &hyd(2));
                    o.ctx.vf = vf;
                    for &p in &lin(-0.5 * BAR, 360.0 * BAR, 73) {
                        let q = o.port_flows(&[0.0, p], &[]);
                        let want = pump_law(vg, n, ev / 100.0, p, vf, 350.0 * BAR);
                        c.ok(close(q[1], want, 1e-12, 1e-18) && q[0] == -q[1], || format!("Vg {vg} n {n} ηv {ev} vf {vf} p {} bar: {q:?} want {want:e}", p / BAR));
                    }
                    // at 200 bar and vf 1 the delivery is exactly Vg·n·ηv
                    if vf == 1.0 {
                        let q = o.port_flows(&[0.0, 200.0 * BAR], &[])[1];
                        c.ok(close(q, vg * n / 60.0 * ev / 100.0, 1e-12, 0.0), || format!("Vg {vg} n {n}: at 200 bar {q:e}"));
                    }
                }
            }
        }
    }
    c.done("pump delivery");
}

#[test]
fn pump_speed_and_displacement_live_values() {
    // a pump only delivers while its shaft turns: the app's prime-mover logic writes the shaft speed into live "n"
    // (0 with nothing driving it, or after a motor stall); variable pumps take live "disp"
    let mut c = Check::default();
    let o = one("pump", "h_pump_fixed", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 95}), &hyd(2));
    for &n in &lin(0.0, 3000.0, 31) {
        o.set_live("n", n);
        let q = o.port_flows(&[0.0, 100.0 * BAR], &[])[1];
        c.ok(close(q, pump_law(16e-6, n, 0.95, 100.0 * BAR, 1.0, 350.0 * BAR), 1e-12, 1e-18), || format!("n {n}: {q:e}"));
    }
    o.set_live("n", 0.0);
    c.ok(o.port_flows(&[0.0, 0.0], &[]).iter().all(|q| *q == 0.0), || "no shaft speed: no flow".into());
    let v = one("pump", "h_pump_var", &[("P", 1), ("S", 0)], json!({"vg": 28e-6, "n": 1450, "ev": 95, "disp": 100}), &hyd(2));
    for &d in &lin(0.0, 1.0, 21) {
        v.set_live("disp", d);
        let q = v.port_flows(&[0.0, 50.0 * BAR], &[])[1];
        c.ok(close(q, d * pump_law(28e-6, 1450.0, 0.95, 50.0 * BAR, 1.0, 350.0 * BAR), 1e-12, 1e-18), || format!("disp {d}: {q:e}"));
    }
    c.done("pump live values");
}

#[test]
fn pressure_compensated_pump_destrokes_over_its_band() {
    let mut c = Check::default();
    for &pc in &[60.0, 120.0, 180.0, 250.0] {
        for &pcb in &[3.0, 6.0, 12.0] {
            let o = one("pump", "h_pump_pc", &[("P", 1), ("S", 0), ("L", 2)], json!({"vg": 28e-6, "n": 1450, "ev": 95, "pc": pc * BAR, "pcb": pcb * BAR}), &hyd(3));
            for &p in &lin(0.0, 300.0 * BAR, 301) {
                let q = o.port_flows(&[0.0, p, 0.0], &[])[1];
                let want = pump_law(28e-6, 1450.0, 0.95, p, 1.0, 350.0 * BAR) * clamp01((pc * BAR - p) / (pcb * BAR));
                c.ok(close(q, want, 1e-12, 1e-18), || format!("pc {pc} band {pcb} p {}: {q:e} want {want:e}", p / BAR));
                if p >= pc * BAR {
                    c.ok(q == 0.0, || format!("pc {pc}: still delivers {q:e} at {} bar", p / BAR));
                }
            }
        }
    }
    c.done("compensated pump");
}

#[test]
fn double_pump_and_case_drain() {
    let mut c = Check::default();
    let o = one("pump", "h_double_pump", &[("P1", 1), ("S1", 0), ("P2", 2), ("S2", 0)], json!({"vg": 25e-6, "vg2": 8e-6, "n": 1450, "ev": 95}), &hyd(3));
    c.ok(o.els.len() == 2, || format!("double pump builds {} pumps", o.els.len()));
    for &p in &lin(0.0, 250.0 * BAR, 26) {
        let f = o.node_flows(&[0.0, p, 2.0 * p], &[]);
        let (q1, q2) = (pump_law(25e-6, 1450.0, 0.95, p, 1.0, 350.0 * BAR), pump_law(8e-6, 1450.0, 0.95, 2.0 * p, 1.0, 350.0 * BAR));
        c.ok(close(f[1], q1, 1e-12, 0.0) && close(f[2], q2, 1e-12, 0.0) && close(f[0], -q1 - q2, 1e-12, 0.0), || format!("p {}: {f:?}", p / BAR));
    }
    // case drain: leak = leak rating / 100 bar / vf × (p − p_L), out of the outlet into L; the pump still conserves oil
    let lk = 0.5 * LPM;
    let d = one("pump", "h_pump_drain", &[("P", 1), ("S", 0), ("L", 2)], json!({"vg": 20e-6, "n": 1450, "ev": 95, "leak": lk}), &hyd(3));
    for &p in &lin(0.0, 300.0 * BAR, 31) {
        let q = d.port_flows(&[0.0, p, 0.0], &[]);
        let leak = lk / (100.0 * BAR) * p;
        c.ok(close(q[2], leak, 1e-12, 1e-20) && close(q[1], pump_law(20e-6, 1450.0, 0.95, p, 1.0, 350.0 * BAR) - leak, 1e-12, 1e-18) && (q.iter().sum::<f64>()).abs() < 1e-15, || format!("p {}: {q:?}", p / BAR));
    }
    c.done("double pump / drain");
}

#[test]
fn pump_heat_is_mechanical_loss() {
    // the post pass books Q·Δp·(1/ηm − 1) as heat on a loaded oil pump
    let mut c = Check::default();
    for &em in &[80.0, 90.0, 95.0] {
        let o = one("pump", "h_pump_fixed", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 95, "em": em}), &hyd(2));
        for &p in &lin(10.0 * BAR, 300.0 * BAR, 30) {
            let acc = o.post(&[0.0, p], &[]);
            let q = pump_law(16e-6, 1450.0, 0.95, p, 1.0, 350.0 * BAR);
            c.ok(close(acc.heat, q * p * (100.0 / em - 1.0), 1e-12, 0.0), || format!("ηm {em} p {}: heat {}", p / BAR, acc.heat));
        }
    }
    c.done("pump heat");
}

// ---------------------------------------------------------------- pressure valves ----

#[test]
fn relief_valve_setting_and_override() {
    // above the setting the relief opens linearly: Q = G·(p − pT − set), G = Q_rated / max(0.2 bar, Δp_override);
    // so at its rated flow the inlet sits at setting + override. Below the setting it is shut (a 1e-15 m³/s/Pa seep).
    let mut c = Check::default();
    for &set in &[20.0, 100.0, 160.0, 315.0] {
        for &qr in &[20.0, 120.0, 400.0] {
            for &dpr in &[0.1, 2.0, 5.0, 15.0] {
                let o = one("pressure", "h_relief", &[("P", 0), ("T", 1)], json!({"set": set * BAR, "q": qr * LPM, "dpr": dpr * BAR}), &hyd(2));
                let g = qr * LPM / (0.2f64.max(dpr) * BAR);
                for &pt in &[0.0, 2.0 * BAR] {
                    for &p in &lin(0.0, (set + 3.0 * dpr.max(0.2)) * BAR, 120) {
                        let q = o.port_flows(&[p + pt, pt], &[]);
                        let d = p - set * BAR;
                        let want = if d > 0.0 { g * d } else { 1e-15 * p };
                        c.ok(close(q[1], want, 1e-12, 1e-25) && q[0] == -q[1], || format!("set {set} q {qr} dpr {dpr} p {}: {q:?} want {want:e}", p / BAR));
                    }
                }
                let at_rated = o.port_flows(&[(set + dpr.max(0.2)) * BAR, 0.0], &[])[1];
                c.ok(close(at_rated, qr * LPM, 1e-9, 0.0), || format!("set {set}: rated flow at setting + override {at_rated:e}"));
                o.set_live("set", set * BAR * 0.5);
                let half = o.port_flows(&[set * BAR * 0.5 + BAR, 0.0], &[])[1];
                c.ok(close(half, g * BAR, 1e-9, 0.0), || format!("set {set}: live setting not used ({half:e})"));
            }
        }
    }
    c.done("relief valve");
}

#[test]
fn vented_relief_follows_its_vent() {
    // a vented relief (X connected) relieves at min(setting, p_X + vent spring)
    let mut c = Check::default();
    let o = one_from(
        json!({"key": "u", "tag": "UUT", "cls": "pressure", "id": "h_relief_vent", "values": {"set": 160.0 * BAR, "q": 120.0 * LPM, "dpr": 5.0 * BAR, "ventp": 3.0 * BAR},
               "ports": {"P": 0, "T": 1, "X": 2}, "pdefs": []}),
        &hyd(3),
        Some(vec![2, 2, 2]),
    );
    let g = 120.0 * LPM / (5.0 * BAR);
    for &px in &lin(0.0, 200.0 * BAR, 41) {
        let eff = (160.0 * BAR).min(px + 3.0 * BAR);
        for &dp in &[0.5, 2.0, 6.0] {
            let p = eff + dp * BAR;
            let q = o.port_flows(&[p, 0.0, px], &[])[1];
            c.ok(close(q, g * dp * BAR, 1e-9, 0.0), || format!("p_X {} bar: {q:e} at setting + {dp}", px / BAR));
        }
    }
    c.done("vented relief");
}

#[test]
fn reducing_valve_holds_its_outlet() {
    let mut c = Check::default();
    for &set in &[10.0, 50.0, 80.0, 150.0] {
        let o = one("pressure", "h_reducing", &[("P", 0), ("A", 1)], json!({"set": set * BAR, "q": 120.0 * LPM, "dpr": 5.0 * BAR}), &hyd(2));
        let r = Restr::new(120.0 * LPM, 5.0 * BAR, true);
        for &pp in &[set * 1.2 * BAR + 5.0 * BAR, 200.0 * BAR, 300.0 * BAR] {
            for &pa in &lin(0.0, set * BAR + 10.0 * BAR, 61) {
                let q = o.port_flows(&[pp, pa], &[])[1];
                let o_ = clamp01((set * BAR - pa) / (5.0 * BAR));
                let want = r.q(o.ctx.dpt, pp, pa, o_).max(0.0);
                c.ok(close(q, want, 1e-12, 1e-25), || format!("set {set} pP {} pA {}: {q:e} want {want:e}", pp / BAR, pa / BAR));
                if pa >= set * BAR {
                    c.ok(q == 0.0, || format!("set {set}: flows {q:e} with the outlet at {} bar", pa / BAR));
                }
            }
            // never back from A to P (no check in this model)
            c.ok(o.port_flows(&[0.0, pp], &[])[1] == 0.0, || "reverse flow".into());
        }
    }
    c.done("reducing valve");
}

#[test]
fn sequence_valve_opens_at_its_setting() {
    let mut c = Check::default();
    for &set in &[30.0, 50.0, 120.0] {
        let o = one("pressure", "h_sequence", &[("P", 0), ("A", 1), ("Y", 2)], json!({"set": set * BAR, "q": 120.0 * LPM, "dpr": 5.0 * BAR}), &hyd(3));
        for &pp in &lin(0.0, (set + 20.0) * BAR, 81) {
            let q = o.port_flows(&[pp, 0.0, 0.0], &[]);
            let op = clamp01((pp - set * BAR) / (5.0 * BAR));
            let want = Restr::new(120.0 * LPM, 5.0 * BAR, true).q(o.ctx.dpt, pp, 0.0, op);
            c.ok(close(q[1], want, 1e-12, 1e-25), || format!("set {set} p {}: {q:?}", pp / BAR));
        }
    }
    c.done("sequence valve");
}

#[test]
fn counterbalance_free_flow_and_pilot_assist() {
    // free flow 1 → 2 through the check above 0.5 bar; 2 → 1 only when p2 + ratio·pX reaches the setting
    let mut c = Check::default();
    let set = 120.0 * BAR;
    let o = one("pressure", "h_overcentre", &[("V", 0), ("C", 1), ("X", 2)], json!({"set": set, "q": 120.0 * LPM, "dpr": 5.0 * BAR, "ratio": 3}), &hyd(3));
    for &pc in &lin(0.0, 150.0 * BAR, 31) {
        for &px in &lin(0.0, 60.0 * BAR, 31) {
            let q = o.port_flows(&[0.0, pc, px], &[])[1];
            let open = pc + 3.0 * px - set > 0.0;
            c.ok((q < 0.0) == open || (open && pc == 0.0), || format!("C {} X {}: {q:e} (should be {})", pc / BAR, px / BAR, if open { "open" } else { "shut" }));
        }
    }
    let free = o.port_flows(&[10.0 * BAR, 0.0, 0.0], &[])[1];
    c.ok(free > 0.0, || "no free flow V → C".into());
    c.done("counterbalance");
}

// ---------------------------------------------------------------- check valves ----

#[test]
fn check_valve_cracking_and_blocking() {
    // shut until Δp passes the cracking pressure, then opens over 0.5 bar: Q = K·o·√Δp, o = (Δp − crack)/band;
    // blocks the reverse direction completely
    let mut c = Check::default();
    for &crack in &[0.0, 0.5, 1.0, 5.0] {
        for &(qr, dpr) in &[(30.0, 3.0), (60.0, 3.0), (150.0, 5.0)] {
            let o = one("check", "h_check", &[("1", 0), ("2", 1)], json!({"crack": crack * BAR, "q": qr * LPM, "dpr": dpr * BAR}), &hyd(2));
            let k = qr * LPM / (dpr * BAR).sqrt();
            for &dp in &lin(0.0, 20.0 * BAR, 401) {
                let q = o.port_flows(&[dp + 5.0 * BAR, 5.0 * BAR], &[])[1];
                let op = clamp01((dp - crack * BAR) / (0.5 * BAR));
                let want = if dp > crack * BAR { orifice(k * op, dp, o.ctx.dpt) } else { 0.0 };
                c.ok(close(q, want, 1e-12, 1e-25), || format!("crack {crack} Δp {}: {q:e} want {want:e}", dp / BAR));
                let back = o.port_flows(&[5.0 * BAR, dp + 5.0 * BAR], &[])[1];
                c.ok(back == 0.0, || format!("crack {crack}: reverse flow {back:e} at Δp {}", dp / BAR));
            }
            // fully open from crack + band on: the rated restriction
            let full = o.port_flows(&[(crack + dpr.max(0.5)) * BAR + 1.0, 0.0], &[])[1];
            c.ok(full > 0.0, || "never opens".into());
        }
    }
    c.done("check valve");
}

#[test]
fn pilot_operated_check_opens_on_pilot() {
    // the pilot opens the reverse direction when pX·ratio > p2 + crack·ratio, fully one band later
    let mut c = Check::default();
    let (crack, ratio) = (0.5 * BAR, 3.0);
    let o = one("check", "h_poc", &[("1", 0), ("2", 1), ("X", 2)], json!({"crack": crack, "q": 60.0 * LPM, "dpr": 3.0 * BAR, "ratio": ratio}), &hyd(3));
    let k = 60.0 * LPM / (3.0 * BAR).sqrt();
    for &p2 in &[20.0 * BAR, 80.0 * BAR, 150.0 * BAR] {
        for &px in &lin(0.0, 70.0 * BAR, 141) {
            let q = o.port_flows(&[0.0, p2, px], &[])[1];
            let po = clamp01((px * ratio - p2 - crack * ratio) / (0.5 * BAR * ratio));
            let want = orifice(k, -p2, o.ctx.dpt) * po;
            c.ok(close(q, want, 1e-12, 1e-25), || format!("p2 {} pX {}: {q:e} want {want:e}", p2 / BAR, px / BAR));
        }
    }
    c.done("pilot-operated check");
}

// ---------------------------------------------------------------- flow controls ----

#[test]
fn compensated_flow_control_holds_flow_against_pressure() {
    // a pressure-compensated flow control passes Q_set = Q_rated·open whatever the pressure drop once Δp ≥ Δp_comp,
    // in either direction, at any pressure level; below Δp_comp it follows the orifice law scaled to meet Q_set
    let mut c = Check::default();
    for &qr in &[10.0, 20.0, 60.0] {
        for &open in &[5.0, 25.0, 50.0, 100.0] {
            for &dpc in &[3.0, 6.0, 10.0] {
                let o = one("flow", "h_fcv2", &[("1", 0), ("2", 1)], json!({"q": qr * LPM, "open": open, "dpc": dpc * BAR, "dpr": 5.0 * BAR}), &hyd(2));
                let qs = qr * LPM * open / 100.0;
                for &dp in &lin(dpc * BAR, 300.0 * BAR, 100) {
                    for &lvl in &[0.0, 50.0 * BAR] {
                        let q = o.port_flows(&[lvl + dp, lvl], &[])[1];
                        c.ok(close(q, qs, 1e-12, 0.0), || format!("q {qr} open {open} dpc {dpc} Δp {}: {q:e} want {qs:e}", dp / BAR));
                        let r = o.port_flows(&[lvl, lvl + dp], &[])[1];
                        c.ok(close(r, -qs, 1e-12, 0.0), || format!("reverse Δp {}: {r:e}", dp / BAR));
                    }
                }
                // continuous at Δp_comp and monotonic below it
                let below = o.port_flows(&[dpc * BAR * (1.0 - 1e-9), 0.0], &[])[1];
                c.ok(close(below, qs, 1e-6, 0.0), || format!("jump at Δp_comp: {below:e} vs {qs:e}"));
                let mut prev = 0.0;
                for &dp in &lin(0.0, dpc * BAR, 50) {
                    let q = o.port_flows(&[dp, 0.0], &[])[1];
                    c.ok(q >= prev - 1e-18, || format!("not monotonic at {}", dp / BAR));
                    prev = q;
                }
            }
        }
    }
    c.done("compensated flow control");
}

#[test]
fn throttle_follows_the_orifice_law_and_viscosity() {
    // throttle: Q = K·open·√Δp, K from its rating (Q_rated at Δp_rated); a needle throttle scales with vf^-0.5, a fixed
    // (long) restriction with vf^-1, an orifice not at all
    let mut c = Check::default();
    for &(id, exp) in &[("h_throttle", 0.5), ("h_throttle_fixed", 1.0), ("h_orifice", 0.0)] {
        for &vf in &[0.4, 1.0, 3.0] {
            for &open in &[10.0, 50.0, 100.0] {
                let mut o = one("flow", id, &[("1", 0), ("2", 1)], json!({"q": 20.0 * LPM, "dpr": 5.0 * BAR, "open": open}), &hyd(2));
                o.ctx.vf = vf;
                o.ctx.dpt = 0.15 * BAR * (vf * vf).clamp(0.1, 20.0);
                let k = 20.0 * LPM / (5.0 * BAR).sqrt() * open / 100.0 * vf.powf(-exp);
                for &dp in &geo(0.01 * BAR, 300.0 * BAR, 60) {
                    let q = o.port_flows(&[dp, 0.0], &[])[1];
                    let want = orifice(k, dp, o.ctx.dpt);
                    c.ok(close(q, want, 1e-12, 0.0), || format!("{id} vf {vf} open {open} Δp {}: {q:e} want {want:e}", dp / BAR));
                    c.ok(o.port_flows(&[0.0, dp], &[])[1] == -q, || format!("{id}: not symmetric"));
                }
            }
        }
    }
    c.done("throttles");
}

#[test]
fn one_way_flow_control_free_direction() {
    // one-way throttle: throttled both ways, plus free flow 1 → 2 through its check above the cracking pressure
    let mut c = Check::default();
    let o = one("flow", "h_oneway", &[("1", 0), ("2", 1)], json!({"q": 20.0 * LPM, "dpr": 5.0 * BAR, "open": 50, "qfree": 60.0 * LPM, "crack": 0.3 * BAR}), &hyd(2));
    let thr = |dp: f64| orifice(20.0 * LPM / (5.0 * BAR).sqrt() * 0.5, dp, o.ctx.dpt);
    let free = Restr::new(60.0 * LPM, 3.0 * BAR, true);
    for &dp in &lin(0.0, 50.0 * BAR, 201) {
        let fw = o.port_flows(&[dp, 0.0], &[])[1];
        let extra = if dp > 0.3 * BAR { free.q(o.ctx.dpt, dp, 0.0, clamp01((dp - 0.3 * BAR) / (0.5 * BAR))) } else { 0.0 };
        c.ok(close(fw, thr(dp) + extra, 1e-12, 1e-25), || format!("forward Δp {}: {fw:e}", dp / BAR));
        let bw = o.port_flows(&[0.0, dp], &[])[1];
        c.ok(close(bw, -thr(dp), 1e-12, 1e-25), || format!("throttled direction Δp {}: {bw:e}", dp / BAR));
    }
    c.done("one-way flow control");
}

#[test]
fn flow_divider_splits_by_ratio() {
    let mut c = Check::default();
    for &ratio in &[30.0, 50.0, 70.0] {
        let o = one("flow", "h_divider", &[("P", 0), ("A", 1), ("B", 2)], json!({"ratio": ratio, "q": 60.0 * LPM, "dpr": 5.0 * BAR, "acc": 3}), &hyd(3));
        let mut rng = Rng(77);
        for _ in 0..400 {
            let pp = rng.range(20.0, 250.0) * BAR;
            let (pa, pb) = (rng.range(0.0, pp / BAR - 1.0) * BAR, rng.range(0.0, pp / BAR - 1.0) * BAR);
            let q = o.port_flows(&[pp, pa, pb], &[]);
            let tot = -q[0];
            c.ok(close(q[1] + q[2], tot, 1e-12, 0.0), || "divider loses oil".into());
            // A gets the set share, or (inside the accuracy band) what its own line passes
            let share = q[1] / tot;
            c.ok((share - ratio / 100.0).abs() <= 0.03 + 1e-12, || format!("ratio {ratio}: A gets {:.4} of the flow", share));
        }
    }
    c.done("flow divider");
}

// ---------------------------------------------------------------- actuators ----

fn cyl(id: &str, bore: f64, rod: f64, stroke: f64, extra: serde_json::Value, media: &[&str]) -> One {
    let mut v = json!({"bore": bore, "rod": rod, "stroke": stroke, "load": 0, "mpist": 2, "friction": 400, "angle": 0});
    for (k, x) in extra.as_object().unwrap() {
        v[k] = x.clone();
    }
    one("cylinder", id, &[("A", 0), ("B", 1)], v, media)
}

#[test]
fn cylinder_force_and_area_ratio() {
    // force on the rod F = pA·Ac − pB·Ar − F_load (no spring, horizontal); Ac = πD²/4, Ar = π(D² − d²)/4
    let mut c = Check::default();
    for &bore in &[0.025, 0.04, 0.063, 0.1, 0.16] {
        for &rf in &[0.0, 0.3, 0.5, 0.7] {
            let rod = bore * rf;
            for &fext in &[0.0, 2000.0, -500.0] {
                let o = cyl("h_cyl_double", bore, rod, 0.3, json!({"fext": fext}), &hyd(2));
                let (ac, ar) = (PI * bore * bore / 4.0, PI * (bore * bore - rod * rod) / 4.0);
                for &pa in &lin(0.0, 250.0 * BAR, 11) {
                    for &pb in &lin(0.0, 250.0 * BAR, 11) {
                        let st = o.state(&[pa, pb], &[0.1, 0.0]);
                        let f = st["F"].as_f64().unwrap();
                        let want = pa * ac - pb * ar - fext;
                        c.ok(close(f, want, 1e-12, 1e-6), || format!("D {bore} d {rod} pA {} pB {}: F {f} want {want}", pa / BAR, pb / BAR));
                    }
                }
                // balance: the rod pressure that holds the cap pressure is pA·Ac/Ar (area ratio φ = Ac/Ar)
                let pb = 100.0 * BAR * ac / ar;
                let f = o.state(&[100.0 * BAR, pb], &[0.1, 0.0])["F"].as_f64().unwrap();
                c.ok(close(f, -fext, 1e-9, 1e-6), || format!("D {bore} d {rod}: unbalanced by {f} at the area ratio"));
            }
        }
    }
    c.done("cylinder force");
}

#[test]
fn cylinder_flow_and_chamber_capacity() {
    // oil taken by the chambers at speed v: A port −Ac·v, B port +Ar·v; chamber capacities (V_dead + A·x)/β and
    // (V_dead + Ar·(L − x))/β (the line capacitance V/β of each chamber)
    let mut c = Check::default();
    for &bore in &[0.032, 0.063, 0.125] {
        for &stroke in &[0.1, 0.5, 1.2] {
            let rod = bore * 0.5;
            let o = cyl("h_cyl_double", bore, rod, stroke, json!({"dead": 3e-5}), &hyd(2));
            let (ac, ar) = (PI * bore * bore / 4.0, PI * (bore * bore - rod * rod) / 4.0);
            for &x in &lin(0.0, stroke, 11) {
                for &v in &[-0.3, -0.01, 0.0, 0.05, 0.4] {
                    let q = o.port_flows(&[50.0 * BAR, 10.0 * BAR], &[x, v]);
                    c.ok(close(q[0], -ac * v, 1e-12, 1e-20) && close(q[1], ar * v, 1e-12, 1e-20), || format!("D {bore} v {v}: {q:?}"));
                }
                let cap = o.caps(&[0.0, 0.0], &[x, 0.0]);
                c.ok(close(cap[0], (3e-5 + ac * x) / 1.4e9, 1e-12, 0.0) && close(cap[1], (3e-5 + ar * (stroke - x)) / 1.4e9, 1e-12, 0.0), || format!("D {bore} L {stroke} x {x}: {cap:?}"));
            }
        }
    }
    c.done("cylinder flow / capacity");
}

#[test]
fn cylinder_motion_law_and_stiction() {
    // moving: m·dv/dt = F − sign·F_fric − b·v; at rest the rod breaks away only when |F| exceeds the friction
    let mut c = Check::default();
    let (bore, rod) = (0.063, 0.036);
    for &fric in &[100.0, 400.0, 2000.0] {
        for &load in &[0.0, 200.0, 1000.0] {
            let o = cyl("h_cyl_double", bore, rod, 0.3, json!({"friction": fric, "load": load, "vis": 2500.0, "startFrac": 0.5}), &hyd(2));
            let ac = PI * bore * bore / 4.0;
            let m = load + 2.0;
            // break-away exactly at the friction force
            let p_brk = fric / ac;
            let mut x = vec![0.15, 0.0];
            o.disc(&[p_brk * 0.999, 0.0], &mut x);
            c.ok(o.state(&[p_brk * 0.999, 0.0], &x)["mode"] == "stuck", || format!("fric {fric}: moves below break-away"));
            o.disc(&[p_brk * 1.001 + 1.0, 0.0], &mut x);
            c.ok(o.state(&[p_brk * 1.001, 0.0], &x)["mode"] == "moving +", || format!("fric {fric}: does not move above break-away"));
            for &pa in &lin(p_brk * 1.1, 200.0 * BAR, 9) {
                for &v in &[0.0, 0.05, 0.2] {
                    let d = o.deriv(&[pa, 0.0], &[0.15, v]);
                    let want = (pa * ac - fric - 2500.0 * v) / m;
                    c.ok(close(d[0], v, 1e-15, 0.0) && close(d[1], want, 1e-10, 1e-9), || format!("fric {fric} load {load} pA {} v {v}: {d:?} want {want}", pa / BAR));
                }
            }
        }
    }
    c.done("cylinder motion");
}

/// Spring of a single-acting cylinder (Dec 28 fix: `sf = -spring·(F0 + ks·x)` had the wrong sign, so a vented
/// spring-return cylinder extended on its own): the return spring pulls the rod in, the extend spring pushes it out.
#[test]
fn single_acting_spring_return() {
    // spring return: F = pA·Ac − (F0 + ks·x); spring extend: F = (F0 + ks·(L − x)) − pB·Ar
    let mut c = Check::default();
    for &ks in &[1.0, 3.0, 10.0] {
        let o = one("cylinder", "h_cyl_single", &[("A", 0)], json!({"bore": 0.04, "stroke": 0.1, "F0": 300, "ks": ks, "friction": 0, "load": 0}), &hyd(1));
        let ac = PI * 0.04 * 0.04 / 4.0;
        let e = one("cylinder", "p_cyl_spring_ext", &[("B", 0)], json!({"bore": 0.02, "rod": 0.008, "stroke": 0.025, "F0": 25, "ks": ks, "friction": 0, "load": 0}), &air(1));
        let ar = PI * (0.02 * 0.02 - 0.008 * 0.008) / 4.0;
        for &u in &lin(0.0, 1.0, 11) {
            for &pa in &lin(0.0, 10.0 * BAR, 11) {
                let x = 0.1 * u;
                let f = o.state(&[10.0 * pa], &[x, 0.0])["F"].as_f64().unwrap();
                let want = 10.0 * pa * ac - (300.0 + ks * 1000.0 * x);
                c.ok(close(f, want, 1e-12, 1e-6), || format!("spring return ks {ks} x {x} pA {}: {f} want {want}", 10.0 * pa / BAR));
                let x = 0.025 * u;
                let f = e.state(&[pa], &[x, 0.0])["F"].as_f64().unwrap();
                let want = (25.0 + ks * 1000.0 * (0.025 - x)) - pa * ar;
                c.ok(close(f, want, 1e-12, 1e-6), || format!("spring extend ks {ks} x {x} pB {}: {f} want {want}", pa / BAR));
            }
        }
    }
    c.done("single acting cylinder");
}

#[test]
fn hydraulic_motor_flow_torque_and_stall() {
    // flow Q = k·ω with k = Vg/2π / (1 − (1 − ηv)/vf) (leakage), torque Vg/2π·ηm·Δp; it breaks away only when the
    // hydraulic torque beats the load torque, and then J·dω/dt = Vg/2π·ηm·Δp − T_load − b·ω
    let mut c = Check::default();
    for &vg in &[8e-6, 32e-6, 160e-6] {
        for &(ev, em) in &[(100.0, 100.0), (96.0, 92.0), (90.0, 85.0)] {
            for &tl in &[5.0, 50.0, 300.0] {
                let o = one("motor", "h_motor_fixed", &[("A", 0), ("B", 1)], json!({"vg": vg, "ev": ev, "em": em, "torque": tl, "inertia": 10}), &hyd(2));
                let k0 = vg / (2.0 * PI);
                let k = k0 / (1.0 - (1.0 - ev / 100.0));
                for &w in &[-50.0, 0.0, 10.0, 150.0] {
                    let q = o.port_flows(&[100.0 * BAR, 0.0], &[w, 0.0]);
                    c.ok(close(q[0], -k * w, 1e-12, 1e-20) && close(q[1], k * w, 1e-12, 1e-20), || format!("Vg {vg} ω {w}: {q:?}"));
                }
                let dp_brk = tl / (k0 * em / 100.0);
                let mut x = vec![0.0, 0.0];
                o.disc(&[dp_brk * 0.999, 0.0], &mut x);
                c.ok(o.deriv(&[dp_brk * 0.999, 0.0], &x)[0] == 0.0, || format!("Vg {vg} T {tl}: turns below break-away"));
                o.disc(&[dp_brk * 1.001 + 1.0, 0.0], &mut x);
                for &dp in &lin(dp_brk * 1.01, dp_brk * 3.0 + BAR, 7) {
                    let d = o.deriv(&[dp, 0.0], &[20.0, 0.0]);
                    let want = (k0 * em / 100.0 * dp - tl - 0.02 * 20.0) / 0.1;
                    c.ok(close(d[0], want, 1e-10, 1e-9) && d[1] == 20.0, || format!("Vg {vg} T {tl} Δp {}: {d:?} want {want}", dp / BAR));
                }
            }
        }
    }
    c.done("hydraulic motor");
}

#[test]
fn motor_brake_releases_with_pilot() {
    // spring-applied brake adds tb to the load torque until the pilot reaches its release pressure (blended over
    // max(0.2·p_rel, 1 bar) below it)
    let mut c = Check::default();
    let (tb, prel) = (400.0, 15.0 * BAR);
    let o = one("motor", "h_motor_brake", &[("A", 0), ("B", 1), ("X", 2)], json!({"vg": 160e-6, "ev": 100, "em": 100, "torque": 50, "tb": tb, "prel": prel, "inertia": 10}), &hyd(3));
    let band = (0.2 * prel).max(BAR);
    let k0 = 160e-6 / (2.0 * PI);
    for &px in &lin(0.0, 20.0 * BAR, 41) {
        let tlf = 50.0 + tb * ((prel - px) / band).clamp(0.0, 1.0);
        let dp = 200.0 * BAR;
        let mut x = vec![0.0, 0.0];
        o.disc(&[dp, 0.0, px], &mut x);
        let d = o.deriv(&[dp, 0.0, px], &[1.0, 0.0])[0];
        c.ok(close(d, (k0 * dp - tlf - 0.02) / 0.1, 1e-10, 1e-9), || format!("pX {}: {d}", px / BAR));
    }
    c.done("motor brake");
}

// ---------------------------------------------------------------- accumulators ----

#[test]
fn gas_accumulator_capacity_integrates_to_the_gas_law() {
    // oil stored above the precharge p0 (absolute): V_oil(p) = V0·(1 − (p0/p)^(1/n)); the capacity the solver uses is
    // its derivative dV/dp. Integrating the capacity from p0 + 0.25 bar (past the 0.5 bar blend) must give back the
    // stored-oil difference to 1e-6, adiabatic (n 1.4) and isothermal (n 1).
    let mut c = Check::default();
    for &(poly, n) in &[("Adiabatic (n = 1.4)", 1.4), ("Isothermal (n = 1)", 1.0)] {
        for &v0 in &[0.001, 0.004, 0.032] {
            for &pre in &[10.0, 50.0, 90.0, 150.0] {
                let o = one("accumulator", "h_accu", &[("P", 0)], json!({"vol": v0, "pre": pre * BAR, "poly": poly}), &hyd(1));
                let p0 = pre * BAR + PATM;
                let oil = |p: f64| o.state(&[p], &[])["oil"].as_f64().unwrap();
                let lo = pre * BAR + 0.25 * BAR;
                for &hi in &[pre * 1.2 * BAR + BAR, pre * 2.0 * BAR, pre * 3.0 * BAR] {
                    // Simpson over 2000 panels
                    let m = 2000;
                    let h = (hi - lo) / m as f64;
                    let mut s = 0.0;
                    for i in 0..=m {
                        let w = if i == 0 || i == m { 1.0 } else if i % 2 == 1 { 4.0 } else { 2.0 };
                        s += w * o.caps(&[lo + i as f64 * h], &[])[0];
                    }
                    s *= h / 3.0;
                    let want = oil(hi) - oil(lo);
                    let gas = v0 * ((p0 / (lo + PATM)).powf(1.0 / n) - (p0 / (hi + PATM)).powf(1.0 / n));
                    c.ok(close(s, want, 1e-6, 0.0) && close(want, gas, 1e-12, 0.0), || format!("{poly} V0 {v0} p0 {pre}: ∫C dp {s:e}, oil {want:e}, gas law {gas:e}"));
                }
                // no capacity below the precharge (less 0.25 bar)
                c.ok(o.caps(&[pre * BAR - 0.26 * BAR], &[])[0] == 0.0, || "capacity below the precharge".into());
            }
        }
    }
    c.done("gas accumulator");
}

#[test]
fn spring_accumulator_is_linear() {
    let mut c = Check::default();
    for &(v0, pre, pf) in &[(0.001, 90.0, 130.0), (0.005, 20.0, 60.0)] {
        let o = one("accumulator", "h_accu_spring", &[("P", 0)], json!({"vol": v0, "pre": pre * BAR, "pfull": pf * BAR}), &hyd(1));
        for &p in &lin((pre + 0.3) * BAR, (pf - 0.3) * BAR, 40) {
            let cap = o.caps(&[p], &[])[0];
            c.ok(close(cap, v0 / ((pf - pre) * BAR), 1e-12, 0.0), || format!("p {}: {cap:e}", p / BAR));
            let oil = o.state(&[p], &[])["oil"].as_f64().unwrap();
            c.ok(close(oil, v0 * (p - pre * BAR) / ((pf - pre) * BAR), 1e-9, 1e-15), || format!("p {}: oil {oil:e}", p / BAR));
        }
    }
    c.done("spring accumulator");
}

#[test]
fn accumulator_initial_charge() {
    let mut c = Check::default();
    for &(init, want) in &[("Empty", None), ("Precharged", Some(90.0 * BAR)), ("Full", Some(90.0 * BAR * 2.5))] {
        let o = one("accumulator", "h_accu", &[("P", 0)], json!({"vol": 0.004, "pre": 90.0 * BAR, "init": init}), &hyd(1));
        let got = o.el().init_p.map(|(_, p)| p);
        c.ok(match (got, want) { (None, None) => true, (Some(g), Some(w)) => close(g, w, 1e-9, 0.0), _ => false }, || format!("{init}: {got:?}"));
    }
    c.done("accumulator start");
}

// ---------------------------------------------------------------- lines, filters, thermal ----

#[test]
fn hose_and_line_parts_pass_their_rating() {
    let mut c = Check::default();
    for &(qr, dpr) in &[(150.0, 0.5), (60.0, 1.0), (300.0, 2.0)] {
        let o = one("connection", "h_hose", &[("1", 0), ("2", 1)], json!({"q": qr * LPM, "dpr": dpr * BAR}), &hyd(2));
        for &lvl in &[0.0, 100.0 * BAR] {
            let q = o.port_flows(&[lvl + dpr * BAR, lvl], &[]);
            c.ok(close(q[1], qr * LPM, 1e-12, 0.0) && q[0] == -q[1], || format!("rated {qr} at {dpr}: {q:?}"));
        }
    }
    // a multi-port rotary union joins its first port to every other one
    let o = one("connection", "h_rotary_trans", &[("1", 0), ("2", 1), ("3", 2)], json!({}), &hyd(3));
    let f = o.node_flows(&[0.5 * BAR, 0.0, 0.0], &[]);
    c.ok(close(f[1], 150.0 * LPM, 1e-12, 0.0) && close(f[2], 150.0 * LPM, 1e-12, 0.0) && close(f[0], -300.0 * LPM, 1e-12, 0.0), || format!("rotary union {f:?}"));
    c.done("line parts");
}

#[test]
fn filter_clogging_and_bypass() {
    // a clogged element passes 1/√(1/(1 − clog)) of its rating; the bypass opens over 0.5 bar above its setting
    let mut c = Check::default();
    for &clog in &[0.0, 50.0, 90.0, 99.0] {
        let o = one("filter", "h_filter_bypass", &[("1", 0), ("2", 1)], json!({"q": 100.0 * LPM, "dpr": 0.5 * BAR, "dp": 3.0 * BAR, "clog": clog}), &hyd(2));
        let k = 100.0 * LPM / (0.5 * BAR).sqrt() * (1.0 - clog / 100.0f64).max(0.01).sqrt();
        let full = Restr::new(200.0 * LPM, BAR, true);
        for &dp in &lin(0.0, 6.0 * BAR, 121) {
            let q = o.port_flows(&[dp, 0.0], &[])[1];
            let by = if dp > 3.0 * BAR { full.q(o.ctx.dpt, dp, 0.0, clamp01((dp - 3.0 * BAR) / (0.5 * BAR))) } else { 0.0 };
            let want = orifice(k, dp, o.ctx.dpt) + by;
            c.ok(close(q, want, 1e-12, 1e-25), || format!("clog {clog} Δp {}: {q:e} want {want:e}", dp / BAR));
        }
    }
    c.done("filter");
}

#[test]
fn heater_and_cooler_heat_balance() {
    // heater: P while the oil is below its setting; cooler: −P·(T − T_amb)/40 K × (its flow / rated flow) above it
    let mut c = Check::default();
    let mut h = one("heater", "h_heater", &[], json!({"p": 2000.0, "tset": 308.15}), &hyd(0));
    for &t in &lin(10.0, 60.0, 51) {
        h.ctx.temp = t;
        let acc = h.post(&[], &[]);
        c.ok(acc.heat == if t < 35.0 { 2000.0 } else { 0.0 }, || format!("heater at {t} °C: {}", acc.heat));
    }
    let mut co = one("cooler", "h_cooler", &[("1", 0), ("2", 1)], json!({"p": 3000.0, "tset": 318.15, "q": 60.0 * LPM, "dpr": BAR}), &hyd(2));
    co.ctx.tamb = 25.0;
    for &t in &lin(20.0, 80.0, 61) {
        co.ctx.temp = t;
        for &dp in &[0.0, 0.25 * BAR, BAR, 4.0 * BAR] {
            let q = orifice(60.0 * LPM / BAR.sqrt(), dp, co.ctx.dpt);
            let want = if t > 45.0 { -3000.0 * (t - 25.0).max(0.0) / 40.0 * clamp01(q / (60.0 * LPM)) } else { 0.0 };
            let got = co.post(&[dp, 0.0], &[]).heat;
            c.ok(close(got, want, 1e-12, 1e-12), || format!("cooler at {t} °C Δp {}: {got} want {want}", dp / BAR));
        }
    }
    c.done("heater / cooler");
}

#[test]
fn intensifier_pressure_ratio() {
    // delivers into OUT until p_OUT = ratio·p_IN; nothing above that
    let mut c = Check::default();
    for &rr in &[200.0, 400.0, 800.0] {
        let o = one("intensifier", "h_intensifier", &[("IN", 0), ("OUT", 1), ("R", 2)], json!({"ratio": rr, "q": 3.0 * LPM}), &hyd(3));
        let ratio = rr / 100.0;
        for &pin in &lin(10.0 * BAR, 60.0 * BAR, 11) {
            for &f in &[0.5, 0.99, 1.0, 1.01, 1.5] {
                let q = o.port_flows(&[pin, ratio * pin * f, 0.0], &[]);
                c.ok(if f < 1.0 { q[1] > 0.0 } else { q[1] == 0.0 }, || format!("ratio {ratio} p_in {} × {f}: {q:?}", pin / BAR));
                c.ok(close(-q[0], ratio * q[1], 1e-12, 0.0), || format!("inlet takes ratio × the delivery: {q:?}"));
            }
        }
    }
    c.done("intensifier ratio");
}

#[test]
fn intensifier_conserves_oil() {
    let o = one("intensifier", "h_intensifier", &[("IN", 0), ("OUT", 1), ("R", 2)], json!({"ratio": 400, "q": 3.0 * LPM}), &hyd(3));
    let q = o.port_flows(&[40.0 * BAR, 100.0 * BAR, 0.0], &[]);
    assert!(q.iter().sum::<f64>().abs() < 1e-15, "IN {:.3} OUT {:.3} R {:.3} L/min: creates {:.3} L/min", q[0] * 60000.0, q[1] * 60000.0, q[2] * 60000.0, q.iter().sum::<f64>() * 60000.0);
}

#[test]
fn pressure_switch_hysteresis() {
    // closes at the setting rising, opens again 5 % + 0.05 bar lower falling
    let mut c = Check::default();
    for &sp in &[20.0, 100.0, 200.0] {
        let o = one("switch", "h_pswitch", &[("P", 0)], json!({"set": sp * BAR, "hyst": 5}), &hyd(1));
        let hy = sp * BAR * 0.05 + 0.05 * BAR;
        let up: Vec<f64> = lin(0.0, sp * 1.2 * BAR, 241);
        let mut on = false;
        for &p in up.iter().chain(up.iter().rev()) {
            o.disc(&[p], &mut []);
            let s = o.state(&[p], &[])["on"].as_bool().unwrap();
            if p >= sp * BAR {
                on = true
            } else if p < sp * BAR - hy {
                on = false
            }
            c.ok(s == on, || format!("set {sp} at {} bar: {s}", p / BAR));
        }
        // the event function crosses zero exactly at the switching points
        o.disc(&[0.0], &mut []);
        c.ok(o.roots(&[sp * BAR], &[])[0].abs() < 1e-9, || "rising root".into());
        o.disc(&[sp * 1.1 * BAR], &mut []);
        c.ok(o.roots(&[sp * BAR - hy], &[])[0].abs() < 1e-6, || "falling root".into());
    }
    c.done("pressure switch");
}
