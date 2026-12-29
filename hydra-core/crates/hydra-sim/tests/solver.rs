// Solver behaviour backtests (BDF with events):
//  * convergence: results approach a tight-tolerance reference down to the fixed absolute tolerances; hmax does not
//    change them,
//  * the result does not depend on how the host cuts the run into calls (one 2 s call or 200 frames of 10 ms),
//  * event timing: a valve shift lands exactly one response time after its command; an end stop is met exactly at
//    the stroke; a pressure switch changes state at its setting (root found inside a long run call, not at its end),
//  * PLC scans are timed events: exactly one scan every scan time, outputs written at the scan instant,
//  * restarts after every discontinuity keep the state continuous,
//  * long run: a steady circuit holds its pressure for 600 s without drift.
mod common;
use common::*;
use hydra_sim::Engine;
use serde_json::{json, Value};

fn golden(prefix: &str) -> Value {
    corpus("golden").into_iter().find(|c| c["name"].as_str().unwrap().starts_with(prefix)).unwrap()
}

/// golden 2 (pump, 4/3 valve, cylinder) with another tolerance / hmax; samples x and pA every 10 ms
fn golden2(tol: f64, hmax: f64) -> Vec<(f64, f64)> {
    let mut c = golden("golden 2 ");
    c["circuit"]["settings"]["tol"] = json!(tol);
    c["circuit"]["settings"]["hmax"] = json!(hmax);
    let mut out = vec![];
    let cyl = c["circuit"]["els"].as_array().unwrap().iter().find(|e| e["tag"] == "C1").unwrap()["key"].as_str().unwrap().to_string();
    let a = c["circuit"]["els"].as_array().unwrap().iter().find(|e| e["tag"] == "C1").unwrap()["ports"]["A"].as_u64().unwrap() as usize;
    replay(&c, |e| {
        let ix = state_index(e, &cyl).unwrap();
        out.push((e.y[ix], e.y[a]));
    })
    .unwrap();
    out
}

fn err(a: &[(f64, f64)], b: &[(f64, f64)]) -> (f64, f64) {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).fold((0.0, 0.0), |m, (x, y)| (f64::max(m.0, (x.0 - y.0).abs()), f64::max(m.1, (x.1 - y.1).abs())))
}

/// The Solver dialog's tolerance is the relative tolerance; the absolute tolerances are fixed by the engine spec (oil
/// 0.01 bar, air 0.001 bar, cylinder x 0.01 mm, v 0.1 mm/s). So the results converge as the tolerance tightens until
/// the absolute tolerances dominate: every setting from 1e-4 to 1e-7 must agree with a 1e-8 reference to within that
/// absolute class (x within 2 × 0.01 mm; pressures within 0.5 bar, the pressure spikes of valve shifts included), and
/// the loosest setting must not be closer than the tightest. Measured (golden 2): x 0.010 / 0.011 / 0.0085 /
/// 0.0083 mm for 1e-4 … 1e-7.
#[test]
fn results_converge_to_the_absolute_tolerance_class() {
    let reference = golden2(1e-8, 1e-3);
    let errs: Vec<(f64, (f64, f64))> = [1e-4, 1e-5, 1e-6, 1e-7].iter().map(|&t| (t, err(&golden2(t, 1e-3), &reference))).collect();
    let txt: Vec<String> = errs.iter().map(|(t, (ex, ep))| format!("tol {t:e}: x {:.3e} mm, pA {:.4} bar", ex * 1000.0, ep / BAR)).collect();
    for (_, (ex, ep)) in &errs {
        assert!(*ex < 2e-5 && *ep < 0.5 * BAR, "off the 1e-8 reference by more than the absolute tolerance class:\n{}", txt.join("\n"));
    }
    assert!(errs[0].1 .0 >= errs[3].1 .0, "the loosest tolerance is closer to the reference than the tightest:\n{}", txt.join("\n"));
    eprintln!("{}", txt.join("\n"));
}

#[test]
fn results_do_not_depend_on_hmax_or_on_how_the_run_is_cut() {
    let base = golden2(1e-6, 1e-3);
    let (ex, ep) = err(&golden2(1e-6, 1e-4), &base);
    assert!(ex < 2e-5 && ep < 0.5 * BAR, "hmax 0.1 ms vs 1 ms: x {:.3e} mm, pA {:.3} bar", ex * 1000.0, ep / BAR);
    // one call for the whole scenario vs 10 ms frames (the app's frame loop): same state at the end
    let c = golden("golden 2 ");
    let frames = replay(&c, |_| {}).unwrap();
    let mut c1 = c.clone();
    c1["dt"] = json!(10.0);
    let whole = replay(&c1, |_| {}).unwrap();
    for i in 0..frames.y.len() {
        let tol = if i < frames.m.n { 0.05 * BAR } else { 1e-5 };
        assert!((frames.y[i] - whole.y[i]).abs() < tol, "y[{i}]: frames {} vs one call {}", frames.y[i], whole.y[i]);
    }
    assert!((frames.t - whole.t).abs() < 1e-12);
}

