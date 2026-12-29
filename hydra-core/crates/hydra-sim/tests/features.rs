// Backtests of the 0.8 engine features (Dec 23 / Dec 28):
//  * pumps run only from a prime mover: the app writes the shaft speed into the pump's live "n" (0 with nothing
//    driving it); with n = 0 the pump gives no flow and the circuit no pressure, and it delivers again when driven,
//  * a pump dead-headed with no relief stalls at its stall pressure and the run says so,
//  * hydraulic motor stall: a load torque above Δp_max·Vg·ηm/2π (Δp_max set by the relief) holds the motor still and
//    the relief takes all the flow; a load just under it turns,
//  * screw and winch loads (the app turns them into an equivalent torque F·lead/(2π·η) or m·g·r): steady torque
//    balance and speed from the flow,
//  * flow arrow directions: the signs of the port flows the app draws (into / out of each node) while extending and
//    retracting,
//  * each sheet runs on its own: two circuits with no node in common run as if each ran alone.
mod common;
use common::*;
use hydra_sim::Engine;
use serde_json::{json, Value};

const LPM: f64 = 1.0 / 60000.0;

fn golden(prefix: &str) -> Value {
    corpus("golden").into_iter().find(|c| c["name"].as_str().unwrap().starts_with(prefix)).unwrap()
}
fn key_of(c: &Value, tag: &str) -> String {
    c["circuit"]["els"].as_array().unwrap().iter().find(|e| e["tag"] == tag).unwrap()["key"].as_str().unwrap().to_string()
}
fn node_of(c: &Value, tag: &str, port: &str) -> usize {
    c["circuit"]["els"].as_array().unwrap().iter().find(|e| e["tag"] == tag).unwrap()["ports"][port].as_u64().unwrap() as usize
}
fn pump_q(e: &Engine, tag: &str) -> f64 {
    el_state(e, tag)["q"].as_f64().unwrap()
}

#[test]
fn pump_without_prime_mover_gives_nothing() {
    let c = golden("golden 1 ");
    let mut e = Engine::from_json(&c["circuit"].to_string()).unwrap();
    let pk = key_of(&c, "P1");
    let pp = node_of(&c, "P1", "P");
    assert!(e.set_live(&pk, "n", 0.0), "pump has a live shaft speed");
    e.run(1.0).unwrap();
    assert!(pump_q(&e, "P1") == 0.0 && e.y[pp].abs() < 0.01 * BAR, "undriven pump: q {} L/min, p {} bar", pump_q(&e, "P1") / LPM, e.y[pp] / BAR);
    // the motor starts: rated speed, the pressure climbs to the relief setting
    e.set_live(&pk, "n", 1450.0);
    e.run(1.0).unwrap();
    assert!(pump_q(&e, "P1") > 20.0 * LPM && e.y[pp] > 99.0 * BAR, "driven pump: q {} L/min, p {} bar", pump_q(&e, "P1") / LPM, e.y[pp] / BAR);
    // a stalled motor (speed back to 0): the pump stops, the relief closes, the pressure stays trapped, nothing flows
    e.set_live(&pk, "n", 0.0);
    e.run(0.5).unwrap();
    assert!(pump_q(&e, "P1") == 0.0, "pump still delivers after its motor stopped");
}

#[test]
fn dead_headed_pump_stalls_at_its_stall_pressure() {
    let js = circuit(
        &["hydraulic", "hydraulic"],
        &[0.0, 1e-3],
        vec![part("tank", "h_tank", "T1", &[("T", 0)], json!({})), part("pump", "h_pump_fixed", "P1", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 95, "pstall": 300.0 * BAR}))],
        settings(),
    );
    let mut e = Engine::from_json(&js).unwrap();
    e.run(2.0).unwrap();
    // delivery falls to 0 over the stall band 0.03·pstall + 1 bar below pstall: the pressure ends inside that band
    assert!(e.y[1] <= 300.0 * BAR && e.y[1] > 300.0 * BAR - (0.03 * 300.0 + 1.0) * BAR, "stall pressure {} bar", e.y[1] / BAR);
    assert!(e.warns.iter().any(|w| w.contains("stalls")), "no stall warning: {:?}", e.warns);
}

