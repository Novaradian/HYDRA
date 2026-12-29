//! The circuit description (exported by HYDRA's `flatten()`) and every part model.

use crate::laws::*;
use crate::props::efficiency::Perf;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

// ---------------------------------------------------------------- input -----

#[derive(Deserialize, Clone, Debug)]
pub struct PortDef {
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub x: f64,
}

#[derive(Deserialize, Clone, Debug)]
pub struct VPath {
    pub a: String,
    pub b: String,
    #[serde(default = "one")]
    pub thr: f64,
    #[serde(default)]
    pub chk: bool,
}
fn one() -> f64 {
    1.0
}

#[derive(Deserialize, Clone, Debug, Default)]
pub struct VBox {
    #[serde(default)]
    pub paths: Vec<VPath>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct VDef {
    pub n: usize,
    pub rest: usize,
    pub letters: Vec<String>,
    pub boxes: Vec<VBox>,
    #[serde(rename = "opsL", default)]
    pub ops_l: Vec<String>,
    #[serde(rename = "opsR", default)]
    pub ops_r: Vec<String>,
    #[serde(default)]
    pub seat: bool,
    #[serde(default)]
    pub pswitch: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct FEl {
    pub key: String,
    pub tag: String,
    pub cls: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub medium: Option<String>,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub values: Map<String, Value>,
    /// port key → node (insertion order kept: "first port" means the same as in v0.8.0)
    #[serde(default)]
    pub ports: Map<String, Value>,
    #[serde(default)]
    pub pdefs: Vec<PortDef>,
    #[serde(default)]
    pub valve: Option<VDef>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Settings {
    #[serde(default = "d_beta")]
    pub beta: f64,
    #[serde(default = "d_rho")]
    pub rho: f64,
    #[serde(rename = "pilotAuto", default = "d_true")]
    pub pilot_auto: bool,
    #[serde(default = "d_nu")]
    pub nu40: f64,
    #[serde(default = "d_temp")]
    pub temp: f64,
    /// relative tolerance (Solver dialog "Tolerance")
    #[serde(default = "d_tol")]
    pub tol: f64,
    /// largest solver step, s (Solver dialog "Time step")
    #[serde(default = "d_hmax")]
    pub hmax: f64,
    /// 0.8 fluid preset (Settings › Solver & fluid › Fluid); None or "Classic" keeps the constant bulk modulus and the
    /// 0.8 viscosity law
    #[serde(default)]
    pub fluid: Option<String>,
    /// entrained air at atmospheric pressure, % of the volume (effective bulk modulus)
    #[serde(default)]
    pub air: Option<f64>,
    /// pneumatic gas law: "Isothermal", "Adiabatic" or "Polytropic" (with gasn)
    #[serde(default)]
    pub gas: Option<String>,
    #[serde(default)]
    pub gasn: Option<f64>,
    /// air temperature, °C (pneumatic chambers: ρ = p / (R T))
    #[serde(default)]
    pub tair: Option<f64>,
    /// material of the drawn lines (their volume gets the wall's elasticity)
    #[serde(default)]
    pub lmat: Option<String>,
}
fn d_beta() -> f64 {
    1.4e9
}
fn d_rho() -> f64 {
    870.0
}
fn d_true() -> bool {
    true
}
fn d_nu() -> f64 {
    46.0
}
fn d_temp() -> f64 {
    40.0
}
fn d_tol() -> f64 {
    1e-6
}
fn d_hmax() -> f64 {
    1e-3
}
impl Default for Settings {
    fn default() -> Self {
        serde_json::from_str("{}").unwrap()
    }
}

#[derive(Deserialize, Clone, Debug)]
pub struct Circuit {
    pub n: usize,
    pub medium: Vec<String>,
    pub vol: Vec<f64>,
    pub deg: Vec<i64>,
    pub els: Vec<FEl>,
    #[serde(default)]
    pub settings: Settings,
}

impl FEl {
    /// numeric value of the placed part (SI) or the default
    pub fn v(&self, k: &str, d: f64) -> f64 {
        match self.values.get(k) {
            Some(Value::Number(x)) => x.as_f64().filter(|x| x.is_finite()).unwrap_or(d),
            _ => d,
        }
    }
    pub fn vs(&self, k: &str, d: &str) -> String {
        match self.values.get(k) {
            Some(Value::String(s)) if !s.is_empty() => s.clone(),
            Some(Value::Number(x)) => x.to_string(),
            Some(Value::Bool(b)) => b.to_string(),
            _ => d.to_string(),
        }
    }
    pub fn has_num(&self, k: &str) -> bool {
        matches!(self.values.get(k), Some(Value::Number(_)))
    }
    pub fn node(&self, k: &str) -> i32 {
        self.ports.get(k).and_then(|v| v.as_i64()).map(|x| x as i32).unwrap_or(-1)
    }
    /// the port key whose node is nn (first match)
    pub fn node_key_of(&self, nn: i32) -> String {
        self.ports.iter().find(|(_, v)| v.as_i64() == Some(nn as i64)).map(|(k, _)| k.clone()).unwrap_or_default()
    }
    pub fn port_keys(&self) -> Vec<String> {
        self.ports.keys().cloned().collect()
    }
    pub fn table(&self, k: &str) -> Option<Vec<(f64, f64)>> {
        let a = self.values.get(k)?.as_array()?;
        let t: Vec<(f64, f64)> = a
            .iter()
            .filter_map(|r| {
                let r = r.as_array()?;
                Some((r.first()?.as_f64()?, r.get(1)?.as_f64()?))
            })
            .collect();
        if t.is_empty() {
            None
        } else {
            Some(t)
        }
    }
}

// ------------------------------------------------------------- runtime ------

/// Things every part sees while the solver runs. Frozen during a solver step.
#[derive(Clone, Debug)]
pub struct Ctx {
    pub t: f64,
    /// ν(T)/ν40 (viscosity factor)
    pub vf: f64,
    /// laminar transition of the orifice law
    pub dpt: f64,
    pub hyd: Vec<bool>,
    pub beta: f64,
    pub rho: f64,
    pub pilot_auto: bool,
    pub temp: f64,
    pub tamb: f64,
}

/// 0.8 technical preferences of the run that parts read while it goes on (fluid preset, entrained air, gas law).
/// Shared by the parts that use them (captured at build time) and updated by the engine as the oil warms.
/// With nothing set, `variable()` is false and `gas` is None: every part keeps its 0.8 law.
#[derive(Debug)]
pub struct Env {
    pub fl: RefCell<crate::props::fluid::FluidState>,
    /// pneumatic chambers: (n, R·T) of the gas law; None = the 0.8 values (κ 1.2, 20 °C)
    pub gas: Option<(f64, f64)>,
    /// kinematic viscosity of the oil now (m²/s) and its density (kg/m³)
    pub nu: Cell<f64>,
    pub rho: Cell<f64>,
    pub nu40: f64,
}

impl Env {
    pub fn from_settings(st: &Settings, t0: f64) -> Env {
        let f = st.fluid.as_deref().and_then(crate::props::fluid::preset);
        let air = (st.air.unwrap_or(0.0) / 100.0).clamp(0.0, 0.5);
        let fl = crate::props::fluid::FluidState { f, air, beta: st.beta, t: t0 };
        let gas = if st.gas.is_some() || st.gasn.is_some() || st.tair.is_some() {
            let n = crate::props::gas::exponent(st.gas.as_deref().unwrap_or("Polytropic"), st.gasn.unwrap_or(KAP));
            Some((n, crate::props::gas::R_AIR * (st.tair.unwrap_or(20.0) + 273.15)))
        } else {
            None
        };
        let e = Env { fl: RefCell::new(fl), gas, nu: Cell::new(st.nu40 * 1e-6), rho: Cell::new(st.rho), nu40: st.nu40 };
        e.set_temp(t0, 1.0);
        e
    }
    pub fn variable(&self) -> bool {
        self.fl.borrow().variable()
    }
    pub fn beta_at(&self, p: f64) -> f64 {
        self.fl.borrow().beta_at(p)
    }
    /// n·R·T of pneumatic chambers
    pub fn nrt(&self) -> f64 {
        self.gas.map(|(n, rt)| n * rt).unwrap_or(KAP * RT)
    }
    /// R·T (density of air in chambers)
    pub fn rt(&self) -> f64 {
        self.gas.map(|(_, rt)| rt).unwrap_or(RT)
    }
    /// the oil temperature changed: ν and ρ follow (vf_classic is the 0.8 viscosity factor at this temperature)
    pub fn set_temp(&self, t: f64, vf_classic: f64) {
        let mut fl = self.fl.borrow_mut();
        fl.t = t;
        match fl.f {
            Some(f) => {
                self.nu.set(f.nu(t));
                self.rho.set(f.rho(t, 0.0));
            }
            None => self.nu.set(self.nu40 * 1e-6 * vf_classic),
        }
    }
}

/// node pressures (−1 = not connected = 0 Pa)
pub struct Pv<'a>(pub &'a [f64]);
impl<'a> Pv<'a> {
    #[inline]
    pub fn g(&self, i: i32) -> f64 {
        if i < 0 {
            0.0
        } else {
            self.0[i as usize]
        }
    }
}

/// Things collected after every accepted step.
#[derive(Default, Debug)]
pub struct Acc {
    pub heat: f64,
    pub warns: Vec<String>,
}

/// What a part can see of the other parts in a discrete update (cams look at cylinder positions).
#[derive(Default)]
pub struct World {
    /// actuator tag → (x, L)
    pub act: HashMap<String, (f64, f64)>,
}

pub type FlowFn = Box<dyn Fn(&Ctx, &Pv, &[f64], &mut [f64])>;
pub type CapFn = Box<dyn Fn(&Ctx, &Pv, &[f64], &mut [f64])>;
pub type DerivFn = Box<dyn Fn(&Ctx, &Pv, &[f64], &mut [f64])>;
pub type RootFn = Box<dyn Fn(&Ctx, &Pv, &[f64], &mut [f64])>;
/// discrete update: may change modes and the part's own states; true when anything changed
pub type DiscFn = Box<dyn Fn(&Ctx, &Pv, &mut [f64], &World, Option<usize>) -> bool>;
pub type NextFn = Box<dyn Fn(&Ctx) -> Option<f64>>;
pub type PostFn = Box<dyn Fn(&Ctx, &Pv, &[f64], f64, &mut Acc)>;
pub type StateFn = Box<dyn Fn(&Ctx, &Pv, &[f64]) -> Value>;

/// A live parameter (slider while running).
#[derive(Clone)]
pub struct Live {
    pub name: String,
    pub cell: Rc<Cell<f64>>,
}

/// Directional valve control (clicks, PLC solenoids, proportional command).
pub struct DcvCtl {
    pub n: usize,
    pub rest: usize,
    pub letters: Vec<String>,
    pub st: RefCell<DcvSt>,
}
#[derive(Clone, Debug)]
pub struct DcvSt {
    pub pos: usize,
    pub target: usize,
    pub t_switch: f64,
    pub from: usize,
    pub holder: u8, // 0 none, 1 L, 2 R
    pub resp: f64,
    pub overlap: String,
    pub sol_on: bool,
    pub sol_a: bool,
    pub sol_b: bool,
}
impl DcvCtl {
    pub fn command(&self, pos: i64, t: f64) {
        let mut s = self.st.borrow_mut();
        let pos = pos.clamp(0, self.n as i64 - 1) as usize;
        s.holder = 0;
        if pos == s.target {
            return;
        }
        s.from = s.pos;
        s.target = pos;
        s.t_switch = t + s.resp;
    }
}

pub struct El {
    pub key: String,
    pub tag: String,
    pub kind: &'static str,
    pub nodes: Vec<i32>,
    pub f: Option<FlowFn>,
    pub cap: Option<CapFn>,
    pub ns: usize,
    pub x0: Vec<f64>,
    /// absolute tolerance of each own state
    pub atol: Vec<f64>,
    pub deriv: Option<DerivFn>,
    pub nr: usize,
    pub roots: Option<RootFn>,
    pub disc: Option<DiscFn>,
    pub next: Option<NextFn>,
    pub post: Option<PostFn>,
    pub state: Option<StateFn>,
    pub dcv: Option<Rc<DcvCtl>>,
    pub live: Vec<Live>,
    /// shut-off valve open flag (toggled by a click)
    pub toggle: Option<Rc<Cell<bool>>>,
    /// excluded from the heat balance (pumps, actuators, motors, tanks …)
    pub no_heat: bool,
    /// initial pressure set by the part (accumulator charged at start)
    pub init_p: Option<(i32, f64)>,
    /// actuator stroke (for cams)
    pub stroke: f64,
}

impl El {
    pub fn new(key: &str, tag: &str, kind: &'static str, nodes: Vec<i32>) -> El {
        El {
            key: key.into(),
            tag: tag.into(),
            kind,
            nodes,
            f: None,
            cap: None,
            ns: 0,
            x0: vec![],
            atol: vec![],
            deriv: None,
            nr: 0,
            roots: None,
            disc: None,
            next: None,
            post: None,
            state: None,
            dcv: None,
            live: vec![],
            toggle: None,
            no_heat: false,
            init_p: None,
            stroke: 0.0,
        }
    }
    fn flow(mut self, f: impl Fn(&Ctx, &Pv, &[f64], &mut [f64]) + 'static) -> El {
        self.f = Some(Box::new(f));
        self
    }
    fn with_state(mut self, s: impl Fn(&Ctx, &Pv, &[f64]) -> Value + 'static) -> El {
        self.state = Some(Box::new(s));
        self
    }
}

/// Info messages from building the parts.
#[derive(Default, Debug, Clone)]
pub struct Issues(pub Vec<(String, String)>);
impl Issues {
    pub fn push(&mut self, level: &str, text: String) {
        self.0.push((level.into(), text));
    }
}

pub struct Build<'a> {
    pub c: &'a Circuit,
    pub hyd: Vec<bool>,
    pub issues: Issues,
    /// thermal model of the tank (summed over tanks)
    pub th_vol: f64,
    pub th_kamb: f64,
    pub th_init: Option<(f64, f64)>,
    /// 0.8 technical preferences shared with the parts (see `Env`)
    pub env: Rc<Env>,
}

fn fmt_p(p: f64) -> String {
    if p < 10.0 * BAR {
        format!("{:.2} bar", p / BAR)
    } else {
        format!("{:.1} bar", p / BAR)
    }
}


fn interp(t: &[(f64, f64)], x: f64) -> f64 {
    if x <= t[0].0 {
        return t[0].1;
    }
    for i in 1..t.len() {
        if x <= t[i].0 {
            let (x0, y0) = t[i - 1];
            let (x1, y1) = t[i];
            return if x1 == x0 { y1 } else { y0 + (y1 - y0) * (x - x0) / (x1 - x0) };
        }
    }
    t[t.len() - 1].1
}

macro_rules! two {
    ($out:ident, $q:expr) => {{
        let q = $q;
        $out[0] -= q;
        $out[1] += q;
    }};
}

impl<'a> Build<'a> {
    pub fn new(c: &'a Circuit) -> Build<'a> {
        let hyd = c.medium.iter().map(|m| m != "pneumatic").collect();
        let t0 = c.els.iter().find(|e| e.cls == "tank").map(|e| e.v("temp", 313.15) - 273.15).unwrap_or(c.settings.temp);
        Build { c, hyd, issues: Issues::default(), th_vol: 0.0, th_kamb: 0.0, th_init: None, env: Rc::new(Env::from_settings(&c.settings, t0)) }
    }

    fn is_h(&self, e: &FEl) -> bool {
        if let Some((_, v)) = e.ports.iter().next() {
            let n = v.as_i64().unwrap_or(-1);
            if n >= 0 {
                return self.hyd[n as usize];
            }
        }
        e.medium.as_deref() != Some("pneumatic") && e.domain.as_deref() != Some("pneumatic")
    }

    fn rated(&self, e: &FEl, h: bool, q: f64, dp: f64) -> Restr {
        pneu_cb(e, h, Restr::new(e.v("q", q), e.v("dpr", dp), h), e.v("q", q))
    }

    pub fn ground(&self, nn: i32, g: f64, tag: &str) -> El {
        El::new(&format!("gnd:{}:{}", nn, tag), tag, "tank", vec![nn]).flow(move |_c, p, _x, out| out[0] = -g * p.g(nn))
    }
    pub fn vent(&self, nn: i32, c: f64, tag: &str) -> El {
        El::new(&format!("vent:{}:{}", nn, tag), tag, "vent", vec![nn]).flow(move |_c, p, _x, out| out[0] = -sonic(c, p.g(nn), 0.0))
    }

    /// Build every part, then vents / tank lines for unconnected ports (same rules as v0.8.0).
    pub fn all(&mut self) -> Vec<El> {
        let mut els = vec![];
        for e in &self.c.els {
            match self.build(e) {
                Ok(v) => els.extend(v),
                Err(m) => self.issues.push("warn", format!("{}: not simulated ({})", e.tag, m)),
            }
        }
        for e in &self.c.els {
            for (k, nv) in e.ports.iter() {
                let nn = nv.as_i64().unwrap_or(-1);
                if nn < 0 || self.c.deg[nn as usize] > 1 {
                    continue;
                }
                let Some(q) = e.pdefs.iter().find(|x| &x.key == k) else { continue };
                let nn = nn as i32;
                if !self.hyd[nn as usize] && q.role == "exhaust" {
                    els.push(self.vent(nn, c_of_qn(1500.0 / 60000.0), &format!("{}.{}", e.tag, q.name)));
                }
                if self.hyd[nn as usize] && q.role == "suction" {
                    els.push(self.ground(nn, 1e-7, &format!("{}.{} (tank)", e.tag, q.name)));
                }
            }
        }
        els
    }

    pub fn build(&mut self, e: &FEl) -> Result<Vec<El>, String> {
        let h = self.is_h(e);
        let id = e.id.as_str();
        let k = |s: &str| e.node(s);
        let one = |x: El| Ok(vec![x]);
        match e.cls.as_str() {
            "tank" => return Ok(self.tank(e, h)),
            "pump" | "pumpmotor" => return Ok(self.pump(e, h)),
            "source" => {
                // port 1 (pneumatic sources) or P (h_source, hydraulic energy source; Dec 28 fix: P was never read)
                let a = if k("1") >= 0 { k("1") } else { k("P") };
                if h {
                    // oil: a pressure source at p that delivers up to its rated flow (orifice law at the rated Δp)
                    let ps = e.v("p", 100.0 * BAR);
                    let r = self.rated(e, h, 100.0 / 60000.0, 1.0 * BAR);
                    return one(El::new(&e.key, &e.tag, "source", vec![a]).flow(move |c, p, _x, out| out[0] = r.q(c.dpt, ps, p.g(a), 1.0)));
                }
                let ps = e.v("p", 6.0 * BAR);
                let c = c_of_qn(e.v("q", 5000.0 / 60000.0));
                return one(El::new(&e.key, &e.tag, "source", vec![a]).flow(move |_c, p, _x, out| out[0] = sonic(c, ps, p.g(a))));
            }
            "valve" => {
                return if e.valve.is_some() { one(self.dcv(e, h)) } else { Ok(self.passthrough(e, h, 40.0 / 60000.0, 5.0 * BAR).into_iter().collect()) };
            }
            "pressure" => return Ok(self.pressure_valve(e, h).into_iter().collect()),
            "check" => return one(self.check_valve(e, h)),
            "flow" => return Ok(self.flow_valve(e, h).into_iter().collect()),
            "shutoff" => {
                let (a, b) = (k("1"), k("2"));
                let r = self.rated(e, h, if h { 300.0 / 60000.0 } else { 3000.0 / 60000.0 }, 0.5 * BAR);
                let open = Rc::new(Cell::new(e.vs("state", "Open") == "Open"));
                let o2 = open.clone();
                let o3 = open.clone();
                let mut el = El::new(&e.key, &e.tag, "shutoff", vec![a, b]).flow(move |c, p, _x, out| {
                    let q = if o2.get() { r.q(c.dpt, p.g(a), p.g(b), 1.0) } else { 0.0 };
                    two!(out, q)
                });
                el.toggle = Some(open);
                el = el.with_state(move |_c, _p, _x| json!({"open": o3.get()}));
                return one(el);
            }
            "cylinder" | "rotary" => return one(self.actuator(e, h)),
            "motor" => return one(if h { self.motor(e) } else { self.pneu_motor(e) }),
            "accumulator" => return one(self.accumulator(e)),
            "receiver" => {
                let (a, b) = (k("1"), k("2"));
                let r = self.rated(e, false, 6000.0 / 60000.0, BAR);
                let vr = e.v("vol", 0.05);
                let pm = e.v("pmax", 11.0 * BAR);
                let tag = e.tag.clone();
                // 0.8: the run's gas law, or the receiver's own (isothermal / adiabatic)
                let gm = e.vs("gasm", "Run");
                let nrt = if gm.starts_with("Iso") { Some(self.env.rt()) } else if gm.starts_with("Adia") { Some(1.4 * self.env.rt()) } else if self.env.gas.is_some() { Some(self.env.nrt()) } else { None };
                let mut el = El::new(&e.key, &e.tag, "receiver", vec![a, b]).flow(move |c, p, _x, out| two!(out, r.q(c.dpt, p.g(a), p.g(b), 1.0)));
                el.cap = Some(Box::new(move |_c, _p, _x, cc| {
                    if a >= 0 {
                        cc[a as usize] += match nrt { Some(k) => vr / k, None => vr / (KAP * RT) }
                    }
                }));
                el.post = Some(Box::new(move |_c, p, _x, _dt, acc| {
                    if a >= 0 && p.g(a) > pm {
                        acc.warns.push(format!("Receiver {} above its max. pressure {}", tag, fmt_p(pm)))
                    }
                }));
                return one(el);
            }
            "gauge" | "switch" | "sensor" => return Ok(self.sensor(e, h).into_iter().collect()),
            "filter" => return Ok(self.filter(e, h).into_iter().collect()),
            "cooler" | "heater" => return one(self.thermal(e, h)),
            "dryer" | "lubricator" => return Ok(self.passthrough(e, h, 2000.0 / 60000.0, 0.2 * BAR).into_iter().collect()),
            "connection" => return Ok(self.passthrough(e, h, if h { 150.0 / 60000.0 } else { 2000.0 / 60000.0 }, 0.5 * BAR).into_iter().collect()),
            "frl" => return one(self.regulator(e)),
            "silencer" | "exhaust" => {
                let c = c_of_qn(e.v("q", if id == "p_silencer_thr" { 600.0 } else { 2000.0 } / 60000.0));
                let mut v = vec![];
                for (i, pk) in e.port_keys().iter().enumerate() {
                    let mut el = self.vent(k(pk), c, &e.tag);
                    el.key = if i > 0 { format!("{}:{}", e.key, pk) } else { e.key.clone() };
                    v.push(el);
                }
                return Ok(v);
            }
            "logic" => return Ok(self.logic(e).into_iter().collect()),
            "vacuum" => return Ok(self.vacuum(e).into_iter().collect()),
            "intensifier" => {
                let (i, o, r) = (k("IN"), k("OUT"), k("R"));
                let rr = e.v("ratio", 400.0);
                let ratio = if rr > 10.0 { rr / 100.0 } else { rr };
                let kc = e.v("q", 3.0 / 60000.0) / (5.0 * BAR).sqrt();
                return one(El::new(&e.key, &e.tag, "intensifier", vec![i, o, r]).flow(move |c, p, _x, out| {
                    let d = ratio * p.g(i) - p.g(o);
                    let qo = if d > 0.0 { orifice(kc, d, c.dpt) } else { 0.0 };
                    out[1] += qo;
                    out[0] -= ratio * qo;
                    // the low-pressure side returns what IN takes beyond what OUT delivers: (ratio − 1)·q (Dec 28 fix: it
                    // returned ratio·q, creating q of oil)
                    out[2] += (ratio - 1.0) * qo;
                }));
            }
            "cartridge" => {
                let (a, b, x, z) = (k("A"), k("B"), k("X"), k("Z1"));
                // h_ce_seat_2b: the second B connection B1 opens into the same B chamber (Dec 28 fix: B1 was dead-ended)
                let b1 = k("B1");
                let bb = Restr::new(if h { 400.0 / 60000.0 } else { 6000.0 / 60000.0 }, 0.5 * BAR, h);
                let r = self.rated(e, h, 200.0 / 60000.0, 3.0 * BAR);
                let spring = e.v("set", 2.0 * BAR);
                let ar = e.v("area", 1.0);
                // poppet opening: blended over a small band above the spring + pilot force (v0.8.0 switched it fully
                // open or shut inside each time step; a hard switch with no event stalls a variable-step solver)
                let band = if h { 0.5 * BAR } else { 0.1 * BAR };
                let op = move |p: &Pv| {
                    let pil = (if x >= 0 { p.g(x) } else { 0.0 }).max(if z >= 0 { p.g(z) } else { 0.0 });
                    clamp01((p.g(a).max(p.g(b)) - (ar * pil + spring)) / band)
                };
                let mut nodes = vec![a, b, x, z];
                if b1 >= 0 {
                    nodes.push(b1);
                }
                let el = El::new(&e.key, &e.tag, "cartridge", nodes).flow(move |c, p, _x, out| {
                    let o = op(p);
                    let q = if o > 0.0 { r.q(c.dpt, p.g(a), p.g(b), o) } else { 0.0 };
                    two!(out, q);
                    if b1 >= 0 {
                        let qb = bb.q(c.dpt, p.g(b), p.g(b1), 1.0);
                        out[1] -= qb;
                        out[4] += qb;
                    }
                });
                return one(el.with_state(move |_c, p, _x| json!({"open": op(p) > 0.0})));
            }
            "nozzle" => {
                let a = k("1");
                let c = c_of_qn(e.v("q", if id == "p_spraygun" { 150.0 } else { 300.0 } / 60000.0));
                let on = Rc::new(Cell::new(if e.vs("trig", "Released") == "Pressed" || id == "p_spraygun" { 1.0 } else { 0.0 }));
                let o2 = on.clone();
                let mut el = El::new(&e.key, &e.tag, "nozzle", vec![a]).flow(move |_c, p, _x, out| out[0] = -sonic(c * o2.get(), p.g(a), 0.0));
                el.live.push(Live { name: "on".into(), cell: on });
                return one(el);
            }
            "charging" => return one(self.charging(e)),
            "compensator" => return one(self.compensator(e, h)),
            "drive" => return Ok(vec![]),
            _ => {}
        }
        let wk = e.port_keys();
        if wk.len() == 2 {
            self.issues.push("info", format!("{} ({}): simulated as a plain connection", e.tag, e.name));
            return Ok(self.passthrough(e, h, if h { 150.0 / 60000.0 } else { 2000.0 / 60000.0 }, 0.5 * BAR).into_iter().collect());
        }
        if !wk.is_empty() {
            self.issues.push("info", format!("{} ({}): no simulation model — ignored", e.tag, e.name));
        }
        Ok(vec![])
    }
}

/// 0.8: ISO 6358 data of a pneumatic part: sonic conductance C (`cson`, m³/(s·Pa)) and critical pressure ratio b
/// (`bcrit`) replace the conductance from the nominal flow when the part sets them.
pub(crate) fn pneu_cb(e: &FEl, h: bool, r: Restr, qn: f64) -> Restr {
    // cson in dm³/(s·bar) as the app shows it (1 dm³/(s·bar) = 1e-8 m³/(s·Pa)); 0 = from the nominal flow
    let c = e.v("cson", 0.0) * 1e-8;
    let b = e.v("bcrit", B_CRIT).clamp(0.0, 0.95);
    if h || (c <= 0.0 && b == B_CRIT) {
        return r;
    }
    let k = if c > 0.0 { c } else { crate::props::gas::c_of_qn_b(qn, b) };
    Restr { hyd: false, k, b }
}

fn mode_is_const(e: &FEl) -> bool {
    e.vs("lmode", "Constant") == "Constant"
}

// part models by domain (each file adds its builders to `impl Build`)
mod lines;
mod thermal;
mod pumps;
mod valves;
mod pressure;
mod flow;
mod actuators;
mod storage;
mod sensors;
mod pneumatic;
