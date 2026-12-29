// flows <cases.json> <case> <phase> <t>
use hydra_sim::Engine;
use serde_json::Value;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let c = d["cases"].as_array().unwrap().iter().find(|c| format!("{}/{}", c["sample"].as_str().unwrap(), c["sheet"].as_str().unwrap()).contains(a[2].as_str())).unwrap();
    let ph: usize = a[3].parse().unwrap(); let t0: f64 = a[4].parse().unwrap();
    let mut eng = Engine::from_json(&c["circuit"].to_string()).unwrap();
    let keys: Vec<(String, i64)> = eng.m.els.iter().filter_map(|e| e.dcv.as_ref().map(|d| (e.key.clone(), d.n as i64))).collect();
    for k in 0..=ph { if k == 1 { for (key, _) in &keys { eng.command(key, 0); } } if k == 2 { for (key, n) in &keys { eng.command(key, n - 1); } }
        let end = if k == ph { (k as f64) + t0 } else { (k + 1) as f64 }; let r = end - eng.t; if r > 0.0 { eng.run(r).unwrap(); } }
    let (fl, c) = eng.debug_flows();
    println!("t={} p(bar)={:?}", eng.t, eng.y[..eng.m.n].iter().map(|x| (x / 1e3).round() / 100.0).collect::<Vec<_>>());
    println!("C={:?}", c);
    for (t, n, q) in fl { println!("{:24} nodes {:?} q(L/min) {:?}", t, n, q.iter().map(|x| (x * 60000.0 * 100.0).round() / 100.0).collect::<Vec<_>>()); }
    println!("{}", serde_json::to_string(&eng.state()["els"]).unwrap());
}