#[test]
fn valve_shift_lands_one_response_time_after_its_command() {
    let c = golden("golden 2 ");
    let mut e = Engine::from_json(&c["circuit"].to_string()).unwrap();
    let (key, _) = valve_keys(&e)[0].clone();
    let tag = e.m.els.iter().find(|x| x.key == key).unwrap().tag.clone();
    let resp = 0.03;
    for (k, &t0) in [0.2, 0.5137, 0.9].iter().enumerate() {
        e.run(t0 - e.t).unwrap();
        let target = if k % 2 == 0 { 0 } else { 2 };
        let before = el_state(&e, &tag)["pos"].as_u64().unwrap();
        assert!(e.command(&key, target));
        let st = el_state(&e, &tag);
        assert!((st["tSwitch"].as_f64().unwrap() - (t0 + resp)).abs() < 1e-12, "switch due {} want {}", st["tSwitch"], t0 + resp);
        e.run(resp - 1e-6).unwrap();
        assert_eq!(el_state(&e, &tag)["pos"].as_u64().unwrap(), before, "moved early (t {})", e.t);
        e.run(2e-6).unwrap();
        assert_eq!(el_state(&e, &tag)["pos"].as_u64().unwrap(), target as u64, "not shifted at t0 + response (t {})", e.t);
    }
}

#[test]
fn end_stop_is_met_exactly_at_the_stroke() {
    // golden 15: the cylinder runs into its end stop; with 0.1 s run calls the solver must still stop exactly there
    let c = golden("golden 15 ");
    let mut e = Engine::from_json(&c["circuit"].to_string()).unwrap();
    let key = c["circuit"]["els"].as_array().unwrap().iter().find(|x| x["tag"] == "C1").unwrap()["key"].as_str().unwrap().to_string();
    let ix = state_index(&e, &key).unwrap();
    let stroke = e.m.els.iter().find(|x| x.key == key).unwrap().stroke;
    let (vk, _) = valve_keys(&e)[0].clone();
    e.run(0.2).unwrap();
    e.command(&vk, 0);
    let ev0 = e.events;
    let mut seen = false;
    while e.t < 3.0 {
        e.run(0.1).unwrap();
        let x = e.y[ix];
        assert!(x <= stroke + 1e-12, "past the end stop: x {x} of {stroke}");
        if x >= stroke - 1e-12 {
            seen = true;
            assert!(e.y[ix + 1] == 0.0, "rod still moving at its stop: v {}", e.y[ix + 1]);
            let st = el_state(&e, "C1");
            assert!(st["mode"] == "seated at end" && st["impV"].as_f64().unwrap() > 0.01, "end stop not recorded: {st}");
        }
    }
    assert!(seen && e.events > ev0, "never reached the end stop ({} events)", e.events - ev0);
}

#[test]
fn pressure_switch_changes_state_at_its_setting() {
    // a pressure switch on a closed volume fed by a pump: the solver locates the root, so the switch is on exactly when
    // the pressure has reached its setting — checked at the sample right after, with 50 ms run calls
    for &set in &[20.0 * BAR, 55.0 * BAR, 90.0 * BAR] {
        let js = circuit(
            &["hydraulic", "hydraulic"],
            &[0.0, 0.05],
            vec![
                part("tank", "h_tank", "T1", &[("T", 0)], json!({})),
                part("pump", "h_pump_fixed", "P1", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 100})),
                part("pressure", "h_relief", "R1", &[("P", 1), ("T", 0)], json!({"set": 120.0 * BAR})),
                part("switch", "h_pswitch", "S1", &[("P", 1)], json!({"set": set, "hyst": 5})),
            ],
            settings(),
        );
        let mut e = Engine::from_json(&js).unwrap();
        // the pressure ramps at Q/C (C = (V + 2e-5 m³)/β): the switch must be open 0.1 % before the crossing time and
        // closed 0.1 % after it, both reached by one long run call each
        let t_set = set * (0.05 + 2e-5) / 1.4e9 / (16e-6 * 1450.0 / 60.0);
        e.run(t_set * 0.999).unwrap();
        assert!(!el_state(&e, "S1")["on"].as_bool().unwrap(), "set {} bar: closed before its setting (p {} bar)", set / BAR, e.y[1] / BAR);
        e.run(t_set * 0.002).unwrap();
        assert!(el_state(&e, "S1")["on"].as_bool().unwrap(), "set {} bar: still open after its setting (p {} bar)", set / BAR, e.y[1] / BAR);
        let mut last = (0.0, true);
        while e.t < 1.2 {
            e.run(0.05).unwrap();
            let on = el_state(&e, "S1")["on"].as_bool().unwrap();
            assert!(on == (e.y[1] >= set - 1.0), "t {:.3}: p {:.4} bar, switch {on} (set {} bar)", e.t, e.y[1] / BAR, set / BAR);
            last = (e.t, on);
        }
        assert!(last.1, "switch never closed (p {} bar)", e.y[1] / BAR);
    }
}

