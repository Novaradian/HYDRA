// Simulation backtests against closed-form transients and an independent integrator, on hand-built circuits:
//  * pressure build-up in a closed volume (ramp Q/C with C = (V + V_line)/β, then the first-order approach to the
//    relief's override pressure, p(t) = p∞ − (p∞ − set)·e^(−t/τ), τ = C/G),
//  * cylinder extension and retraction time = stroke·A / Q, speed = Q/A,
//  * hydraulic motor speed = Q·2π/Vg and torque = Δp·Vg/2π,
//  * accumulator discharge through an orifice against a fine RK4 integration of the same part laws,
//  * pneumatic receiver filling through a choked restriction: dm/dt = ρ0·C·p1 while p2/p1 ≤ 0.3,
//  * oil temperature from the tank heat balance, T(t) = Ta + (T0 − Ta)·e^(−t/τ) + P/k·(1 − e^(−t/τ)).
mod common;
use common::*;
use hydra_physics::{c_of_qn, orifice, Build, Circuit, Ctx, Pv, B_CRIT, KAP, RHO0, RT};
use hydra_sim::Engine;
use serde_json::json;

const LPM: f64 = 1.0 / 60000.0;
const BETA: f64 = 1.4e9;

/// pump (ηv 100 %) from a tank into node 1 of volume v1, relief from node 1 back to the tank
fn pump_into_relief(v1: f64, set: f64, qr: f64, dpr: f64, beta: f64) -> String {
    let mut st = settings();
    st["beta"] = json!(beta);
    circuit(
        &["hydraulic", "hydraulic"],
        &[0.0, v1],
        vec![
            part("tank", "h_tank", "T1", &[("T", 0)], json!({})),
            part("pump", "h_pump_fixed", "P1", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 100, "em": 100})),
            part("pressure", "h_relief", "R1", &[("P", 1), ("T", 0)], json!({"set": set, "q": qr, "dpr": dpr})),
        ],
        st,
    )
}

#[test]
fn closed_volume_pressure_build_up_and_relief_approach() {
    let mut c = Vec::new();
    let mut n = 0;
    for &beta in &[1.0e9, 1.4e9, 1.8e9] {
        for &v1 in &[0.005, 0.02] {
            let (set, qr, dpr) = (100.0 * BAR, 20.0 * LPM, 20.0 * BAR);
            let mut e = Engine::from_json(&pump_into_relief(v1, set, qr, dpr, beta)).unwrap();
            let q = 16e-6 * 1450.0 / 60.0;
            let cap = (v1 + 2e-5) / beta;
            let g = qr / dpr;
            let t1 = set * cap / q;
            let tau = cap / g;
            let pinf = set + q / g;
            let tend = t1 + 6.0 * tau;
            while e.t < tend - 1e-12 {
                e.run((tend / 200.0).min(tend - e.t)).unwrap();
                let t = e.t;
                let want = if t <= t1 { q * t / cap } else { pinf - (pinf - set) * (-(t - t1) / tau).exp() };
                n += 1;
                // 0.2 % of the end pressure: the tank line's own small back pressure (−Q/G_tank before the relief
                // opens) and the solver's 1e-6 tolerance stay well inside it
                if (e.y[1] - want).abs() > 2e-3 * pinf {
                    c.push(format!("β {beta:e} V {v1}: t {t:.4} p {:.3} bar, law {:.3} bar", e.y[1] / BAR, want / BAR));
                }
            }
        }
    }
    assert!(c.is_empty(), "{} of {n} samples off the law:\n{}", c.len(), c.join("\n"));
}

/// pump → cylinder A (or B), the other chamber to tank, relief on the pump line
fn cylinder_rig(retract: bool, bore: f64, rod: f64, stroke: f64) -> String {
    let (pa, pb) = if retract { (2, 1) } else { (1, 2) };
    circuit(
        &["hydraulic"; 3],
        &[0.0, 1e-4, 1e-4],
        vec![
            part("tank", "h_tank", "T1", &[("T", 0)], json!({})),
            part("pump", "h_pump_fixed", "P1", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 100})),
            part("pressure", "h_relief", "R1", &[("P", 1), ("T", 0)], json!({"set": 160.0 * BAR})),
            part("cylinder", "h_cyl_double", "C1", &[("A", pa), ("B", pb)], json!({"bore": bore, "rod": rod, "stroke": stroke, "load": 0, "start": if retract { "Extended" } else { "Retracted" }})),
            part("tank", "h_tank", "T2", &[("T", 2)], json!({})),
        ],
        settings(),
    )
}

