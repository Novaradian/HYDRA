//! Shared by the hydra-physics backtests: one part built alone from its circuit description, and evaluated at chosen
//! node pressures (flows, capacities, derivatives, state) exactly as the solver evaluates it.
#![allow(dead_code)]

use hydra_physics::*;
use serde_json::{json, Value};

pub const PI: f64 = std::f64::consts::PI;

/// a built part and the circuit around it (nodes 0..n, every node its own medium)
pub struct One {
    pub c: Circuit,
    pub els: Vec<El>,
    pub issues: Issues,
    pub ctx: Ctx,
}

/// Build one part: `ports` maps each port key to a node, `media` gives each node's medium ("hydraulic" / "pneumatic").
pub fn one(cls: &str, id: &str, ports: &[(&str, i64)], values: Value, media: &[&str]) -> One {
    let mut pm = serde_json::Map::new();
    for (k, n) in ports {
        pm.insert(k.to_string(), json!(n));
    }
    let pdefs: Vec<Value> = ports.iter().map(|(k, _)| json!({"key": k, "name": k, "role": "work", "x": 0})).collect();
    let el = json!({"key": "uut", "tag": "UUT", "cls": cls, "id": id, "name": id, "values": values, "ports": pm, "pdefs": pdefs});
    one_from(el, media, None)
}

/// Build one part from its exported description (a valve with its Valve Creator definition, real port roles …)
pub fn one_from(el: Value, media: &[&str], deg: Option<Vec<i64>>) -> One {
    let n = media.len();
    let c: Circuit = serde_json::from_value(json!({"n": n, "medium": media, "vol": vec![0.0; n], "deg": deg.unwrap_or(vec![2; n]), "els": [el]})).unwrap();
    let mut b = Build::new(&c);
    let fel = c.els[0].clone();
    let els = b.build(&fel).unwrap_or_else(|e| panic!("{}: {e}", fel.id));
    let issues = b.issues.clone();
    let hyd: Vec<bool> = c.medium.iter().map(|m| m != "pneumatic").collect();
    let ctx = ctx_with(hyd, 1.0, 40.0);
    One { c, els, issues, ctx }
}

/// the solver's context with viscosity factor vf and oil temperature (°C): the same laminar transition the engine uses
pub fn ctx_with(hyd: Vec<bool>, vf: f64, temp: f64) -> Ctx {
    Ctx { t: 0.0, vf, dpt: 0.15 * BAR * (vf * vf).clamp(0.1, 20.0), hyd, beta: 1.4e9, rho: 870.0, pilot_auto: true, temp, tamb: 25.0 }
}

pub fn hyd(n: usize) -> Vec<&'static str> {
    vec!["hydraulic"; n]
}
pub fn air(n: usize) -> Vec<&'static str> {
    vec!["pneumatic"; n]
}

impl One {
    pub fn el(&self) -> &El {
        &self.els[0]
    }
    /// flow each part sends into its nodes (+ into the node), summed over the parts built, per node of the circuit
    pub fn node_flows(&self, p: &[f64], x: &[f64]) -> Vec<f64> {
        let mut f = vec![0.0; self.c.n];
        for e in &self.els {
            if let Some(ff) = &e.f {
                let mut out = vec![0.0; e.nodes.len()];
                ff(&self.ctx, &Pv(p), x, &mut out);
                for (a, &nn) in e.nodes.iter().enumerate() {
                    if nn >= 0 {
                        f[nn as usize] += out[a];
                    }
                }
            }
        }
        f
    }
    /// the part's own port flows (order of its nodes)
    pub fn port_flows(&self, p: &[f64], x: &[f64]) -> Vec<f64> {
        let e = self.el();
        let mut out = vec![0.0; e.nodes.len()];
        if let Some(ff) = &e.f {
            ff(&self.ctx, &Pv(p), x, &mut out);
        }
        out
    }
    pub fn caps(&self, p: &[f64], x: &[f64]) -> Vec<f64> {
        let mut c = vec![0.0; self.c.n];
        for e in &self.els {
            if let Some(cf) = &e.cap {
                cf(&self.ctx, &Pv(p), x, &mut c);
            }
        }
        c
    }
    pub fn deriv(&self, p: &[f64], x: &[f64]) -> Vec<f64> {
        let e = self.el();
        let mut d = vec![0.0; e.ns];
        if let Some(df) = &e.deriv {
            df(&self.ctx, &Pv(p), x, &mut d);
        }
        d
    }
    pub fn roots(&self, p: &[f64], x: &[f64]) -> Vec<f64> {
        let e = self.el();
        let mut g = vec![1.0; e.nr];
        if let Some(rf) = &e.roots {
            rf(&self.ctx, &Pv(p), x, &mut g);
        }
        g
    }
    /// run the part's discrete update (mode changes) at these pressures; returns whether anything changed
    pub fn disc(&self, p: &[f64], x: &mut [f64]) -> bool {
        let e = self.el();
        match &e.disc {
            Some(d) => d(&self.ctx, &Pv(p), x, &World::default(), None),
            None => false,
        }
    }
    pub fn state(&self, p: &[f64], x: &[f64]) -> Value {
        self.el().state.as_ref().map(|s| s(&self.ctx, &Pv(p), x)).unwrap_or(Value::Null)
    }
    pub fn post(&self, p: &[f64], x: &[f64]) -> Acc {
        let mut acc = Acc::default();
        for e in &self.els {
            if let Some(pf) = &e.post {
                pf(&self.ctx, &Pv(p), x, 0.01, &mut acc);
            }
        }
        acc
    }
    pub fn set_live(&self, name: &str, v: f64) {
        self.els.iter().flat_map(|e| e.live.iter()).find(|l| l.name == name).unwrap_or_else(|| panic!("no live value {name}")).cell.set(v);
    }
}

/// relative closeness with an absolute floor
pub fn close(got: f64, want: f64, rel: f64, abs: f64) -> bool {
    (got - want).abs() <= abs.max(rel * want.abs())
}

/// geometric grid lo..hi (n points)
pub fn geo(lo: f64, hi: f64, n: usize) -> Vec<f64> {
    (0..n).map(|i| lo * (hi / lo).powf(i as f64 / (n - 1) as f64)).collect()
}
/// linear grid lo..hi (n points)
pub fn lin(lo: f64, hi: f64, n: usize) -> Vec<f64> {
    (0..n).map(|i| lo + (hi - lo) * i as f64 / (n - 1) as f64).collect()
}

/// A small deterministic generator (xorshift) for pressure grids that cover a part's whole range without a fixed
/// pattern; the same sequence every run.
pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
    pub fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next()
    }
}

/// Collects failures of a property test so one run reports every bad point, with the count of checked cases.
#[derive(Default)]
pub struct Check {
    pub n: usize,
    pub bad: Vec<String>,
}
impl Check {
    pub fn ok(&mut self, cond: bool, msg: impl FnOnce() -> String) {
        self.n += 1;
        if !cond {
            self.bad.push(msg());
        }
    }
    pub fn done(self, what: &str) {
        let k = self.bad.len();
        let mut b = self.bad;
        b.truncate(30);
        assert!(k == 0, "{what}: {k} of {} cases fail:\n{}", self.n, b.join("\n"));
        eprintln!("{what}: {} cases", self.n);
    }
}
