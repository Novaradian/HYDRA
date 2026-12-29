// Conservation backtest over the whole corpus (golden circuits, sample sheets, every library part on its rig), at every
// sampled time of every run:
//  1. node balance: the flows the parts report into a node (flows().q, the numbers the app draws as flow arrows) sum to
//     the node's storage rate flows().sto,
//  2. storage = capacity × pressure rate: flows().C[i] × (dp/dt from the solver's own right-hand side) = sto[i] (oil
//     nodes above the vapour limit, where the cavitation pull-back term is zero),
//  3. mass conservation per part: every part that has no chamber of its own and no opening to the atmosphere or to
//     an implicit tank sends out exactly what it takes in (Σ of its port flows = 0),
//  4. layout(): one node list per part, one flow per node, same order as flows().
mod common;
use common::*;
use hydra_sim::Engine;

/// part kinds whose port flows must sum to zero (no storage, no exhaust to the atmosphere, no implicit tank)
fn conserving(kind: &str, nodes: &[i32]) -> bool {
    let all_connected = nodes.iter().all(|&n| n >= 0);
    match kind {
        "pass" | "blocked" | "check" | "flow" | "shutoff" | "valve" | "cartridge" | "charging" | "compensator" | "thermal" => true,
        // hydraulic pumps and motors move oil port to port (the shaft does the work); pressure valves with ≥ 2 ports;
        // the regulator relieves to its port 3 when it has one; pneumatic logic except the timer (vents its output)
        "pump" | "motor" => all_connected,
        "pressure" | "regulator" => nodes.len() >= 2 && all_connected,
        "logic" => all_connected && nodes.len() == 3,
        _ => false,
    }
}

#[derive(Default)]
struct Tally {
    samples: u64,
    node_checks: u64,
    part_checks: u64,
    bad: Vec<String>,
}

fn check_engine(name: &str, e: &Engine, skip_kinds: &[&str], t: &mut Tally) {
    let m = &e.m;
    let f = e.flows();
    let lay = e.layout();
    let n = m.n;
    t.samples += 1;
    let q = f["q"].as_array().unwrap();
    let lels = lay["els"].as_array().unwrap();
    if q.len() != m.els.len() || lels.len() != m.els.len() {
        t.bad.push(format!("{name}: {} flow lists, {} layout entries, {} parts", q.len(), lels.len(), m.els.len()));
        return;
    }
    let mut net = vec![0.0; n];
    let mut scale = vec![0.0f64; n];
    for (k, el) in m.els.iter().enumerate() {
        let qk: Vec<f64> = q[k].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
        let ln: Vec<i64> = lels[k]["nodes"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect();
        if qk.len() != el.nodes.len() || ln.len() != el.nodes.len() || ln.iter().zip(&el.nodes).any(|(a, b)| *a != *b as i64) {
            t.bad.push(format!("{name} t={}: part {} layout / flows do not match its nodes", e.t, el.key));
            continue;
        }
        for (a, &nn) in el.nodes.iter().enumerate() {
            if nn >= 0 {
                net[nn as usize] += qk[a];
                scale[nn as usize] = scale[nn as usize].max(qk[a].abs());
            }
        }
        if conserving(el.kind, &el.nodes) && !skip_kinds.contains(&el.kind) {
            t.part_checks += 1;
            let s: f64 = qk.iter().sum();
            let mx = qk.iter().fold(0.0f64, |a, b| a.max(b.abs()));
            if s.abs() > 1e-12 + 1e-9 * mx {
                t.bad.push(format!("{name} t={:.4}: part {} ({}) creates {:.3e} (largest port flow {:.3e})", e.t, el.tag, el.kind, s, mx));
            }
        }
    }
    let sto: Vec<f64> = f["sto"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let cap: Vec<f64> = f["C"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let mut dy = vec![0.0; m.nv];
    m.rhs(&e.y, e.t, &mut dy);
    for i in 0..n {
        t.node_checks += 1;
        let gated = m.hyd[i] && net[i] < 0.0;
        let want = if gated { net[i] * hydra_sim::cav(e.y[i]).0 } else { net[i] };
        if (sto[i] - want).abs() > 1e-14 + 1e-9 * scale[i] {
            t.bad.push(format!("{name} t={:.4}: node {i}: storage rate {:.6e} vs net flow {:.6e}", e.t, sto[i], want));
        }
        if !(cap[i] > 0.0) {
            t.bad.push(format!("{name}: node {i} has no capacity"));
        }
        if !m.hyd[i] || e.y[i] >= hydra_sim::CAV_P {
            let st = cap[i] * dy[i];
            if (st - sto[i]).abs() > 1e-14 + 1e-9 * scale[i].max(sto[i].abs()) {
                t.bad.push(format!("{name} t={:.4}: node {i}: C·dp/dt {:.6e} vs storage rate {:.6e}", e.t, st, sto[i]));
            }
        }
    }
}

fn suite(name: &str, skip_kinds: &[&str]) -> Tally {
    let mut t = Tally::default();
    for c in corpus(name) {
        let cn = c["name"].as_str().unwrap().to_string();
        let r = replay(&c, |e| check_engine(&cn, e, skip_kinds, &mut t));
        if let Err(err) = r {
            t.bad.push(format!("{cn}: engine error {err}"));
        }
    }
    eprintln!("{name}: {} samples, {} node checks, {} part checks, {} failures", t.samples, t.node_checks, t.part_checks, t.bad.len());
    t
}

fn assert_ok(name: &str, t: Tally) {
    let n = t.bad.len();
    let mut b = t.bad;
    b.truncate(40);
    assert!(n == 0, "{name}: {n} conservation failures, first ones:\n{}", b.join("\n"));
}

// The intensifier is checked on its own (intensifier_conserves_oil), see there.
const KNOWN: &[&str] = &["intensifier"];

#[test]
fn golden_circuits_conserve() {
    assert_ok("golden", suite("golden", KNOWN));
}
#[test]
fn sample_sheets_conserve() {
    assert_ok("samples", suite("samples", KNOWN));
}
#[test]
fn library_rigs_conserve() {
    assert_ok("library", suite("library", KNOWN));
}

/// Engine bug found by this backtest (not fixed here: engine src is being edited elsewhere). The intensifier
/// (hydra-physics parts/mod.rs, "intensifier") takes ratio × q at IN but sends q to OUT *and* ratio × q to R, so it
/// creates q of oil out of nothing whenever it delivers. A real intensifier delivers q at OUT from ratio × q at IN and
/// returns (ratio − 1) × q from its middle chamber at R, so in − out = 0.
#[test]
fn intensifier_conserves_oil() {
    let c = corpus("golden").into_iter().find(|c| c["name"].as_str().unwrap().starts_with("golden 14 ")).unwrap();
    let mut worst = (0.0f64, 0.0f64);
    replay(&c, |e| {
        let f = e.flows();
        for (k, el) in e.m.els.iter().enumerate() {
            if el.kind == "intensifier" {
                let s: f64 = f["q"][k].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).sum();
                if s.abs() > worst.0.abs() {
                    worst = (s, e.t);
                }
            }
        }
    })
    .unwrap();
    assert!(worst.0.abs() < 1e-12, "intensifier creates {:.4} L/min of oil at t = {:.2} s", worst.0 * 60000.0, worst.1);
}
