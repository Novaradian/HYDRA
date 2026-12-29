// Replays a logged call sequence from the app (create, run, command, setLive, setSol, toggle) on the native engine.
// usage: replay <log.json>   (the log is [["create", circuit], ["run", dt], ["setLive", key, name, v], …])
use hydra_sim::Engine;
use serde_json::Value;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let log: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let mut e: Option<Engine> = None;
    for (i, c) in log.iter().enumerate() {
        let op = c[0].as_str().unwrap();
        match op {
            "create" => { e = Some(Engine::from_json(&c[1].to_string()).unwrap()); }
            "run" => { let en = e.as_mut().unwrap(); if let Err(m) = en.run(c[1].as_f64().unwrap()) { println!("call {i}: run({}) at t={:.9}: {m}", c[1], en.t); return; } }
            "setLive" => { e.as_mut().unwrap().set_live(c[1].as_str().unwrap(), c[2].as_str().unwrap(), c[3].as_f64().unwrap()); }
            "setSol" => { e.as_mut().unwrap().set_sol(c[1].as_str().unwrap(), c[2].as_bool().unwrap(), c[3].as_bool().unwrap(), c[4].as_bool().unwrap()); }
            "command" => { e.as_mut().unwrap().command(c[1].as_str().unwrap(), c[2].as_i64().unwrap()); }
            "toggle" => { e.as_mut().unwrap().toggle(c[1].as_str().unwrap()); }
            _ => {}
        }
    }
    println!("replayed {} calls, t = {:.9}", log.len(), e.map(|x| x.t).unwrap_or(0.0));
}