fn motor_rig(vg: f64, torque: f64, inertia: f64, relief: f64) -> String {
    circuit(
        &["hydraulic"; 3],
        &[0.0, 1e-4, 1e-4],
        vec![
            part("tank", "h_tank", "T1", &[("T", 0)], json!({})),
            part("pump", "h_pump_fixed", "P1", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 100})),
            part("pressure", "h_relief", "R1", &[("P", 1), ("T", 0)], json!({"set": relief})),
            part("motor", "h_motor_drain", "M1", &[("A", 1), ("B", 2), ("L", 0)], json!({"vg": vg, "ev": 100, "em": 92, "torque": torque, "inertia": inertia, "leak": 2.0 * LPM})),
            part("tank", "h_tank", "T2", &[("T", 2)], json!({})),
        ],
        settings(),
    )
}

#[test]
fn hydraulic_motor_stalls_above_its_relief_torque() {
    let (vg, relief) = (32e-6, 100.0 * BAR);
    // the relief opens at 100 bar and passes the pump flow at its override: Δp_max a little above the setting
    let t_max = relief * vg * 0.92 / (2.0 * std::f64::consts::PI);
    for &(f, turns) in &[(1.1, false), (0.9, true)] {
        let mut e = Engine::from_json(&motor_rig(vg, t_max * f, 10.0, relief)).unwrap();
        e.run(3.0).unwrap();
        let w = el_state(&e, "M1")["w"].as_f64().unwrap();
        let rq = el_state(&e, "R1")["q"].as_f64().unwrap();
        if turns {
            assert!(w > 10.0, "load {:.0} % of the relief torque: motor should turn, ω {w}", f * 100.0);
        } else {
            let q = 16e-6 * 1450.0 / 60.0;
            assert!(w == 0.0 && rq > 0.98 * q - 2.0 * LPM * e.y[1] / (100.0 * BAR), "load {:.0} %: ω {w}, relief passes {:.2} of {:.2} L/min", f * 100.0, rq / LPM, q / LPM);
        }
    }
}

#[test]
fn screw_and_winch_loads_balance_on_the_motor() {
    // the app's motorLoad(): screw T = F·lead/(2π·η), inertia (m·(lead/2π)² + J_screw)/0.01; winch T = m·g·r,
    // inertia (m·r² + J_drum)/0.01. Steady state: Δp·Vg·ηm/2π = T + 0.02·ω, speed (Q − leakage)·2π/Vg.
    let pi = std::f64::consts::PI;
    let screw = (10000.0 * 0.01 / (2.0 * pi * 0.9), (200.0 * (0.01f64 / (2.0 * pi)).powi(2) + 0.002) / 0.01);
    let winch = (60.0 * 9.81 * 0.15, (60.0 * 0.15 * 0.15 + 0.05) / 0.01);
    let q = 16e-6 * 1450.0 / 60.0;
    for (name, (tl, j)) in [("screw", screw), ("winch", winch)] {
        for &vg in &[50e-6, 100e-6] {
            let mut e = Engine::from_json(&motor_rig(vg, tl, j, 250.0 * BAR)).unwrap();
            e.run(4.0).unwrap();
            let w = el_state(&e, "M1")["w"].as_f64().unwrap();
            let dp = e.y[1] - e.y[2];
            let t_hyd = dp * vg * 0.92 / (2.0 * pi);
            let wq = (q - 2.0 * LPM / (100.0 * BAR) * (e.y[1] - e.y[0])) * 2.0 * pi / vg;
            assert!((t_hyd - tl - 0.02 * w).abs() < 2e-3 * tl, "{name} Vg {vg}: torque from Δp {t_hyd:.3}, load {:.3}", tl + 0.02 * w);
            assert!((w - wq).abs() < 2e-3 * wq, "{name} Vg {vg}: ω {w:.3}, from the flow {wq:.3}");
        }
    }
}

