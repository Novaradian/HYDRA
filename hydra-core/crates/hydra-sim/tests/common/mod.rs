//! Shared by the hydra-sim backtests: reading the backtest corpus (golden/backtest/corpus_*.json, exported by
//! tests/backtest/export_corpus.ts), replaying a case's scenario on the native engine, and small circuit builders for
//! the analytic tests.
#![allow(dead_code)]

use hydra_sim::Engine;
use serde_json::{json, Value};
use std::path::PathBuf;

pub const BAR: f64 = 1e5;
pub const PATM: f64 = 101325.0;

pub fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}
pub fn backtest_dir() -> PathBuf {
    repo().join("golden/backtest")
}
pub fn corpus(name: &str) -> Vec<Value> {
    let p = backtest_dir().join(format!("corpus_{name}.json"));
    let d: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e} (run tests/backtest/export_corpus.ts)", p.display()))).unwrap();
    d["cases"].as_array().unwrap().clone()
}
pub fn recording() -> bool {
    std::env::var("RECORD").map(|v| v == "1").unwrap_or(false)
}

/// value for the PLC from JSON (the same conversion as hydra-wasm's hc_plc_set)
pub fn plc_value(v: &Value) -> hydra_plc::V {
    match v {
        Value::Bool(b) => hydra_plc::V::B(*b),
        Value::Number(x) if x.is_i64() => hydra_plc::V::I(x.as_i64().unwrap()),
        Value::Number(x) => hydra_plc::V::R(x.as_f64().unwrap()),
        Value::String(s) => hydra_plc::V::S(s.as_str().into()),
        _ => panic!("PLC value {v}"),
    }
}

/// index in y of the first own state (position x) of the part with this key
pub fn state_index(e: &Engine, key: &str) -> Option<usize> {
    let k = e.m.els.iter().position(|x| x.key == key && x.ns > 0)?;
    Some(e.m.n + e.m.off[k])
}

pub fn valve_keys(e: &Engine) -> Vec<(String, i64)> {
    e.m.els.iter().filter_map(|x| x.dcv.as_ref().map(|d| (x.key.clone(), d.n as i64))).collect()
}

/// Replay one corpus case: the engine is built from the case's circuit (and PLC program), sampled at t = 0 and after
/// every run piece of `dt`; `sample` sees the engine at every sample. Returns the error text if the engine stopped.
pub fn replay(case: &Value, mut sample: impl FnMut(&Engine)) -> Result<Engine, String> {
    let mut e = Engine::from_json(&case["circuit"].to_string())?;
    if let Some(p) = case.get("plc") {
        e.set_plc(&p.to_string())?;
    }
    let dt = case["dt"].as_f64().unwrap_or(0.01);
    sample(&e);
    for s in case["steps"].as_array().unwrap() {
        if let Some(d) = s.get("run").and_then(|v| v.as_f64()) {
            let end = e.t + d;
            while e.t < end - 1e-9 {
                let h = dt.min(end - e.t);
                e.run(h)?;
                sample(&e);
            }
        } else if let Some(w) = s.get("wait") {
            let ix = state_index(&e, w["key"].as_str().unwrap()).ok_or("wait: no actuator")?;
            let end = e.t + w["max"].as_f64().unwrap();
            let reached = |e: &Engine| match (w.get("ge").and_then(|v| v.as_f64()), w.get("le").and_then(|v| v.as_f64())) {
                (Some(g), _) => e.y[ix] >= g,
                (_, Some(l)) => e.y[ix] <= l,
                _ => true,
            };
            while !reached(&e) && e.t < end - 1e-9 {
                let h = dt.min(end - e.t);
                e.run(h)?;
                sample(&e);
            }
        } else if let Some(c) = s.get("cmd") {
            assert!(e.command(c[0].as_str().unwrap(), c[1].as_i64().unwrap()), "command {c}");
        } else if let Some(l) = s.get("live") {
            assert!(e.set_live(l[0].as_str().unwrap(), l[1].as_str().unwrap(), l[2].as_f64().unwrap()), "live {l}");
        } else if let Some(k) = s.get("toggle") {
            assert!(e.toggle(k.as_str().unwrap()), "toggle {k}");
        } else if let Some(p) = s.get("plc") {
            e.plc_set(p[0].as_str().unwrap(), plc_value(&p[1]))?;
        } else if let Some(w) = s.get("cmdAll") {
            for (k, n) in valve_keys(&e) {
                e.command(&k, if w == "a" { 0 } else { n - 1 });
            }
        } else {
            panic!("unknown step {s}");
        }
    }
    Ok(e)
}

// ---------------------------------------------------------------- circuit builders for the analytic tests ----

/// one part of a hand-built circuit: (cls, library id, tag, ports [(key, node)], values)
pub fn part(cls: &str, id: &str, tag: &str, ports: &[(&str, i64)], values: Value) -> Value {
    let mut pm = serde_json::Map::new();
    for (k, n) in ports {
        pm.insert(k.to_string(), json!(n));
    }
    let pdefs: Vec<Value> = ports.iter().map(|(k, _)| json!({"key": k, "name": k, "role": "work", "x": 0})).collect();
    json!({"key": format!("k_{tag}"), "tag": tag, "cls": cls, "id": id, "name": id, "values": values, "ports": pm, "pdefs": pdefs})
}

/// a hand-built circuit: node media, node volumes (m³), parts; deg = how many ports meet at each node
pub fn circuit(media: &[&str], vol: &[f64], els: Vec<Value>, settings: Value) -> String {
    let n = media.len();
    let mut deg = vec![0i64; n];
    for e in &els {
        for (_, v) in e["ports"].as_object().unwrap() {
            let k = v.as_i64().unwrap();
            if k >= 0 {
                deg[k as usize] += 1;
            }
        }
    }
    json!({"n": n, "medium": media, "vol": vol, "deg": deg, "els": els, "settings": settings}).to_string()
}

pub fn settings() -> Value {
    json!({"beta": 1.4e9, "rho": 870, "pilotAuto": true, "nu40": 46, "temp": 40, "tol": 1e-6, "hmax": 1e-3})
}

/// state of the part with this tag, as the app reads it
pub fn el_state(e: &Engine, tag: &str) -> Value {
    let s = e.state();
    s["els"].as_array().unwrap().iter().find(|x| x["tag"] == tag).map(|x| x["state"].clone()).unwrap_or(Value::Null)
}