#[test]
fn cylinder_stroke_time_is_volume_over_flow() {
    let mut bad = vec![];
    let mut n = 0;
    let q = 16e-6 * 1450.0 / 60.0;
    for &(bore, rf, stroke) in &[(0.04, 0.5, 0.2), (0.063, 0.57, 0.3), (0.1, 0.45, 0.5)] {
        let rod = bore * rf;
        for &retract in &[false, true] {
            let a = if retract { std::f64::consts::PI * (bore * bore - rod * rod) / 4.0 } else { std::f64::consts::PI * bore * bore / 4.0 };
            let mut e = Engine::from_json(&cylinder_rig(retract, bore, rod, stroke)).unwrap();
            let ix = state_index(&e, "k_C1").unwrap();
            let want_t = stroke * a / q;
            let (mut t20, mut t80, mut t_end) = (f64::NAN, f64::NAN, f64::NAN);
            let pos = |e: &Engine| if retract { stroke - e.y[ix] } else { e.y[ix] };
            while e.t < 2.0 * want_t + 0.5 {
                e.run(want_t / 2000.0).unwrap();
                let x = pos(&e);
                if t20.is_nan() && x >= 0.2 * stroke {
                    t20 = e.t;
                }
                if t80.is_nan() && x >= 0.8 * stroke {
                    t80 = e.t;
                }
                if x >= stroke - 1e-9 {
                    t_end = e.t;
                    break;
                }
            }
            n += 2;
            let v = 0.6 * stroke / (t80 - t20);
            if (v - q / a).abs() > 2e-3 * q / a {
                bad.push(format!("D {bore} d {rod} {}: speed {v:.5} m/s, Q/A {:.5} m/s", if retract { "retract" } else { "extend" }, q / a));
            }
            // the stroke takes stroke·A/Q plus the start (break-away, compressing the oil): 1 % or 20 ms
            if !((t_end - want_t) >= -1e-3 && (t_end - want_t) <= (0.01 * want_t).max(0.02)) {
                bad.push(format!("D {bore} d {rod} {}: stroke {t_end:.4} s, L·A/Q {want_t:.4} s", if retract { "retract" } else { "extend" }));
            }
        }
    }
    assert!(bad.is_empty(), "{} of {n} checks:\n{}", bad.len(), bad.join("\n"));
}

#[test]
fn hydraulic_motor_speed_and_torque() {
    let mut bad = vec![];
    let q = 16e-6 * 1450.0 / 60.0;
    // a motor on a stiff oil column rings (inertia on the oil spring); its case-drain leakage damps it, and the steady
    // speed is then (Q − leakage)/k with leakage G·(pA − pL), G = leak rating / 100 bar
    let gl = 2.0 * LPM / (100.0 * BAR);
    for &vg in &[10e-6, 32e-6, 80e-6] {
        for &tl in &[5.0, 15.0, 30.0] {
            let js = circuit(
                &["hydraulic"; 3],
                &[0.0, 1e-4, 1e-4],
                vec![
                    part("tank", "h_tank", "T1", &[("T", 0)], json!({})),
                    part("pump", "h_pump_fixed", "P1", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 100})),
                    part("pressure", "h_relief", "R1", &[("P", 1), ("T", 0)], json!({"set": 250.0 * BAR})),
                    part("motor", "h_motor_drain", "M1", &[("A", 1), ("B", 2), ("L", 0)], json!({"vg": vg, "ev": 100, "em": 100, "torque": tl, "inertia": 10, "leak": 2.0 * LPM})),
                    part("tank", "h_tank", "T2", &[("T", 2)], json!({})),
                ],
                settings(),
            );
            let mut e = Engine::from_json(&js).unwrap();
            e.run(3.0).unwrap();
            let w = el_state(&e, "M1")["w"].as_f64().unwrap();
            let wq = (q - gl * (e.y[1] - e.y[0]).max(0.0)) * 2.0 * std::f64::consts::PI / vg;
            let dp = e.y[1] - e.y[2];
            let t = dp * vg / (2.0 * std::f64::consts::PI);
            if (w - wq).abs() > 1e-3 * wq || (t - (tl + 0.02 * w)).abs() > 1e-3 * tl {
                bad.push(format!("Vg {vg} T {tl}: ω {w:.3} ((Q − leak)/D {wq:.3}), torque from Δp {t:.3} (load + viscous {:.3})", tl + 0.02 * w));
            }
        }
    }
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}

