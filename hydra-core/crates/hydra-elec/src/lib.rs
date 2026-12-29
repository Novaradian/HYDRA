//! HYDRA electric simulation (milestone M4).
//!
//! The network has no storage, so between events it is constant: it is solved (nodal analysis, conductances and
//! Norton sources, dense LU) only when a switch, coil, contact, fuse or drive changes state. Between events the
//! continuous states (fuse heat, motor run-up, VFD speed ramp, servo motion) are advanced in closed form, except the
//! servo axis, which is integrated in 1 ms sub-steps. Every change that can be predicted (a coil pulling in after its
//! armature delay, a timer contact, a fuse melting under a constant current, a VFD reaching its speed) is an event
//! at an exact time, which [`Elec::next_event`] reports so the host solver can stop there.
//!
//! The host builds a netlist (nodes, parts with their pins) from the drawing, sets inputs (pushbuttons, sensors,
//! PLC outputs) with [`Elec::set`], advances with [`Elec::advance_to`] and reads part states with [`Elec::state_json`].
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

const G_ON: f64 = 1e3; // closed contact: 1 mΩ
const G_OFF: f64 = 1e-8; // open contact: 100 MΩ
const G_DIODE: f64 = 100.0; // conducting diode: 10 mΩ after its forward drop
const G_LEAK: f64 = 1e-9; // every node to the reference (keeps floating nets solvable)
const R_SRC: f64 = 0.02; // supply internal resistance, Ω
const R_PLC_OUT: f64 = 0.1;
const R_IN: f64 = 4700.0; // PLC / drive digital input
const SERVO_DT: f64 = 0.001;

#[derive(Deserialize)]
struct PartSpec {
    id: String,
    k: String,
    #[serde(default)]
    tag: String,
    #[serde(default)]
    pins: Vec<usize>,
    #[serde(default)]
    p: Map<String, Value>,
}
#[derive(Deserialize)]
struct NetSpec {
    nodes: usize,
    #[serde(default)]
    gnd: Option<usize>,
    parts: Vec<PartSpec>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Src,
    Sw,
    Contact,
    Coil,
    Res,
    Lamp,
    Motor,
    Fuse,
    Breaker,
    Ovl,
    PlcOut,
    PlcIn,
    Sensor3,
    Vfd,
    Servo,
    /// one-way conductor: conducts from pin 1 (anode) to pin 2 (cathode) with a forward drop `vf` (default 0.7 V)
    Diode,
}

#[derive(Clone, Debug)]
pub struct Part {
    pub id: String,
    pub kind: Kind,
    pub tag: String,
    pub pins: Vec<usize>,
    // parameters
    v: f64,
    g: f64,
    /// 0.8: a motor's rated conductance (set on the first "load" change; 0 until then)
    g0: f64,
    i_n: f64,
    i2t: f64,
    mag: f64,
    pickup: f64,
    dropout: f64,
    t_pull: f64,
    t_drop: f64,
    timer: u8, // 0 none, 1 on-delay, 2 off-delay, 3 latching (impulse: each pull-in toggles), 4 flasher
    gang: String, // 0.8: protective poles with the same gang trip together
    delay: f64,
    nc: bool,
    timed_contact: bool,
    t_run: f64,
    // drives
    t_up: f64,
    t_down: f64,
    set: f64,
    p_rated: f64,
    vmax: f64,
    amax: f64,
    tau: f64,
    ef_max: f64,
    pos1: f64,
    pos2: f64,
    tol: f64,
    vf: f64,
    // inputs
    pub closed: bool,
    // states
    pub on: bool,
    pub timed: bool,
    pend_on: Option<(f64, bool)>,
    pend_timed: Option<(f64, bool)>,
    pub heat: f64,
    pub trip: bool,
    pub speed: f64,
    pub x: f64,
    pub vel: f64,
    xref: f64,
    vref: f64,
    target: f64,
    pub ready: bool,
    pub at_speed: bool,
    pub in_pos: bool,
    pub enabled: bool,
    pub fault: Option<String>,
    pub u: f64,
    pub i: f64,
    di: [bool; 3],
}

fn num(p: &Map<String, Value>, k: &str, d: f64) -> f64 {
    p.get(k).and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))).unwrap_or(d)
}
fn flag(p: &Map<String, Value>, k: &str) -> bool {
    p.get(k).map(|v| v.as_bool().unwrap_or(v.as_f64().unwrap_or(0.0) != 0.0)).unwrap_or(false)
}
fn text(p: &Map<String, Value>, k: &str) -> String {
    p.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string()
}

