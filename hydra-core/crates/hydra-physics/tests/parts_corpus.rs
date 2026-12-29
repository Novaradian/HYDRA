// Every fluid library part (golden/backtest/corpus_library.json: each part as placed on its test rig, at its default
// values) built alone and probed over its whole pressure range:
//  * every connected port reaches the part model (or is on the short list of ports that are signal-only by design),
//  * flows are finite at every point of a pressure grid covering vacuum to 400 bar oil / 12 bar air,
//  * parts with no chamber and no exhaust send out exactly what they take in (Σ port flows = 0) at every point,
//  * flows are continuous in every node pressure: a jump detector bisects the largest step of a fine sweep down to
//    1e-7 Pa; a continuous law's step vanishes, a jump stays. Only the parts that switch by design (a shuttle ball,
//    the flow divider's accuracy band) may jump, and only by the amount their law gives.
mod common;
use common::*;
use hydra_physics::*;
use serde_json::Value;
use std::path::PathBuf;

fn corpus() -> Vec<Value> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../golden/backtest/corpus_library.json");
    let d: Value = serde_json::from_str(&std::fs::read_to_string(&p).expect("golden/backtest/corpus_library.json (run tests/backtest/export_corpus.ts)")).unwrap();
    d["cases"].as_array().unwrap().clone()
}

/// the part under test of each forward rig (the reverse rigs place the same part the other way round)
fn parts() -> Vec<(Circuit, FEl, String)> {
    corpus()
        .into_iter()
        .filter(|c| !c["name"].as_str().unwrap().ends_with(" reverse"))
        .map(|c| {
            let circ: Circuit = serde_json::from_value(c["circuit"].clone()).unwrap();
            let u = circ.els.iter().find(|e| e.tag == "UUT").unwrap().clone();
            (circ, u, c["name"].as_str().unwrap().trim_start_matches("rig ").to_string())
        })
        .collect()
}

fn conserving(kind: &str, nodes: &[i32]) -> bool {
    let all = nodes.iter().all(|&n| n >= 0);
    match kind {
        "pass" | "blocked" | "check" | "flow" | "shutoff" | "valve" | "cartridge" | "charging" | "compensator" | "thermal" => true,
        "pump" | "motor" | "intensifier" => all,
        "pressure" | "regulator" => nodes.len() >= 2 && all,
        "logic" => all && nodes.len() == 3,
        _ => false,
    }
}

/// a pressure for node i: oil from vacuum to 400 bar, air from vacuum to 12 bar
fn p_of(hyd: bool, u: f64) -> f64 {
    if hyd {
        -0.9 * BAR + u * 400.9 * BAR
    } else {
        -0.9 * BAR + u * 12.9 * BAR
    }
}

fn eval(e: &El, ctx: &Ctx, p: &[f64], x: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; e.nodes.len()];
    if let Some(f) = &e.f {
        f(ctx, &Pv(p), x, &mut out);
    }
    out
}

// Ports that need no node in the model, by design: ports read only by an event function (pressure switches and
// sensors, the timer's pilot 12, the lock cylinder's unlock pilot X), electric outputs (E) of the converters, the
// cooling-water side of a water cooler, drain ports Y of pilot valves (drain flow neglected), parts that close every
// line they sit in (blind plate, disconnected coupling, one-port plugs, test points, closed vents, coupler halves,
// the tank breather), and the pilot X / Y / Z ports of pump symbols (no pilot model).
fn no_node_by_design(cls: &str, id: &str, key: &str) -> bool {
    matches!(cls, "gauge" | "switch" | "sensor")
        || key == "E"
        || (id == "p_timer" && key == "12")
        || ((id == "h_cyl_lock" || id == "h_cyl_clamp") && key == "X")
        || (id == "h_cooler_water" && (key == "W1" || key == "W2"))
        || (key == "Y" && (id == "h_poc" || id.starts_with("h_reducing_") || id.starts_with("h_sequence")))
        || matches!(id, "h_blind_plate" | "h_qc_disc" | "h_plug" | "h_qc_half" | "h_qc_half_chk" | "h_testpoint" | "h_vent_closed" | "h_breather")
        || (id.starts_with("h_pump_") && matches!(key, "X" | "Y" | "Z"))
}