#[test]
fn flow_arrows_point_the_way_the_oil_goes() {
    // golden 2: extend (box a: P → A, B → T) then retract (box b: P → B, A → T); flows() reports + into a node,
    // − out of it, for every port of every part
    let c = golden("golden 2 ");
    let mut e = Engine::from_json(&c["circuit"].to_string()).unwrap();
    let lay = e.layout();
    let els = lay["els"].as_array().unwrap().clone();
    let at = |tag: &str| e.m.els.iter().position(|x| x.tag == tag).unwrap();
    let (pump, valve, cyl) = (at("P1"), at("V1"), at("C1"));
    let vk = key_of(&c, "V1");
    let port = |k: usize, tag: &str, p: &str| els[k]["nodes"].as_array().unwrap().iter().position(|n| n.as_u64() == Some(node_of(&c, tag, p) as u64)).unwrap();
    let (vp, va, vb, vt) = (port(valve, "V1", "P"), port(valve, "V1", "A"), port(valve, "V1", "B"), port(valve, "V1", "T"));
    let (ca, cb) = (port(cyl, "C1", "A"), port(cyl, "C1", "B"));
    let pp = port(pump, "P1", "P");
    // (the rod extends 0.4 s, about 50 mm, and is sampled 0.15 s into the faster retraction, before it is home)
    for (pos, ext, t) in [(0, true, 0.4), (2, false, 0.15)] {
        e.command(&vk, pos);
        e.run(t).unwrap();
        let f = e.flows();
        let q = |k: usize, i: usize| f["q"][k][i].as_f64().unwrap();
        let s = if ext { 1.0 } else { -1.0 };
        let checks = [
            ("pump into its outlet line", q(pump, pp) > 0.0),
            ("valve takes oil from P", q(valve, vp) < 0.0),
            ("valve feeds the working line", s * q(valve, va) > 0.0 && s * q(valve, vb) < 0.0),
            ("cylinder takes oil on the driven side", s * q(cyl, ca) < 0.0 && s * q(cyl, cb) > 0.0),
            ("valve returns to T", q(valve, vt) > 0.0),
        ];
        for (what, ok) in checks {
            assert!(ok, "{}: {what} fails: {}", if ext { "extend" } else { "retract" }, f["q"]);
        }
    }
}

#[test]
fn circuits_with_no_common_node_run_independently() {
    // two sheets' circuits put into one engine side by side (nodes renumbered) give the same curves as each alone, to
    // within the solver tolerance (the step size is shared, the physics is not)
    let a = golden("golden 1 ");
    let b = golden("golden 21 ");
    let (ca, cb) = (&a["circuit"], &b["circuit"]);
    let na = ca["n"].as_u64().unwrap() as i64;
    let mut els = ca["els"].as_array().unwrap().clone();
    for e in cb["els"].as_array().unwrap() {
        let mut e = e.clone();
        e["key"] = json!(format!("b_{}", e["key"].as_str().unwrap()));
        for (_, v) in e["ports"].as_object_mut().unwrap() {
            let n = v.as_i64().unwrap();
            if n >= 0 {
                *v = json!(n + na);
            }
        }
        els.push(e);
    }
    let cat = |k: &str| -> Value { json!(ca[k].as_array().unwrap().iter().chain(cb[k].as_array().unwrap()).cloned().collect::<Vec<_>>()) };
    let both = json!({"n": na + cb["n"].as_i64().unwrap(), "medium": cat("medium"), "vol": cat("vol"), "deg": cat("deg"), "els": els, "settings": ca["settings"]});
    let mut eb = Engine::from_json(&both.to_string()).unwrap();
    let mut e1 = Engine::from_json(&ca.to_string()).unwrap();
    let mut e2 = Engine::from_json(&cb.to_string()).unwrap();
    let (vk, _) = valve_keys(&e2)[0].clone();
    for (t, cmd) in [(0.2, None), (1.5, Some(0)), (1.5, Some(2))] {
        if let Some(p) = cmd {
            e2.command(&vk, p);
            eb.command(&format!("b_{vk}"), p);
        }
        e1.run(t).unwrap();
        e2.run(t).unwrap();
        eb.run(t).unwrap();
        for i in 0..na as usize {
            assert!((eb.y[i] - e1.y[i]).abs() < 0.02 * BAR, "oil node {i}: {} vs alone {}", eb.y[i] / BAR, e1.y[i] / BAR);
        }
        for i in 0..e2.m.n {
            assert!((eb.y[na as usize + i] - e2.y[i]).abs() < 0.02 * BAR, "air node {i}: {} vs alone {}", eb.y[na as usize + i] / BAR, e2.y[i] / BAR);
        }
        let x2 = state_index(&e2, &key_of(&b, "C1")).unwrap();
        let xb = state_index(&eb, &format!("b_{}", key_of(&b, "C1"))).unwrap();
        assert!((eb.y[xb] - e2.y[x2]).abs() < 1e-4, "cylinder: {} vs alone {}", eb.y[xb], e2.y[x2]);
    }
}