#[test]
fn accumulator_discharge_matches_rk4_of_the_part_laws() {
    // a charged accumulator (225 bar, precharge 90 bar) empties through an orifice into a tank line; the reference is a
    // classic RK4 at 2 µs of the same three laws (accumulator capacity, orifice, tank conductance), node capacities
    // (V + 2e-5 m³)/β
    let js = circuit(
        &["hydraulic"; 2],
        &[1e-4, 1e-3],
        vec![
            part("accumulator", "h_accu", "AC", &[("P", 0)], json!({"vol": 0.004, "pre": 90.0 * BAR, "init": "Full"})),
            part("flow", "h_orifice", "OR", &[("1", 0), ("2", 1)], json!({"q": 10.0 * LPM, "dpr": 5.0 * BAR, "open": 100})),
            part("tank", "h_tank", "T1", &[("T", 1)], json!({})),
        ],
        settings(),
    );
    let mut e = Engine::from_json(&js).unwrap();
    // the same accumulator law, built by the physics crate on its own
    let c: Circuit = serde_json::from_str(&js).unwrap();
    let mut b = Build::new(&c);
    let acc = b.build(&c.els[0]).unwrap().remove(0);
    let ctx = Ctx { t: 0.0, vf: 1.0, dpt: 0.15 * BAR, hyd: vec![true, true], beta: BETA, rho: 870.0, pilot_auto: true, temp: 40.0, tamb: 25.0 };
    let k = 10.0 * LPM / (5.0 * BAR).sqrt();
    let c0 = (1e-4 + 2e-5) / BETA;
    let c1 = (1e-3 + 2e-5) / BETA;
    let rhs = |p: [f64; 2]| -> [f64; 2] {
        let mut cc = vec![0.0; 2];
        (acc.cap.as_ref().unwrap())(&ctx, &Pv(&p), &[], &mut cc);
        let q = orifice(k, p[0] - p[1], ctx.dpt);
        [-q / (c0 + cc[0]), (q - 1e-7 * p[1]) / c1]
    };
    let mut p = [e.y[0], e.y[1]];
    assert!((p[0] - 225.0 * BAR).abs() < 1.0, "accumulator starts full: {}", p[0] / BAR);
    let h = 2e-6;
    let mut t = 0.0;
    let mut worst = 0.0f64;
    for k_out in 1..=40 {
        let t_out = 0.05 * k_out as f64;
        while t < t_out - 1e-12 {
            let k1 = rhs(p);
            let k2 = rhs([p[0] + 0.5 * h * k1[0], p[1] + 0.5 * h * k1[1]]);
            let k3 = rhs([p[0] + 0.5 * h * k2[0], p[1] + 0.5 * h * k2[1]]);
            let k4 = rhs([p[0] + h * k3[0], p[1] + h * k3[1]]);
            p[0] += h / 6.0 * (k1[0] + 2.0 * k2[0] + 2.0 * k3[0] + k4[0]);
            p[1] += h / 6.0 * (k1[1] + 2.0 * k2[1] + 2.0 * k3[1] + k4[1]);
            t += h;
        }
        e.run(t_out - e.t).unwrap();
        worst = worst.max((e.y[0] - p[0]).abs());
    }
    // the engine's own absolute tolerance on oil nodes is 0.01 bar; allow 0.05 bar over the 2 s discharge
    assert!(worst < 0.05 * BAR, "largest difference to RK4 {:.4} bar (end {:.2} bar vs {:.2} bar)", worst / BAR, e.y[0] / BAR, p[0] / BAR);
    assert!(p[0] < 150.0 * BAR, "the discharge must be well under way ({:.1} bar)", p[0] / BAR);
}