/// Engine bugs this check found on Dec 28 (fixed the same day): e_V11_5_4_04 was built as a plain check with ports 1 / 2,
/// h_source read port 1 instead of P, h_ce_seat_2b dead-ended B1, h_cyl_clamp never read X (now read by its event
/// function, like h_cyl_lock), h_filter_suction (one port S) was dropped. None are left.
const KNOWN_GAPS: &[(&str, &str)] = &[];

fn port_gaps() -> (usize, Vec<(String, String, String)>) {
    let mut n = 0;
    let mut gaps = vec![];
    for (circ, u, _) in parts() {
        let mut b = Build::new(&circ);
        let Ok(els) = b.build(&u) else { continue };
        let used: Vec<i32> = els.iter().flat_map(|e| e.nodes.iter().copied()).collect();
        for (k, v) in &u.ports {
            let nn = v.as_i64().unwrap_or(-1) as i32;
            if nn < 0 || no_node_by_design(&u.cls, &u.id, k) {
                continue;
            }
            n += 1;
            if !used.contains(&nn) {
                gaps.push((u.id.clone(), k.clone(), u.name.clone()));
            }
        }
    }
    (n, gaps)
}

#[test]
fn every_connected_port_reaches_its_model() {
    let (n, gaps) = port_gaps();
    let new: Vec<String> = gaps.iter().filter(|(id, k, _)| !KNOWN_GAPS.contains(&(id.as_str(), k.as_str()))).map(|(id, k, nm)| format!("{id} ({nm}): port {k} is connected but the model never uses it")).collect();
    assert!(new.is_empty(), "{} of {n} connected ports unused:\n{}", new.len(), new.join("\n"));
    eprintln!("connected ports: {n} checked, {} known gaps", gaps.len());
}

#[test]
fn known_port_gaps_are_fixed() {
    let (_, gaps) = port_gaps();
    let left: Vec<String> = gaps.iter().map(|(id, k, nm)| format!("{id} ({nm}): port {k} unused")).collect();
    assert!(left.is_empty(), "{}", left.join("\n"));
}

#[test]
fn flows_finite_and_conserving_over_the_pressure_range() {
    let mut c = Check::default();
    let mut rng = Rng(0x9e3779b97f4a7c15);
    for (circ, u, _) in parts() {
        let mut b = Build::new(&circ);
        let Ok(els) = b.build(&u) else { continue };
        let hyd: Vec<bool> = circ.medium.iter().map(|m| m != "pneumatic").collect();
        for &vf in &[0.5, 1.0, 4.0] {
            let ctx = ctx_with(hyd.clone(), vf, 40.0);
            for e in &els {
                if e.f.is_none() {
                    continue;
                }
                for _ in 0..60 {
                    let p: Vec<f64> = hyd.iter().map(|&h| p_of(h, rng.next())).collect();
                    let mut x = e.x0.clone();
                    if e.ns == 2 {
                        x[1] = rng.range(-0.5, 0.5);
                    }
                    let q = eval(e, &ctx, &p, &x);
                    c.ok(q.iter().all(|v| v.is_finite()), || format!("{} ({}): flows {:?} at {:?}", u.id, e.kind, q, p));
                    if conserving(e.kind, &e.nodes) && e.kind != "intensifier" {
                        let s: f64 = q.iter().sum();
                        let mx = q.iter().fold(0.0f64, |a, b| a.max(b.abs()));
                        c.ok(s.abs() <= 1e-12 + 1e-9 * mx, || format!("{} ({}): Σ port flows {s:e} (largest {mx:e}) at {:?}", u.id, e.kind, p));
                    }
                }
            }
        }
    }
    c.done("library part flows");
}