#[test]
fn plc_scans_are_timed_events() {
    // one scan at t = 0 and one every scan time after it, exactly; a TON's output written at the scan that sees the
    // preset elapsed, so the valve's switching time is that scan time + its response time
    let c = golden("golden 2 ");
    for &scan in &[0.001, 0.01, 0.0137] {
        let mut e = Engine::from_json(&c["circuit"].to_string()).unwrap();
        let (vk, _) = valve_keys(&e)[0].clone();
        let tag = e.m.els.iter().find(|x| x.key == vk).unwrap().tag.clone();
        let src = "PROGRAM Main\n VAR n : INT; t1 : TON; y : BOOL; END_VAR\n n := n + 1;\n t1(IN := TRUE, PT := T#200ms);\n y := t1.Q;\nEND_PROGRAM";
        e.set_plc(&json!({"src": src, "scan": scan, "io": [{"var": "y", "out": {"key": vk, "sol": "a"}}]}).to_string()).unwrap();
        let t_end = 0.7;
        e.run(t_end).unwrap();
        let n = match e.plc_get("n") {
            Some(hydra_plc::V::I(n)) => n,
            v => panic!("n = {v:?}"),
        };
        let want = (t_end / scan + 1e-9).floor() as i64 + 1;
        assert_eq!(n, want, "scan {scan}: {n} scans in {t_end} s, want {want}");
        // first scan at or after 0.2 s since the TON started at the first scan (t = 0)
        let k = (0.2 / scan - 1e-9).ceil();
        let t_out = k * scan;
        let st = el_state(&e, &tag);
        assert!((st["tSwitch"].as_f64().unwrap() - (t_out + 0.03)).abs() < 1e-9, "scan {scan}: valve due at {}, want {}", st["tSwitch"], t_out + 0.03);
        assert_eq!(st["pos"].as_u64().unwrap(), 0, "valve not shifted by the PLC");
    }
}

#[test]
fn restarts_keep_the_state_continuous() {
    // every event restarts the solver from the state it stopped at: the pressures and positions just before and just
    // after a burst of commands are the same (nothing is reset), and the run goes on finite
    let c = golden("golden 2 ");
    let mut e = Engine::from_json(&c["circuit"].to_string()).unwrap();
    let (vk, _) = valve_keys(&e)[0].clone();
    e.run(0.3).unwrap();
    for k in 0..40 {
        let y0 = e.y.clone();
        let r0 = e.restarts;
        e.command(&vk, [0, 2, 1][k % 3]);
        assert!(e.restarts > r0, "no restart after a command");
        assert_eq!(e.y, y0, "a command changed the state");
        e.run(0.013).unwrap();
        assert!(e.y.iter().all(|v| v.is_finite()), "state not finite after restart {k}");
    }
}

#[test]
fn steady_circuit_does_not_drift_over_600_s() {
    // pump into relief, ηv 100 % (no temperature dependence of the flows): the pressure at 10 s and at 600 s agree
    let js = circuit(
        &["hydraulic", "hydraulic"],
        &[0.0, 1e-3],
        vec![
            part("tank", "h_tank", "T1", &[("T", 0)], json!({})),
            part("pump", "h_pump_fixed", "P1", &[("P", 1), ("S", 0)], json!({"vg": 16e-6, "n": 1450, "ev": 100})),
            part("pressure", "h_relief", "R1", &[("P", 1), ("T", 0)], json!({"set": 100.0 * BAR})),
            part("accumulator", "h_accu", "AC", &[("P", 1)], json!({"vol": 0.004, "pre": 50.0 * BAR})),
        ],
        settings(),
    );
    let mut e = Engine::from_json(&js).unwrap();
    e.run(10.0).unwrap();
    let p10 = e.y[1];
    let mut hi = p10;
    let mut lo = p10;
    for _ in 0..59 {
        e.run(10.0).unwrap();
        hi = hi.max(e.y[1]);
        lo = lo.min(e.y[1]);
    }
    assert!((hi - lo) < 1e-6 * p10 + 10.0, "pressure drifts between {} and {} bar over 600 s", lo / BAR, hi / BAR);
    let want = 100.0 * BAR + 16e-6 * 1450.0 / 60.0 / (120.0 / 60000.0 / (5.0 * BAR));
    assert!((p10 - want).abs() < 0.01 * BAR, "steady pressure {} bar, relief law {} bar", p10 / BAR, want / BAR);
    assert!(e.error.is_none() && !e.chatter);
}
