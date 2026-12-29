// trace one case: trace <cases.json> <case substring> <phase> <t_from> <t_to> <dt>
use hydra_sim::Engine;
use serde_json::Value;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let c = d["cases"].as_array().unwrap().iter().find(|c| format!("{}/{}", c["sample"].as_str().unwrap(), c["sheet"].as_str().unwrap()).contains(a[2].as_str())).unwrap();
    let ph: usize = a[3].parse().unwrap(); let (t0, t1, dt): (f64, f64, f64) = (a[4].parse().unwrap(), a[5].parse().unwrap(), a[6].parse().unwrap());
    let mut eng = Engine::from_json(&c["circuit"].to_string()).unwrap();
    let keys: Vec<(String, i64)> = eng.m.els.iter().filter_map(|e| e.dcv.as_ref().map(|d| (e.key.clone(), d.n as i64))).collect();
    for k in 0..=ph { if k == 1 { for (key, _) in &keys { eng.command(key, 0); } } if k == 2 { for (key, n) in &keys { eng.command(key, n - 1); } }
        let end = if k == ph { (k as f64) + t0 } else { (k + 1) as f64 }; let r = end - eng.t; if r > 0.0 { eng.run(r).unwrap(); } }
    let mut t = t0;
    while t < t1 - 1e-12 {
        let s = eng.state();
        let mut line = format!("{:.4} p=[{}]", eng.t, s["p"].as_array().unwrap().iter().map(|x| format!("{:.2}", x.as_f64().unwrap() / 1e5)).collect::<Vec<_>>().join(" "));
        for e in s["els"].as_array().unwrap() { let st = &e["state"]; if e["kind"] == "actuator" { line += &format!(" {} x={:.3}mm v={:.4} mode={}", e["tag"].as_str().unwrap(), st["x"].as_f64().unwrap() * 1e3, st["v"].as_f64().unwrap(), st["mode"]); } if e["kind"] == "valve" && st.get("pos").is_some() { line += &format!(" {}={}", e["tag"].as_str().unwrap(), st["pos"]); } }
        println!("{}", line);
        eng.run(dt).unwrap(); t += dt;
    }
    println!("{}", eng.state()["stats"]);
}
