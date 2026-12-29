// Runs every exported sample through hydra-core with the same 3 phases as the v0.8.0 snapshot test.
// usage: run_cases <cases.json> <out.json>
use hydra_sim::Engine;
use serde_json::{json, Value};
use std::time::Instant;

fn phase(e: &Engine, ms: f64) -> Value {
    let s = e.state();
    json!({"t": s["t"], "p": s["p"], "els": s["els"], "warns": s["warns"], "T": s["T"], "ms": ms, "stats": s["stats"]})
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let only = a.get(3).cloned();
    let mut out = vec![];
    for c in d["cases"].as_array().unwrap() {
        let name = format!("{}/{}", c["sample"].as_str().unwrap(), c["sheet"].as_str().unwrap());
        if let Some(o) = &only { if !name.contains(o.as_str()) { continue; } }
        let js = c["circuit"].to_string();
        let t0 = Instant::now();
        let mut r = json!({"case": name, "phases": []});
        match Engine::from_json(&js) {
            Err(e) => { r["error"] = json!(e); }
            Ok(mut eng) => {
                let keys: Vec<(String, i64)> = eng.m.els.iter().filter_map(|e| e.dcv.as_ref().map(|d| (e.key.clone(), d.n as i64))).collect();
                let mut ph = vec![];
                for k in 0..3 {
                    if k == 1 { for (key, _) in &keys { eng.command(key, 0); } }
                    if k == 2 { for (key, n) in &keys { eng.command(key, n - 1); } }
                    let t1 = Instant::now();
                    if let Err(e) = eng.run(1.0) { r["error"] = json!(e); ph.push(phase(&eng, t1.elapsed().as_secs_f64() * 1e3)); break; }
                    ph.push(phase(&eng, t1.elapsed().as_secs_f64() * 1e3));
                }
                r["phases"] = json!(ph);
                r["issues"] = eng.state()["issues"].clone();
            }
        }
        r["ms"] = json!(t0.elapsed().as_secs_f64() * 1e3);
        eprintln!("{} {:.1} ms {}", name, r["ms"].as_f64().unwrap(), r.get("error").map(|e| e.to_string()).unwrap_or_default());
        out.push(r);
    }
    std::fs::write(&a[2], serde_json::to_string_pretty(&json!({"runs": out})).unwrap()).unwrap();
}
