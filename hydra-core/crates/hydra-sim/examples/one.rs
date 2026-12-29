// run one exported circuit json: one <circuit.json> <t_end> <dt>
use hydra_sim::Engine;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let mut eng = Engine::from_json(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let (t1, dt): (f64, f64) = (a[2].parse().unwrap(), a[3].parse().unwrap());
    while eng.t < t1 - 1e-12 {
        if let Err(e) = eng.run(dt) { println!("ERR {e}"); break; }
        let s = eng.state();
        println!("{:.4} T={} p=[{}] warns={}", eng.t, s["T"], s["p"].as_array().unwrap().iter().map(|x| format!("{:.3}", x.as_f64().unwrap() / 1e5)).collect::<Vec<_>>().join(" "), s["warns"]);
    }
    println!("{}", eng.state()["stats"]);
}