impl Part {
    fn new(s: &PartSpec) -> Result<Part, String> {
        let kind = match s.k.as_str() {
            "src" => Kind::Src,
            "sw" => Kind::Sw,
            "contact" => Kind::Contact,
            "coil" => Kind::Coil,
            "res" => Kind::Res,
            "lamp" => Kind::Lamp,
            "motor" => Kind::Motor,
            "fuse" => Kind::Fuse,
            "breaker" => Kind::Breaker,
            "ovl" => Kind::Ovl,
            "plc_out" => Kind::PlcOut,
            "plc_in" => Kind::PlcIn,
            "sensor3" => Kind::Sensor3,
            "vfd" => Kind::Vfd,
            "servo" => Kind::Servo,
            "diode" => Kind::Diode,
            k => return Err(format!("{}: unknown electric part kind {k}", s.id)),
        };
        let need = match kind {
            Kind::PlcOut | Kind::PlcIn => 1,
            Kind::Sensor3 => 3,
            Kind::Vfd => 9,
            Kind::Servo => 10,
            _ => 2,
        };
        if s.pins.len() < need {
            return Err(format!("{}: needs {need} pins, has {}", s.id, s.pins.len()));
        }
        let p = &s.p;
        let v = num(p, "v", 24.0);
        let w = num(p, "w", 2.0);
        let g = match kind {
            Kind::Coil => w / (v * v),
            Kind::Lamp => num(p, "w", 1.2) / (v * v),
            Kind::Res => 1.0 / num(p, "r", 1000.0).max(1e-6),
            Kind::Motor => num(p, "i", 1.0) / v.max(1e-6),
            _ => 0.0,
        };
        let i_n = num(p, "in", if kind == Kind::Breaker { 10.0 } else { 4.0 });
        let timer = match text(p, "timer").as_str() {
            "on" => 1,
            "off" => 2,
            "latch" => 3,
            "flash" => 4,
            _ => 0,
        };
        let src_on = !p.contains_key("on") || flag(p, "on");
        Ok(Part {
            id: s.id.clone(),
            kind,
            tag: s.tag.clone(),
            pins: s.pins.clone(),
            v,
            g,
            g0: 0.0,
            i_n,
            // fuse: melting integral above rated current (A²s); default 3·In² (2×In trips in 1 s)
            i2t: num(p, "i2t", match kind {
                Kind::Ovl => num(p, "class", 10.0) * (7.2 * 7.2 - 1.0) * i_n * i_n,
                Kind::Breaker => 40.0 * i_n * i_n,
                _ => 3.0 * i_n * i_n,
            }),
            mag: num(p, "mag", match text(p, "char").as_str() { "B" => 4.0, "D" => 15.0, _ => 7.5 }),
            pickup: num(p, "pickup", 0.75),
            dropout: num(p, "dropout", 0.4),
            t_pull: num(p, "tpull", 0.02),
            t_drop: num(p, "tdrop", 0.015),
            timer,
            gang: text(p, "gang"),
            delay: num(p, "delay", 2.0),
            nc: flag(p, "nc"),
            timed_contact: flag(p, "timed"),
            t_run: num(p, "trun", 0.5).max(1e-3),
            t_up: num(p, "tup", 2.0).max(1e-3),
            t_down: num(p, "tdown", 2.0).max(1e-3),
            set: num(p, "set", 1.0),
            p_rated: num(p, "kw", 1.0),
            vmax: num(p, "vmax", 0.5),
            amax: num(p, "amax", 2.0),
            tau: num(p, "tau", 0.01),
            ef_max: num(p, "efmax", 0.01),
            pos1: num(p, "pos1", 0.2),
            pos2: num(p, "pos2", 0.0),
            tol: num(p, "tol", 0.0005),
            vf: num(p, "vf", 0.7),
            closed: match kind {
                Kind::Src => src_on,
                _ => flag(p, "closed"),
            },
            on: false,
            timed: false,
            pend_on: None,
            pend_timed: None,
            heat: 0.0,
            trip: false,
            speed: 0.0,
            x: 0.0,
            vel: 0.0,
            xref: 0.0,
            vref: 0.0,
            target: 0.0,
            ready: false,
            at_speed: false,
            in_pos: false,
            enabled: false,
            fault: None,
            u: 0.0,
            i: 0.0,
            di: [false; 3],
        })
    }
}

pub struct Elec {
    pub t: f64,
    n: usize,
    gnd: Option<usize>,
    pub parts: Vec<Part>,
    pub volt: Vec<f64>,
    dirty: bool,
    pub log: Vec<(f64, String, String)>,
    by_id: HashMap<String, usize>,
    coil_of: HashMap<String, usize>, // tag -> coil / overload part that its contacts follow
    pub solves: u64,
    pub fault: Option<String>,
}

impl Elec {
    pub fn new(json_src: &str) -> Result<Elec, String> {
        let spec: NetSpec = serde_json::from_str(json_src).map_err(|e| format!("electric netlist: {e}"))?;
        let mut parts = Vec::new();
        for s in &spec.parts {
            let p = Part::new(s)?;
            if p.pins.iter().any(|&x| x >= spec.nodes) {
                return Err(format!("{}: pin outside the node list", p.id));
            }
            parts.push(p);
        }
        let mut by_id = HashMap::new();
        let mut coil_of = HashMap::new();
        for (k, p) in parts.iter().enumerate() {
            by_id.insert(p.id.clone(), k);
            if matches!(p.kind, Kind::Coil | Kind::Ovl) && !p.tag.is_empty() {
                coil_of.entry(p.tag.clone()).or_insert(k);
            }
        }
        let mut e = Elec { t: 0.0, n: spec.nodes, gnd: spec.gnd, parts, volt: vec![0.0; spec.nodes], dirty: true, log: Vec::new(), by_id, coil_of, solves: 0, fault: None };
        for p in e.parts.iter_mut() {
            if p.kind == Kind::Servo {
                p.target = p.pos2;
            }
        }
        Ok(e)
    }