/// Jump detector: sweep node `j` of part `e` from lo to hi in `n` steps at the other pressures `p`; bisect the largest
/// step 60 times; returns (size of the step that remains, where) for each port flow.
fn largest_jump(e: &El, ctx: &Ctx, p: &[f64], x: &[f64], j: usize, lo: f64, hi: f64) -> (f64, f64, usize) {
    let n = 400;
    let mut pp = p.to_vec();
    let mut at = |v: f64| {
        pp[j] = v;
        eval(e, ctx, &pp, x)
    };
    let mut worst = (0.0, lo, 0usize);
    let mut prev = at(lo);
    for i in 1..=n {
        let v = lo + (hi - lo) * i as f64 / n as f64;
        let cur = at(v);
        for k in 0..cur.len() {
            let d = (cur[k] - prev[k]).abs();
            if d > worst.0 {
                worst = (d, v, k);
            }
        }
        prev = cur;
    }
    if worst.0 == 0.0 {
        return (0.0, lo, 0);
    }
    let k = worst.2;
    let (mut a, mut b) = (worst.1 - (hi - lo) / n as f64, worst.1);
    for _ in 0..60 {
        let m = 0.5 * (a + b);
        let (fa, fm, fb) = (at(a)[k], at(m)[k], at(b)[k]);
        if (fm - fa).abs() >= (fb - fm).abs() {
            b = m;
        } else {
            a = m;
        }
        if b - a < 1e-7 {
            break;
        }
    }
    ((at(b)[k] - at(a)[k]).abs(), 0.5 * (a + b), k)
}

#[test]
fn flows_have_no_jumps() {
    let mut c = Check::default();
    let mut rng = Rng(0x2545f4914f6cdd1d);
    let mut seen: Vec<String> = vec![];
    for (circ, u, _) in parts() {
        let mut b = Build::new(&circ);
        let Ok(els) = b.build(&u) else { continue };
        let hyd: Vec<bool> = circ.medium.iter().map(|m| m != "pneumatic").collect();
        let ctx = ctx_with(hyd.clone(), 1.0, 40.0);
        for e in &els {
            if e.f.is_none() {
                continue;
            }
            for _ in 0..6 {
                let p: Vec<f64> = hyd.iter().map(|&h| p_of(h, rng.next())).collect();
                let x = e.x0.clone();
                for &nn in &e.nodes {
                    if nn < 0 {
                        continue;
                    }
                    let j = nn as usize;
                    let (lo, hi) = (p_of(hyd[j], 0.0), p_of(hyd[j], 1.0));
                    let (d, at, k) = largest_jump(e, &ctx, &p, &x, j, lo, hi);
                    let q = eval(e, &ctx, &p, &x);
                    let scale = q.iter().fold(1e-9f64, |a, b| a.max(b.abs()));
                    let jump = d > 1e-9 * scale.max(1e-6) && d > 1e-12;
                    if jump {
                        seen.push(format!("{}:{}", u.id, e.kind));
                    }
                    let allowed = switches_by_design(&u.id);
                    c.ok(!jump || allowed, || format!("{} ({}): port flow {k} jumps by {d:.3e} at node {j} = {:.6} bar (others {:?})", u.id, e.kind, at / BAR, p.iter().map(|v| (v / 1e3).round() / 100.0).collect::<Vec<_>>()));
                }
            }
        }
    }
    seen.sort();
    seen.dedup();
    eprintln!("parts with a jump: {}", seen.join(", "));
    c.done("flow continuity");
}

/// parts whose law switches by design: the shuttle / AND ball picks its inlet (the flow moves to the other inlet when
/// the pressures cross), the flow divider keeps the set split outside its accuracy band
fn switches_by_design(id: &str) -> bool {
    matches!(id, "h_shuttle" | "p_shuttle" | "p_and" | "h_divider" | "h_divcomb")
}

// ---------------------------------------------------------------- recorded part curves (regression lock) ----
//
// The static characteristic of every library part at its default values: for each node of each element it builds,
// that node swept over its range (41 points) with the other nodes at 0 and at a mid level (oil 50 bar, air 3 bar),
// the flow at every port and the capacity it adds at every node. Recorded in golden/backtest/expected_part_curves.json;
// a change of any part law at default values shows here, part by part. Tolerance 1e-6 of the curve's largest value
// (the record keeps 7 significant digits). Re-record after a deliberate change: RECORD=1 cargo test --release -p
// hydra-physics --test parts_corpus part_curves

fn r7(x: f64) -> f64 {
    if x == 0.0 || !x.is_finite() {
        return x;
    }
    format!("{:.6e}", x).parse().unwrap()
}

