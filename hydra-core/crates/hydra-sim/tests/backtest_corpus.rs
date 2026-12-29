// Regression lock: every case of the backtest corpus (27 golden circuits, the 6 fluid sample sheets, every fluid library
// part on its test rig) is replayed on the native engine and its whole state vector (node pressures and part states:
// cylinder x, v; motor ω, angle) at every sample is compared with the recording in golden/backtest/expected_*.json.
//
// Tolerance per variable: the solver's own absolute tolerance of that variable (0.01 bar oil, 0.001 bar air, 1e-5 m …)
// or 1e-4 of the variable's range over the run, whichever is larger. Samples must fall at the same times, the run must
// end the same way (error text), and the number of switching events must match.
// One exception, on Windows only: see `pressure_atol`.
// Re-record (after a deliberate change of the physics, never to make a failure go away): RECORD=1 cargo test --release
// -p hydra-sim --test backtest_corpus
mod common;
use common::*;
use serde_json::{json, Value};

/// 7 significant digits (the recorded data is kept compact; the tolerance is far above this rounding)
fn r7(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return if x.is_finite() { 0.0 } else { f64::NAN };
    }
    format!("{:.6e}", x).parse().unwrap()
}

struct Run {
    t: Vec<f64>,
    y: Vec<Vec<f64>>,
    atol: Vec<f64>,
    events: u64,
    error: Option<String>,
}

fn run_case(case: &Value) -> Run {
    let mut t = vec![];
    let mut y = vec![];
    let mut atol = vec![];
    let mut events = 0;
    let res = replay(case, |e| {
        if atol.is_empty() {
            let m = &e.m;
            atol = (0..m.n).map(|i| if m.hyd[i] { 1000.0 } else { 100.0 }).collect();
            for el in &m.els {
                for r in 0..el.ns {
                    atol.push(el.atol.get(r).copied().unwrap_or(1e-5));
                }
            }
        }
        t.push(r7(e.t));
        y.push(e.y.iter().map(|v| r7(*v)).collect());
        events = e.events;
    });
    Run { t, y, atol, events, error: res.err() }
}

/// The recordings were made on Linux. In the press sample the relief valve holds the pump at 80 bar and the pressure
/// jitters around that by about 0.01 bar from step to step; most likely powf / exp round differently in the Windows
/// maths library, so the jitter falls differently there (0.02 bar on Windows; the WebAssembly engine shows up to 0.11 bar).
/// Its oil pressures get 0.1 bar on Windows. Every other case, and every case on Linux, keeps the solver's tolerance.
fn pressure_atol(case: &str, atol: f64) -> f64 {
    if cfg!(windows) && case.starts_with("sample s_press/") && atol == 1000.0 {
        1e4
    } else {
        atol
    }
}

/// Recordings are kept once each: many library parts share a model and give the same run, so the file holds the
/// distinct runs and, per case, the index of its run.
fn load(file: &std::path::Path) -> Option<serde_json::Map<String, Value>> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
    let runs = v["runs"].as_array()?;
    Some(v["cases"].as_object()?.iter().map(|(k, i)| (k.clone(), runs[i.as_u64().unwrap() as usize].clone())).collect())
}
fn store(file: &std::path::Path, about: &str, cases: Vec<(String, Value)>) {
    let mut runs: Vec<Value> = vec![];
    let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut idx = serde_json::Map::new();
    for (k, v) in cases {
        let s = v.to_string();
        let i = *seen.entry(s).or_insert_with(|| {
            runs.push(v);
            runs.len() - 1
        });
        idx.insert(k, json!(i));
    }
    std::fs::write(file, serde_json::to_string(&json!({"about": about, "runs": runs, "cases": idx})).unwrap()).unwrap();
}