    fn contact_closed(&self, k: usize) -> bool {
        let p = &self.parts[k];
        let x = match self.coil_of.get(&p.tag) {
            Some(&c) => {
                let c = &self.parts[c];
                match c.kind {
                    Kind::Ovl => c.trip,
                    _ => {
                        if p.timed_contact || c.timer >= 3 {
                            c.timed
                        } else {
                            c.on
                        }
                    }
                }
            }
            None => false,
        };
        if p.nc {
            !x
        } else {
            x
        }
    }

    /// conductance stamps and current injections of every part in its present state
    fn stamps(&self) -> (Vec<(usize, Option<usize>, f64)>, Vec<(usize, f64)>) {
        let mut g: Vec<(usize, Option<usize>, f64)> = Vec::new();
        let mut inj: Vec<(usize, f64)> = Vec::new();
        let gnd = self.gnd;
        for (k, p) in self.parts.iter().enumerate() {
            let a = p.pins.first().copied().unwrap_or(0);
            let b = p.pins.get(1).copied();
            match p.kind {
                Kind::Src => {
                    if p.closed {
                        g.push((a, b, 1.0 / R_SRC));
                        inj.push((a, p.v / R_SRC));
                        if let Some(b) = b {
                            inj.push((b, -p.v / R_SRC));
                        }
                    } else {
                        g.push((a, b, G_OFF));
                    }
                }
                Kind::Sw => g.push((a, b, if p.closed { G_ON } else { G_OFF })),
                Kind::Contact => g.push((a, b, if self.contact_closed(k) { G_ON } else { G_OFF })),
                Kind::Coil | Kind::Res | Kind::Lamp => g.push((a, b, p.g)),
                Kind::Motor => {
                    if p.pins.len() >= 3 {
                        let c = p.pins[2];
                        g.push((a, b, p.g / 3.0));
                        g.push((p.pins[1], Some(c), p.g / 3.0));
                        g.push((c, Some(a), p.g / 3.0));
                    } else {
                        g.push((a, b, p.g));
                    }
                }
                Kind::Fuse | Kind::Breaker => g.push((a, b, if p.trip { G_OFF } else { G_ON })),
                Kind::Ovl => g.push((a, b, G_ON)),
                Kind::Diode => {
                    if p.on {
                        // conducting: i = G_DIODE (u - vf), a Norton source like the supply
                        g.push((a, b, G_DIODE));
                        inj.push((a, G_DIODE * p.vf));
                        if let Some(b) = b {
                            inj.push((b, -G_DIODE * p.vf));
                        }
                    } else {
                        g.push((a, b, G_OFF));
                    }
                }
                Kind::PlcOut => {
                    if p.closed {
                        g.push((a, gnd, 1.0 / R_PLC_OUT));
                        inj.push((a, p.v / R_PLC_OUT));
                        if let Some(z) = gnd {
                            inj.push((z, -p.v / R_PLC_OUT));
                        }
                    }
                }
                Kind::PlcIn => g.push((a, gnd, 1.0 / R_IN)),
                Kind::Sensor3 => {
                    g.push((p.pins[0], Some(p.pins[2]), 1.0 / 2400.0)); // own supply, 10 mA at 24 V
                    g.push((p.pins[0], Some(p.pins[1]), if p.closed { G_ON } else { G_OFF }));
                }
                Kind::Vfd | Kind::Servo => {
                    let pw = if p.kind == Kind::Vfd { 20.0 + p.p_rated * 1000.0 * p.speed.abs() } else { 50.0 + if p.vel.abs() > 1e-6 { p.p_rated * 1000.0 } else { 0.0 } };
                    g.push((p.pins[0], Some(p.pins[1]), pw / (p.v * p.v)));
                    let (com, ins): (usize, &[usize]) = if p.kind == Kind::Vfd { (p.pins[4], &p.pins[2..4]) } else { (p.pins[5], &p.pins[2..5]) };
                    for &d in ins {
                        g.push((d, Some(com), 1.0 / R_IN));
                    }
                    let (r1, r2, a1, a2) = if p.kind == Kind::Vfd { (p.pins[5], p.pins[6], p.pins[7], p.pins[8]) } else { (p.pins[6], p.pins[7], p.pins[8], p.pins[9]) };
                    let second = if p.kind == Kind::Vfd { p.at_speed } else { p.in_pos };
                    g.push((r1, Some(r2), if p.ready { G_ON } else { G_OFF }));
                    g.push((a1, Some(a2), if second { G_ON } else { G_OFF }));
                }
            }
        }
        (g, inj)
    }

