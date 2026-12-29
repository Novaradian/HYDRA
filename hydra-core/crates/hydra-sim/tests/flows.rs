// flows() / layout(): what the app draws from hydra-core (line flows, flow arrows, chamber volumes, heat) must be the
// engine's own numbers: one port flow per part node, net flow into each node = its storage rate (no cavitation here),
// node capacity = base volume + the parts' chambers. Circuit: golden #2 (pump, 4/3 valve, cylinder: extend).
use hydra_sim::Engine;

#[test]
fn flows_match_the_engine() {
    let js = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/data/golden2_extend.json")).unwrap();
    let mut e = Engine::from_json(&js).expect("circuit loads");
    let lay = e.layout();
    let key = |i: usize| lay["els"][i]["key"].as_str().unwrap().to_string();
    let valve = (0..lay["els"].as_array().unwrap().len()).find(|&i| lay["els"][i]["kind"] == "valve").map(key).expect("a valve");
    e.run(0.2).unwrap();
    e.command(&valve, 0);
    e.run(0.3).unwrap();
    let f = e.flows();
    let n = lay["n"].as_u64().unwrap() as usize;
    let els = lay["els"].as_array().unwrap();
    assert_eq!(f["q"].as_array().unwrap().len(), els.len(), "one flow list per part");
    let mut net = vec![0.0; n];
    for (i, el) in els.iter().enumerate() {
        let nodes = el["nodes"].as_array().unwrap();
        let q = f["q"][i].as_array().unwrap();
        assert_eq!(q.len(), nodes.len(), "one flow per node of {}", el["key"]);
        for (a, nn) in nodes.iter().enumerate() {
            let nn = nn.as_i64().unwrap();
            if nn >= 0 { net[nn as usize] += q[a].as_f64().unwrap(); }
        }
    }
    let st = e.state();
    for i in 0..n {
        let sto = f["sto"][i].as_f64().unwrap();
        let p = st["p"][i].as_f64().unwrap();
        if p > -0.9e5 { assert!((sto - net[i]).abs() <= 1e-12 + 1e-9 * net[i].abs(), "node {i}: storage rate {sto} vs net flow {}", net[i]); }
        assert!(f["C"][i].as_f64().unwrap() > 0.0, "node {i} has a capacity");
    }
    // the cylinder's chambers add capacity at its nodes
    let cyl = els.iter().position(|x| x["kind"] == "actuator").expect("a cylinder");
    assert!(!f["c"][cyl].as_array().unwrap().is_empty(), "cylinder chambers reported");
    // the pump moves oil: its outlet flow is positive while the cylinder extends
    let pump = els.iter().position(|x| x["kind"] == "pump").expect("a pump");
    assert!(f["q"][pump][1].as_f64().unwrap() > 1e-5, "pump delivers");
    assert!(f["heat"].as_f64().unwrap() >= 0.0);
}