#[test]
fn receiver_fills_at_the_choked_rate() {
    // 6 bar source → restriction (Qn 100 L/min, open 50 %) → receiver; while p_R,abs ≤ 0.3·p_S,abs the mass flow is
    // ρ0·C·p_S,abs whatever the receiver pressure, so the receiver pressure rises in a straight line
    let mut bad = vec![];
    for &vr in &[0.002, 0.005, 0.02] {
        let js = circuit(
            &["pneumatic"; 3],
            &[0.0, 0.0, 0.0],
            vec![
                part("source", "p_source", "S1", &[("1", 0)], json!({"p": 6.0 * BAR, "q": 5000.0 * LPM})),
                part("flow", "p_orifice", "FT", &[("1", 0), ("2", 1)], json!({"q": 100.0 * LPM, "open": 50})),
                part("receiver", "p_receiver", "RC", &[("1", 1), ("2", 2)], json!({"vol": vr})),
            ],
            settings(),
        );
        let mut e = Engine::from_json(&js).unwrap();
        let cc = c_of_qn(100.0 * LPM) * 0.5;
        // the receiver node (line base volume 4e-6 m³ + receiver) and the dead-end node behind the receiver's own wide
        // outlet restriction fill together
        let cap = (vr + 2.0 * 4e-6) / (KAP * RT);
        let mut last = (0.0, e.y[1]);
        let mut t_choke = f64::NAN;
        while e.t < 60.0 {
            e.run(0.05).unwrap();
            let (ps, pr) = (e.y[0] + PATM, e.y[1] + PATM);
            if pr / ps <= B_CRIT - 0.01 {
                let dm = cap * (e.y[1] - last.1) / (e.t - last.0);
                let want = RHO0 * cc * ps;
                if (dm - want).abs() > 5e-3 * want {
                    bad.push(format!("V {vr}: at {:.2} bar fill rate {dm:.4e} kg/s, choked law {want:.4e}", e.y[1] / BAR));
                }
            }
            if pr / ps > B_CRIT && t_choke.is_nan() {
                t_choke = e.t;
            }
            last = (e.t, e.y[1]);
            if t_choke.is_finite() {
                break;
            }
        }
        // time to leave the choked range: Δp·C_total / (ρ0·C·p_S) with p_S at 6 bar less the source's own drop
        let ps = e.y[0] + PATM;
        let p_end = B_CRIT * ps - PATM;
        let want = p_end * cap / (RHO0 * cc * ps);
        if (t_choke - want).abs() > 0.05 + 0.01 * want {
            bad.push(format!("V {vr}: choked until {t_choke:.3} s, law {want:.3} s"));
        }
    }
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}

#[test]
fn oil_temperature_follows_the_tank_heat_balance() {
    // dead-headed pump into a relief: all hydraulic power Q·Δp becomes heat in the oil; a tank of volume V loses
    // k·(T − Ta) with k = kth·max(V/0.1 m³, 0.3); heat capacity (V + line volume)·ρ·1880 J/kg/K
    for &(vol, kth) in &[(0.06, 15.0), (0.02, 30.0)] {
        let js = circuit(
            &["hydraulic", "hydraulic"],
            &[0.0, 1e-3],
            vec![
                part("tank", "h_tank", "T1", &[("T", 0)], json!({"vol": vol, "kth": kth, "temp": 313.15, "tamb": 298.15})),
                part("pump", "h_pump_fixed", "P1", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 100, "em": 100})),
                part("pressure", "h_relief", "R1", &[("P", 1), ("T", 0)], json!({"set": 100.0 * BAR})),
            ],
            settings(),
        );
        let mut e = Engine::from_json(&js).unwrap();
        e.run(1.0).unwrap();
        let q = 16e-6 * 1450.0 / 60.0;
        let pw = q * (e.y[1] - e.y[0]);
        let k = kth * (vol / 0.1f64).max(0.3);
        let cth = (vol + 1e-3) * 870.0 * 1880.0;
        let tau = cth / k;
        let t_at = |t: f64, t0: f64| 25.0 + (t0 - 25.0) * (-t / tau).exp() + pw / k * (1.0 - (-t / tau).exp());
        let t1 = e.state()["T"].as_f64().unwrap();
        e.run(599.0).unwrap();
        let tg = e.state()["T"].as_f64().unwrap();
        let want = t_at(599.0, t1);
        assert!((tg - want).abs() < 0.002 * (want - 25.0).abs().max(1.0), "V {vol} kth {kth}: {tg:.4} °C after 600 s, heat balance {want:.4} °C (P {pw:.0} W, τ {tau:.0} s)");
    }
}

#[test]
fn single_acting_cylinder_returns_on_its_spring() {
    let js = circuit(
        &["hydraulic"],
        &[1e-4],
        vec![part("tank", "h_tank", "T1", &[("T", 0)], json!({})), part("cylinder", "h_cyl_single", "C1", &[("A", 0)], json!({"bore": 0.04, "stroke": 0.1, "startFrac": 0.5, "friction": 100}))],
        settings(),
    );
    let mut e = Engine::from_json(&js).unwrap();
    let ix = state_index(&e, "k_C1").unwrap();
    e.run(2.0).unwrap();
    assert!(e.y[ix] < 1e-3, "with its port at tank pressure the spring should push the rod home; it is at {:.1} mm of 100 mm", e.y[ix] * 1000.0);
}