    fn solve(&mut self) -> Result<(), String> {
        let n = self.n;
        if n == 0 {
            return Ok(());
        }
        let (gs, inj) = self.stamps();
        let mut m = vec![0.0; n * n];
        let mut rhs = vec![0.0; n];
        for i in 0..n {
            m[i * n + i] += G_LEAK;
        }
        for (a, b, g) in gs {
            m[a * n + a] += g;
            if let Some(b) = b {
                if b != a {
                    m[b * n + b] += g;
                    m[a * n + b] -= g;
                    m[b * n + a] -= g;
                }
            }
        }
        for (a, i) in inj {
            rhs[a] += i;
        }
        // Gaussian elimination with partial pivoting
        for c in 0..n {
            let mut piv = c;
            for r in c + 1..n {
                if m[r * n + c].abs() > m[piv * n + c].abs() {
                    piv = r;
                }
            }
            if m[piv * n + c].abs() < 1e-300 {
                return Err("electric network cannot be solved".into());
            }
            if piv != c {
                for j in 0..n {
                    m.swap(c * n + j, piv * n + j);
                }
                rhs.swap(c, piv);
            }
            let d = m[c * n + c];
            for r in c + 1..n {
                let f = m[r * n + c] / d;
                if f != 0.0 {
                    for j in c..n {
                        m[r * n + j] -= f * m[c * n + j];
                    }
                    rhs[r] -= f * rhs[c];
                }
            }
        }
        for c in (0..n).rev() {
            let mut s = rhs[c];
            for j in c + 1..n {
                s -= m[c * n + j] * rhs[j];
            }
            rhs[c] = s / m[c * n + c];
        }
        self.volt = rhs;
        self.solves += 1;
        // voltages and currents per part
        let vg = |e: &Elec, x: Option<usize>| x.map(|i| e.volt[i]).unwrap_or(0.0);
        for k in 0..self.parts.len() {
            let p = &self.parts[k];
            let a = p.pins.first().copied().unwrap_or(0);
            let b = p.pins.get(1).copied();
            let u = self.volt[a] - vg(self, b);
            let closed_c = p.kind == Kind::Contact && self.contact_closed(k);
            let i = match p.kind {
                Kind::Src => {
                    if p.closed {
                        (p.v - u) / R_SRC
                    } else {
                        0.0
                    }
                }
                Kind::Sw => u * if p.closed { G_ON } else { G_OFF },
                Kind::Contact => u * if closed_c { G_ON } else { G_OFF },
                Kind::Coil | Kind::Res | Kind::Lamp | Kind::Motor => u * p.g,
                Kind::Fuse | Kind::Breaker => u * if p.trip { G_OFF } else { G_ON },
                Kind::Ovl => u * G_ON,
                Kind::Diode => if p.on { G_DIODE * (u - p.vf) } else { u * G_OFF },
                Kind::PlcIn => (self.volt[a] - vg(self, self.gnd)) / R_IN,
                // 0.8: the current a switched-on output sources into its load (a PLC card checks it against its current limit)
                Kind::PlcOut => if p.closed { (p.v - (self.volt[a] - vg(self, self.gnd))) / R_PLC_OUT } else { 0.0 },
                Kind::Sensor3 => (self.volt[p.pins[0]] - self.volt[p.pins[1]]) * if p.closed { G_ON } else { G_OFF },
                Kind::Vfd | Kind::Servo => 0.0,
            };
            let u = match p.kind {
                Kind::PlcIn | Kind::PlcOut => self.volt[a] - vg(self, self.gnd),
                Kind::Vfd | Kind::Servo => self.volt[p.pins[0]] - self.volt[p.pins[1]],
                _ => u,
            };
            let p = &mut self.parts[k];
            p.u = u;
            p.i = i;
        }
        Ok(())
    }

    fn note(&mut self, k: usize, msg: String) {
        let id = self.parts[k].id.clone();
        self.log.push((self.t, id, msg));
        if self.log.len() > 20000 {
            self.log.drain(0..5000);
        }
    }