fn check_suite(name: &str, chunk: Option<(usize, usize)>) {
    let cases = corpus(name);
    let file = backtest_dir().join(format!("expected_{name}.json"));
    let (lo, hi) = chunk.map(|(i, k)| (cases.len() * i / k, cases.len() * (i + 1) / k)).unwrap_or((0, cases.len()));
    let runs: Vec<(String, Run)> = cases[lo..hi].iter().map(|c| (c["name"].as_str().unwrap().to_string(), run_case(c))).collect();
    if recording() {
        // chunks of one suite record into the same file: read what other chunks wrote, replace this chunk's cases
        let lock = backtest_dir().join(format!(".expected_{name}.lock"));
        while std::fs::OpenOptions::new().write(true).create_new(true).open(&lock).is_err() {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let mut all = load(&file).unwrap_or_default();
        all.retain(|k, _| cases.iter().any(|c| c["name"] == k.as_str()));
        for (n, r) in &runs {
            all.insert(n.clone(), json!({"t": r.t, "y": r.y, "events": r.events, "error": r.error}));
        }
        let mut sorted: Vec<(String, Value)> = all.into_iter().collect();
        sorted.sort_by_key(|(k, _)| cases.iter().position(|c| c["name"] == k.as_str()).unwrap_or(usize::MAX));
        store(&file, &format!("recorded hydra-core runs of corpus_{name}.json (hydra-sim tests/backtest_corpus.rs)"), sorted);
        let _ = std::fs::remove_file(&lock);
        return;
    }
    let exp = load(&file).unwrap_or_else(|| panic!("{}: missing or unreadable (record with RECORD=1)", file.display()));
    let mut bad: Vec<String> = vec![];
    for (n, r) in &runs {
        let Some(x) = exp.get(n) else {
            bad.push(format!("{n}: not recorded"));
            continue;
        };
        let et: Vec<f64> = x["t"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
        if x["error"].as_str() != r.error.as_deref() {
            bad.push(format!("{n}: error {:?}, recorded {:?}", r.error, x["error"]));
            continue;
        }
        if et.len() != r.t.len() || et.iter().zip(&r.t).any(|(a, b)| (a - b).abs() > 1e-9) {
            bad.push(format!("{n}: {} samples, recorded {}", r.t.len(), et.len()));
            continue;
        }
        if x["events"].as_u64() != Some(r.events) {
            bad.push(format!("{n}: {} events, recorded {}", r.events, x["events"]));
        }
        let ey: Vec<Vec<f64>> = x["y"].as_array().unwrap().iter().map(|row| row.as_array().unwrap().iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect()).collect();
        let nv = r.atol.len();
        for j in 0..nv {
            let (mut mn, mut mx) = (f64::INFINITY, f64::NEG_INFINITY);
            for row in &ey {
                mn = mn.min(row[j]);
                mx = mx.max(row[j]);
            }
            let tol = pressure_atol(n, r.atol[j]).max(1e-4 * (mx - mn));
            let worst = (0..et.len()).map(|i| ((r.y[i][j] - ey[i][j]).abs(), i)).fold((0.0, 0), |a, b| if b.0 > a.0 || b.0.is_nan() { b } else { a });
            if !(worst.0 <= tol) {
                bad.push(format!("{n}: y[{j}] differs by {:.4e} at t = {} (got {}, recorded {}, tolerance {:.3e})", worst.0, et[worst.1], r.y[worst.1][j], ey[worst.1][j], tol));
            }
        }
    }
    eprintln!("{name}{}: {} cases, {} differ", chunk.map(|(i, k)| format!(" {}/{}", i + 1, k)).unwrap_or_default(), runs.len(), bad.len());
    assert!(bad.is_empty(), "{} of {} {name} cases differ from the recording:\n{}", bad.len(), runs.len(), bad.join("\n"));
}

#[test]
fn golden_circuits_match_recording() {
    check_suite("golden", None);
}

#[test]
fn sample_sheets_match_recording() {
    check_suite("samples", None);
}

// the library corpus in four parts so they run in parallel
#[test]
fn library_rigs_match_recording_1() {
    check_suite("library", Some((0, 4)));
}
#[test]
fn library_rigs_match_recording_2() {
    check_suite("library", Some((1, 4)));
}
#[test]
fn library_rigs_match_recording_3() {
    check_suite("library", Some((2, 4)));
}
#[test]
fn library_rigs_match_recording_4() {
    check_suite("library", Some((3, 4)));
}