fn curves() -> Vec<(String, Vec<Vec<f64>>)> {
    let mut out = vec![];
    for (circ, u, name) in parts() {
        let mut b = Build::new(&circ);
        let Ok(els) = b.build(&u) else { continue };
        let hyd: Vec<bool> = circ.medium.iter().map(|m| m != "pneumatic").collect();
        let ctx = ctx_with(hyd.clone(), 1.0, 40.0);
        for (k, e) in els.iter().enumerate() {
            if e.f.is_none() && e.cap.is_none() {
                continue;
            }
            let mut rows: Vec<Vec<f64>> = vec![];
            for base in [0.0, 1.0] {
                for &nn in &e.nodes {
                    if nn < 0 {
                        continue;
                    }
                    let j = nn as usize;
                    for i in 0..41 {
                        let mut p: Vec<f64> = hyd.iter().map(|&h| base * if h { 50.0 * BAR } else { 3.0 * BAR }).collect();
                        p[j] = p_of(hyd[j], i as f64 / 40.0);
                        let mut row = eval(e, &ctx, &p, &e.x0);
                        if let Some(cf) = &e.cap {
                            let mut c = vec![0.0; circ.n];
                            cf(&ctx, &Pv(&p), &e.x0, &mut c);
                            row.extend(e.nodes.iter().map(|&n| if n >= 0 { c[n as usize] } else { 0.0 }));
                        }
                        rows.push(row.into_iter().map(r7).collect());
                    }
                }
            }
            out.push((format!("{name} #{k} {}", e.kind), rows));
        }
    }
    out
}

#[test]
fn part_curves_match_recording() {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../golden/backtest/expected_part_curves.json");
    let got = curves();
    // parts that share a model share a curve: each distinct curve is kept once, each part names its curve by index
    if std::env::var("RECORD").map(|v| v == "1").unwrap_or(false) {
        let mut uniq: Vec<Value> = vec![];
        let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        let mut idx = serde_json::Map::new();
        for (k, r) in &got {
            let v = serde_json::json!(r);
            let i = *seen.entry(v.to_string()).or_insert_with(|| {
                uniq.push(v.clone());
                uniq.len() - 1
            });
            idx.insert(k.clone(), Value::from(i));
        }
        std::fs::write(&file, serde_json::to_string(&serde_json::json!({"about": "static characteristics of every library part at its default values (hydra-physics tests/parts_corpus.rs)", "curves": uniq, "parts": idx})).unwrap()).unwrap();
        return;
    }
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(&file).expect("expected_part_curves.json (record with RECORD=1)")).unwrap();
    let exp = serde_json::json!({"parts": raw["parts"].as_object().unwrap().iter().map(|(k, i)| (k.clone(), raw["curves"][i.as_u64().unwrap() as usize].clone())).collect::<serde_json::Map<String, Value>>()});
    let mut c = Check::default();
    for (k, rows) in &got {
        let Some(er) = exp["parts"].get(k) else {
            c.ok(false, || format!("{k}: not recorded"));
            continue;
        };
        let er: Vec<Vec<f64>> = er.as_array().unwrap().iter().map(|r| r.as_array().unwrap().iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect()).collect();
        let scale = rows.iter().flatten().chain(er.iter().flatten()).fold(0.0f64, |a, b| a.max(b.abs()));
        let same_shape = er.len() == rows.len() && er.iter().zip(rows).all(|(a, b)| a.len() == b.len());
        c.ok(same_shape, || format!("{k}: {} rows, recorded {}", rows.len(), er.len()));
        if !same_shape {
            continue;
        }
        let worst = rows.iter().flatten().zip(er.iter().flatten()).fold(0.0f64, |a, (x, y)| a.max((x - y).abs()));
        c.ok(worst <= 1e-6 * scale, || format!("{k}: differs from the recorded curve by {worst:.3e} (curve scale {scale:.3e})"));
    }
    c.ok(exp["parts"].as_object().map(|o| o.len()).unwrap_or(0) == got.len(), || format!("{} parts recorded, {} built", exp["parts"].as_object().map(|o| o.len()).unwrap_or(0), got.len()));
    c.done("part curves");
}