    /// after a solve: start or cancel delayed changes, apply instant ones (may make the network dirty again)
    fn settle(&mut self) {
        let t = self.t;
        let gnd_v = self.gnd.map(|g| self.volt[g]).unwrap_or(0.0);
        for k in 0..self.parts.len() {
            let (kind, u, v) = (self.parts[k].kind, self.parts[k].u.abs(), self.parts[k].v);
            match kind {
                Kind::Diode => {
                    // conducts once forward biased past its drop, stops when the current would reverse
                    let p = &self.parts[k];
                    let want = if p.on { p.i > -1e-9 } else { p.u > p.vf + 1e-6 };
                    if want != p.on {
                        self.parts[k].on = want;
                        self.dirty = true;
                        self.note(k, if want { "diode conducting".into() } else { "diode blocking".into() });
                    }
                }
                Kind::Coil => {
                    let p = &mut self.parts[k];
                    let want = if p.on { u > p.dropout * v } else { u >= p.pickup * v };
                    if want != p.on {
                        if p.pend_on.map(|x| x.1) != Some(want) {
                            p.pend_on = Some((t + if want { p.t_pull } else { p.t_drop }, want));
                        }
                    } else {
                        p.pend_on = None;
                    }
                }
                Kind::Lamp | Kind::Motor => {
                    let on = u > if kind == Kind::Lamp { 0.5 } else { 0.7 } * v;
                    if on != self.parts[k].on {
                        self.parts[k].on = on;
                        let what = if kind == Kind::Lamp { if on { "lamp on" } else { "lamp off" } } else if on { "motor energised" } else { "motor off" };
                        self.note(k, what.into());
                    }
                }
                Kind::PlcIn => {
                    let on = self.parts[k].u > 0.45 * v;
                    if on != self.parts[k].on {
                        self.parts[k].on = on;
                        self.note(k, format!("PLC input {}", if on { "1" } else { "0" }));
                    }
                }
                Kind::Breaker => {
                    let p = &self.parts[k];
                    if !p.trip && p.i.abs() > p.mag * p.i_n {
                        let msg = format!("tripped instantly at {:.1} A (magnetic, {:.0} × {:.1} A)", p.i.abs(), p.mag, p.i_n);
                        self.parts[k].trip = true;
                        self.dirty = true;
                        self.note(k, msg);
                        self.trip_gang(k);
                    }
                }
                Kind::Vfd | Kind::Servo => {
                    let pw = self.parts[k].u.abs() > 0.8 * v;
                    let com = if kind == Kind::Vfd { self.parts[k].pins[4] } else { self.parts[k].pins[5] };
                    let ins: Vec<usize> = if kind == Kind::Vfd { self.parts[k].pins[2..4].to_vec() } else { self.parts[k].pins[2..5].to_vec() };
                    let vc = self.volt[com];
                    let di: Vec<bool> = ins.iter().map(|&d| self.volt[d] - vc > 12.0).collect();
                    let p = &mut self.parts[k];
                    for (j, x) in di.iter().enumerate() {
                        p.di[j] = *x;
                    }
                    if !pw && p.ready {
                        p.ready = false;
                        let moving = p.speed.abs() > 1e-6 || p.vel.abs() > 1e-9;
                        if moving && p.fault.is_none() {
                            p.fault = Some("supply lost while running (undervoltage)".into());
                        }
                        self.dirty = true;
                        let msg = if self.parts[k].fault.is_some() { "fault: supply lost while running" } else { "not ready (no supply)" };
                        self.note(k, msg.into());
                    } else if pw && !p.ready && p.fault.is_none() {
                        p.ready = true;
                        self.dirty = true;
                        self.note(k, "ready".into());
                    }
                    let p = &mut self.parts[k];
                    if kind == Kind::Vfd {
                        p.target = if !p.ready { 0.0 } else if p.di[0] && !p.di[1] { p.set } else if p.di[1] && !p.di[0] { -p.set } else { 0.0 };
                    } else {
                        let en = p.ready && p.di[0];
                        if en != p.enabled {
                            p.enabled = en;
                            if en {
                                p.xref = p.x;
                                p.vref = 0.0;
                            }
                            self.note(k, if en { "enabled".into() } else { "disabled".into() });
                        }
                        let p = &mut self.parts[k];
                        if p.enabled {
                            if p.di[1] && !p.di[2] {
                                p.target = p.pos1;
                            } else if p.di[2] && !p.di[1] {
                                p.target = p.pos2;
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        let _ = gnd_v;
    }

    /// the next time something changes by itself (armature, timer, fuse, drive ramp); +inf if none
    pub fn next_event(&self) -> f64 {
        let mut te = f64::INFINITY;
        for p in &self.parts {
            if let Some((tt, _)) = p.pend_on {
                te = te.min(tt);
            }
            if let Some((tt, _)) = p.pend_timed {
                te = te.min(tt);
            }
            match p.kind {
                Kind::Fuse | Kind::Breaker | Kind::Ovl if !p.trip => {
                    let rate = p.i * p.i - p.i_n * p.i_n;
                    if rate > 0.0 {
                        te = te.min(self.t + (p.i2t - p.heat).max(0.0) / rate);
                    }
                }
                Kind::Vfd => {
                    let d = p.target - p.speed;
                    if d.abs() > 1e-12 {
                        let up = p.target.abs() > p.speed.abs() && p.target * p.speed >= 0.0;
                        let rate = if up { 1.0 / p.t_up } else { 1.0 / p.t_down };
                        // stop at zero when reversing, so the ramp time changes there
                        let end = if p.target * p.speed < 0.0 { p.speed.abs() } else { d.abs() };
                        te = te.min(self.t + end / rate);
                    }
                }
                Kind::Servo => {
                    if p.enabled && ((p.xref - p.target).abs() > 1e-12 || p.vref.abs() > 1e-12 || (p.x - p.xref).abs() > 1e-9) {
                        te = te.min(self.t + SERVO_DT);
                    }
                }
                _ => {}
            }
        }
        te
    }

    fn integrate(&mut self, dt: f64) {
        if dt <= 0.0 {
            return;
        }
        for k in 0..self.parts.len() {
            let p = &mut self.parts[k];
            match p.kind {
                Kind::Fuse | Kind::Breaker | Kind::Ovl if !p.trip => {
                    let rate = p.i * p.i - p.i_n * p.i_n;
                    if rate > 0.0 {
                        p.heat += rate * dt;
                    } else {
                        p.heat *= (-dt / 30.0).exp(); // cools with a 30 s time constant below the rated current
                    }
                }
                Kind::Motor => {
                    let tgt = if p.on { 1.0 } else { 0.0 };
                    let step = dt / p.t_run;
                    p.speed = if p.speed < tgt { (p.speed + step).min(tgt) } else { (p.speed - step).max(tgt) };
                }
                Kind::Vfd => {
                    let mut left = dt;
                    while left > 1e-15 && (p.target - p.speed).abs() > 1e-12 {
                        let toward_zero = p.target * p.speed < 0.0 || p.target.abs() < p.speed.abs();
                        let rate = if toward_zero { 1.0 / p.t_down } else { 1.0 / p.t_up };
                        let goal = if p.target * p.speed < 0.0 { 0.0 } else { p.target };
                        let need = (goal - p.speed).abs() / rate;
                        let h = need.min(left);
                        p.speed += (goal - p.speed).signum() * rate * h;
                        if h == need {
                            p.speed = goal;
                        }
                        left -= h;
                    }
                    // land exactly on the set speed (no 1e-16 left over from the ramp arithmetic)
                    if (p.target - p.speed).abs() <= 1e-12 {
                        p.speed = p.target;
                    }
                }
                _ => {}
            }
        }
    }

    /// servo axes: trapezoidal reference within vmax / amax, the axis follows with lag tau; 1 ms sub-steps
    fn servo_step(&mut self, k: usize, h: f64) {
        let p = &mut self.parts[k];
        if !p.enabled || p.fault.is_some() {
            p.vel = 0.0;
            return;
        }
        let d = p.target - p.xref;
        let stop = p.vref * p.vref / (2.0 * p.amax);
        let want_v = if d.abs() < 1e-12 && p.vref.abs() < 1e-12 { 0.0 } else if d.abs() <= stop + 1e-12 { 0.0 } else { d.signum() * p.vmax };
        let dv = (want_v - p.vref).clamp(-p.amax * h, p.amax * h);
        p.vref += dv;
        p.xref += p.vref * h;
        if (p.target - p.xref) * d <= 0.0 && p.vref.abs() <= p.amax * h * 1.5 {
            p.xref = p.target;
            p.vref = 0.0;
        }
        // first-order lag, solved exactly so a long idle step stays stable
        let x0 = p.x;
        p.x = p.xref + (p.x - p.xref) * (-h / p.tau).exp();
        p.vel = if h > 0.0 { (p.x - x0) / h } else { 0.0 };
    }

    fn fire(&mut self) -> Result<(), String> {
        let t = self.t;
        for k in 0..self.parts.len() {
            let kind = self.parts[k].kind;
            if let Some((tt, want)) = self.parts[k].pend_on {
                if tt <= t + 1e-12 {
                    let p = &mut self.parts[k];
                    p.pend_on = None;
                    p.on = want;
                    // timer relays: on-delay changes its timed contacts after `delay` from pull-in; off-delay after drop-out
                    match (p.timer, want) {
                        (1, true) => p.pend_timed = Some((t + p.delay, true)),
                        (1, false) => {
                            p.pend_timed = None;
                            p.timed = false;
                        }
                        (2, true) => {
                            p.pend_timed = None;
                            p.timed = true;
                        }
                        (2, false) => p.pend_timed = Some((t + p.delay, false)),
                        // latching (impulse) relay: every pull-in toggles the contacts, drop-out leaves them
                        (3, true) => p.timed = !p.timed,
                        (3, false) => {}
                        // flasher: contacts on at pull-in, then toggle every `delay` while energised
                        (4, true) => {
                            p.timed = true;
                            p.pend_timed = Some((t + p.delay, false));
                        }
                        (4, false) => {
                            p.pend_timed = None;
                            p.timed = false;
                        }
                        _ => p.timed = want,
                    }
                    self.dirty = true;
                    self.note(k, if want { "pulled in".into() } else { "dropped out".into() });
                }
            }
            if let Some((tt, want)) = self.parts[k].pend_timed {
                if tt <= t + 1e-12 {
                    self.parts[k].pend_timed = None;
                    self.parts[k].timed = want;
                    if self.parts[k].timer == 4 && self.parts[k].on {
                        let d = self.parts[k].delay;
                        self.parts[k].pend_timed = Some((t + d, !want));
                    }
                    self.dirty = true;
                    self.note(k, format!("timed contacts {}", if want { "switched" } else { "returned" }));
                }
            }
            if matches!(kind, Kind::Fuse | Kind::Breaker | Kind::Ovl) && !self.parts[k].trip {
                let p = &self.parts[k];
                let rate = p.i * p.i - p.i_n * p.i_n;
                if rate > 0.0 && p.heat >= p.i2t * (1.0 - 1e-9) {
                    let msg = match kind {
                        Kind::Fuse => format!("blown at {:.2} A (rated {:.2} A)", p.i.abs(), p.i_n),
                        Kind::Breaker => format!("tripped at {:.2} A (thermal, rated {:.2} A)", p.i.abs(), p.i_n),
                        _ => format!("overload tripped at {:.2} A (setting {:.2} A)", p.i.abs(), p.i_n),
                    };
                    self.parts[k].trip = true;
                    self.dirty = true;
                    self.note(k, msg);
                    self.trip_gang(k);
                }
            }
            if kind == Kind::Vfd {
                let p = &self.parts[k];
                let at = p.ready && (p.speed - p.target).abs() < 1e-9 && p.target.abs() > 1e-9;
                if at != p.at_speed {
                    self.parts[k].at_speed = at;
                    self.dirty = true;
                    let s = self.parts[k].speed;
                    self.note(k, if at { format!("at speed ({:.0} %)", s * 100.0) } else { "speed changing".into() });
                }
            }
            if kind == Kind::Servo {
                let p = &self.parts[k];
                let inp = p.enabled && (p.x - p.target).abs() <= p.tol && (p.xref - p.target).abs() < 1e-12;
                if inp != p.in_pos {
                    self.parts[k].in_pos = inp;
                    self.dirty = true;
                    let x = self.parts[k].x;
                    self.note(k, if inp { format!("in position {:.1} mm", x * 1000.0) } else { "moving".into() });
                }
                let p = &self.parts[k];
                if p.fault.is_none() && p.enabled && (p.xref - p.x).abs() > p.ef_max {
                    let msg = format!("fault: following error {:.1} mm over the limit {:.1} mm", (p.xref - p.x).abs() * 1000.0, p.ef_max * 1000.0);
                    let p = &mut self.parts[k];
                    p.fault = Some(msg.clone());
                    p.ready = false;
                    p.enabled = false;
                    self.dirty = true;
                    self.note(k, msg);
                }
            }
        }
        Ok(())
    }

    /// advance to time `t_end`, processing every event on the way at its exact time
    pub fn advance_to(&mut self, t_end: f64) -> Result<(), String> {
        if let Some(f) = &self.fault {
            return Err(f.clone());
        }
        let mut guard = 0usize;
        let mut same_t = 0usize;
        loop {
            guard += 1;
            if self.dirty {
                self.dirty = false;
                self.solve()?;
                self.settle();
                self.fire()?;
                same_t += 1;
                if same_t > 200 {
                    let m = format!("the electric circuit does not settle at t = {:.4} s (relays switching each other on and off)", self.t);
                    self.fault = Some(m.clone());
                    return Err(m);
                }
                continue;
            }
            if self.t >= t_end - 1e-12 {
                break;
            }
            let te = self.next_event().min(t_end);
            let h = te - self.t;
            // servo sub-steps
            let servos: Vec<usize> = (0..self.parts.len()).filter(|&k| self.parts[k].kind == Kind::Servo && self.parts[k].enabled).collect();
            if !servos.is_empty() && h > 0.0 {
                for &k in &servos {
                    self.servo_step(k, h);
                }
            }
            self.integrate(h);
            self.t = te;
            same_t = 0;
            self.fire()?;
            // a drive's own state changes its load: re-solve when any drive is moving
            if self.parts.iter().any(|p| (p.kind == Kind::Vfd && h > 0.0 && (p.speed - p.target).abs() > 1e-12) || (p.kind == Kind::Servo && p.enabled)) {
                self.dirty = true;
            }
            if guard > 5_000_000 {
                return Err("electric simulation made no progress".into());
            }
        }
        Ok(())
    }

    /// host input: a switch / pushbutton / sensor / PLC output / supply ("closed"), a reset, a VFD setpoint ("set"),
    /// a source voltage ("v", 0.8)
    pub fn set(&mut self, id: &str, key: &str, v: f64) -> Result<(), String> {
        let k = *self.by_id.get(id).ok_or_else(|| format!("no electric part {id}"))?;
        let p = &mut self.parts[k];
        match key {
            "closed" | "on" => {
                let c = v != 0.0;
                if c != p.closed {
                    p.closed = c;
                    self.dirty = true;
                }
            }
            "set" => {
                p.set = v.clamp(-1.0, 1.0);
                self.dirty = true;
            }
            "pos1" => {
                p.pos1 = v;
                self.dirty = true;
            }
            // 0.8: the mechanical load on a motor (its current ÷ rated current, from the pump it drives: designer/drives.ts);
            // the motor draws that share of its rated current, so breakers and overload relays see the pump's load
            "load" => {
                if p.kind == Kind::Motor {
                    if p.g0 == 0.0 {
                        p.g0 = p.g;
                    }
                    let g = p.g0 * v.clamp(0.05, 10.0);
                    if (g - p.g).abs() > 1e-12 * p.g0 {
                        p.g = g;
                        self.dirty = true;
                    }
                }
            }
            // 0.8: a resistance that changes during the run (a PT100 or a pressure transducer following the fluid side)
            "r" => {
                if p.kind == Kind::Res {
                    p.g = 1.0 / v.max(1e-6);
                    self.dirty = true;
                }
            }
            // 0.8: a source whose voltage the host sets during the run (a PLC analog output channel)
            "v" => {
                if matches!(p.kind, Kind::Src | Kind::PlcOut) && (p.v - v).abs() > 1e-9 {
                    p.v = v;
                    self.dirty = true;
                }
            }
            "reset" => {
                if matches!(p.kind, Kind::Fuse | Kind::Breaker | Kind::Ovl) {
                    p.trip = false;
                    p.heat = 0.0;
                }
                p.fault = None;
                self.dirty = true;
                self.note(k, "reset".into());
            }
            _ => return Err(format!("{id}: unknown input {key}")),
        }
        Ok(())
    }

    /// 0.8: a multi-pole breaker, fuse switch or overload relay opens all its poles when one trips
    fn trip_gang(&mut self, k: usize) {
        let g = self.parts[k].gang.clone();
        if g.is_empty() {
            return;
        }
        for j in 0..self.parts.len() {
            if j != k && self.parts[j].gang == g && !self.parts[j].trip && matches!(self.parts[j].kind, Kind::Fuse | Kind::Breaker | Kind::Ovl) {
                self.parts[j].trip = true;
                self.dirty = true;
                self.note(j, "tripped with its other poles".into());
            }
        }
    }

    pub fn part(&self, id: &str) -> Option<&Part> {
        self.by_id.get(id).map(|&k| &self.parts[k])
    }

    /// every part's state, for the host and the screen
    pub fn state_json(&self) -> String {
        let parts: Map<String, Value> = self
            .parts
            .iter()
            .map(|p| {
                let mut o = json!({"u": (p.u * 1e4).round() / 1e4, "i": (p.i * 1e6).round() / 1e6});
                let m = o.as_object_mut().unwrap();
                match p.kind {
                    Kind::Coil => {
                        m.insert("on".into(), json!(p.on));
                        if p.timer != 0 {
                            m.insert("timed".into(), json!(p.timed));
                        }
                    }
                    Kind::Lamp | Kind::PlcIn | Kind::Diode => {
                        m.insert("on".into(), json!(p.on));
                    }
                    Kind::Motor => {
                        m.insert("on".into(), json!(p.on));
                        m.insert("speed".into(), json!(p.speed));
                    }
                    Kind::Fuse | Kind::Breaker | Kind::Ovl => {
                        m.insert("trip".into(), json!(p.trip));
                        m.insert("heat".into(), json!(if p.i2t > 0.0 { p.heat / p.i2t } else { 0.0 }));
                    }
                    Kind::Contact => {
                        let k = self.by_id[&p.id];
                        m.insert("closed".into(), json!(self.contact_closed(k)));
                    }
                    Kind::Sw | Kind::Sensor3 | Kind::Src | Kind::PlcOut => {
                        m.insert("closed".into(), json!(p.closed));
                    }
                    Kind::Vfd => {
                        m.insert("speed".into(), json!(p.speed));
                        m.insert("ready".into(), json!(p.ready));
                        m.insert("atSpeed".into(), json!(p.at_speed));
                        m.insert("fault".into(), json!(p.fault));
                    }
                    Kind::Servo => {
                        m.insert("x".into(), json!(p.x));
                        m.insert("v".into(), json!(p.vel));
                        m.insert("ready".into(), json!(p.ready));
                        m.insert("enabled".into(), json!(p.enabled));
                        m.insert("inPos".into(), json!(p.in_pos));
                        m.insert("fault".into(), json!(p.fault));
                    }
                    Kind::Res => {}
                }
                (p.id.clone(), o)
            })
            .collect();
        let g0 = self.gnd.map(|g| self.volt[g]).unwrap_or(0.0); // node voltages against the reference node
        let volts: Vec<Value> = self.volt.iter().map(|v| json!(((v - g0) * 1e3).round() / 1e3)).collect();
        json!({"t": self.t, "v": volts, "next": if self.next_event().is_finite() { json!(self.next_event()) } else { Value::Null }, "solves": self.solves, "fault": self.fault, "parts": parts}).to_string()
    }

    /// the event log since the last call: [[t, part id, text], …]
    pub fn take_log(&mut self) -> String {
        let v: Vec<Value> = self.log.drain(..).map(|(t, id, m)| json!([t, id, m])).collect();
        Value::Array(v).to_string()
    }
}
