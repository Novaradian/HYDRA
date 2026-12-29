//! PLC link: a Structured Text program runs inside the engine; every scan is a timed event (see below).

use crate::*;

// ------------------------------------------------------------------ PLC ----
// A Structured Text program runs inside the engine. Every scan is a timed event: the solver stops exactly at the
// scan time, the inputs are read from the circuit at that instant, the program runs once with its clock at that
// time, and the outputs are written at the same instant (a solenoid output then starts the valve's response time).

#[derive(serde::Deserialize, Clone, Debug)]
pub struct PlcIn {
    pub key: Option<String>,
    pub field: Option<String>,
    pub node: Option<usize>,
}
#[derive(serde::Deserialize, Clone, Debug)]
pub struct PlcOut {
    pub key: String,
    pub sol: Option<String>,
    pub live: Option<String>,
}
#[derive(serde::Deserialize, Clone, Debug)]
pub struct PlcIo {
    pub var: String,
    #[serde(rename = "in")]
    pub input: Option<PlcIn>,
    pub out: Option<PlcOut>,
}
#[derive(serde::Deserialize, Clone, Debug)]
pub struct PlcSpec {
    pub src: String,
    #[serde(default = "def_scan")]
    pub scan: f64,
    #[serde(default)]
    pub io: Vec<PlcIo>,
}
pub(crate) fn def_scan() -> f64 {
    0.01
}

pub struct PlcRun {
    pub vm: hydra_plc::Vm,
    pub scan: f64,
    pub t0: f64,
    pub k: u64,
    pub(crate) io: Vec<PlcIo>,
    pub log: Vec<String>,
    pub(crate) last_out: HashMap<String, String>,
}
impl PlcRun {
    pub fn next(&self) -> f64 {
        self.t0 + self.k as f64 * self.scan
    }
}

impl Engine {
    /// load a Structured Text program; returns compile errors (with line numbers)
    pub fn set_plc(&mut self, js: &str) -> Result<(), String> {
        let spec: PlcSpec = serde_json::from_str(js).map_err(|e| format!("plc: {e}"))?;
        if !(spec.scan > 0.0005 && spec.scan <= 10.0) {
            return Err("plc: scan time must be between 0.5 ms and 10 s".into());
        }
        let vm = hydra_plc::compile(&spec.src).map_err(|e| e.join("\n"))?;
        for b in &spec.io {
            if vm.find(&b.var).is_none() {
                return Err(format!("plc: the program has no variable {}", b.var));
            }
            if let Some(o) = &b.out {
                if self.find(&o.key).is_none() {
                    return Err(format!("plc: output {} is wired to a part that is not in the circuit ({})", b.var, o.key));
                }
            }
            if let Some(PlcIn { key: Some(k), .. }) = &b.input {
                if self.find(k).is_none() {
                    return Err(format!("plc: input {} reads a part that is not in the circuit ({})", b.var, k));
                }
            }
        }
        self.plc = Some(PlcRun { vm, scan: spec.scan, t0: self.t, k: 0, io: spec.io, log: vec![], last_out: HashMap::new() });
        Ok(())
    }
    pub fn clear_plc(&mut self) {
        if let Some(p) = self.plc.take() {
            for b in &p.io {
                if let Some(PlcOut { key, sol: Some(_), .. }) = &b.out {
                    let _ = self.set_sol(key, false, false, false);
                }
            }
        }
    }
    pub fn plc_set(&mut self, name: &str, v: hydra_plc::V) -> Result<(), String> {
        self.plc.as_mut().ok_or("no PLC program")?.vm.set(name, v)
    }
    pub fn plc_get(&self, name: &str) -> Option<hydra_plc::V> {
        self.plc.as_ref()?.vm.get(name)
    }
    pub fn plc_state(&self) -> Value {
        match &self.plc {
            None => Value::Null,
            Some(p) => {
                let vars: Value = serde_json::from_str(&p.vm.vars_json()).unwrap_or(Value::Null);
                let paused = p.vm.paused().map(|(name, line, t)| json!({"pou": name, "line": line, "t": t}));
                json!({"scans": p.vm.scans, "scan": p.scan, "fault": p.vm.fault, "vars": vars, "log": p.log, "paused": paused})
            }
        }
    }

    /// true while a PLC scan is stopped at a breakpoint; the solver waits at that scan's time
    pub fn plc_paused(&self) -> bool {
        self.plc.as_ref().is_some_and(|p| p.vm.paused().is_some())
    }
    /// stop the PLC before any statement on these source lines (empty list: no breakpoints)
    pub fn plc_breakpoints(&mut self, lines: &[usize]) -> Result<(), String> {
        self.plc.as_mut().ok_or("no PLC program")?.vm.set_breakpoints(lines);
        Ok(())
    }
    /// go on from a breakpoint: finish the scan (writing its outputs at the scan's time) or stop at the next breakpoint
    pub fn plc_resume(&mut self) -> Result<(), String> {
        let Some(mut p) = self.plc.take() else { return Err("no PLC program".into()) };
        let Some((_, _, t_scan)) = p.vm.paused() else {
            self.plc = Some(p);
            return Ok(());
        };
        match p.vm.resume() {
            Err(e) => {
                p.log.push(format!("{t_scan:.4} fault {e}"));
                if !self.warns.contains(&e) {
                    self.warns.push(e);
                }
                self.plc = Some(p);
                Ok(())
            }
            Ok(false) => {
                let (name, line, _) = p.vm.paused().unwrap();
                p.log.push(format!("{t_scan:.4} paused at line {line} ({name})"));
                self.plc = Some(p);
                Ok(())
            }
            Ok(true) => {
                p.k += 1;
                if self.plc_write(p, t_scan) {
                    self.discrete(None);
                    self.note_event();
                    self.restart()?;
                }
                Ok(())
            }
        }
    }

    pub(crate) fn plc_next(&self) -> f64 {
        match &self.plc {
            Some(p) if p.vm.fault.is_none() && p.vm.paused().is_none() => p.next(),
            _ => f64::INFINITY,
        }
    }

    /// run every scan that is due now; true when an output changed something in the circuit
    pub(crate) fn plc_due(&mut self) -> Result<bool, String> {
        let mut changed = false;
        let mut guard = 0;
        while self.plc_next() <= self.t + 1e-12 {
            guard += 1;
            if guard > 1000 {
                break;
            }
            let mut p = self.plc.take().unwrap();
            let t_scan = p.next();
            // inputs at this instant
            for b in &p.io {
                let Some(i) = &b.input else { continue };
                let v = if let Some(nn) = i.node {
                    self.y.get(nn).map(|x| hydra_plc::V::R(x / BAR))
                } else if let (Some(k), Some(f)) = (&i.key, &i.field) {
                    let st = self.el_state(k);
                    match st.get(f.as_str()) {
                        Some(Value::Bool(x)) => Some(hydra_plc::V::B(*x)),
                        Some(Value::Number(x)) => Some(hydra_plc::V::R(x.as_f64().unwrap_or(0.0))),
                        _ => None,
                    }
                } else {
                    None
                };
                if let Some(v) = v {
                    let ty = p.vm.find(&b.var).map(|x| x.ty);
                    let v = match (ty, v) {
                        (Some(hydra_plc::Scal::Bool), hydra_plc::V::R(x)) => hydra_plc::V::B(x != 0.0),
                        (_, v) => v,
                    };
                    let _ = p.vm.set(&b.var, v);
                }
            }
            let r = p.vm.scan_at(t_scan);
            if r.is_ok() {
                if let Some((name, line, _)) = p.vm.paused() {
                    p.log.push(format!("{t_scan:.4} paused at line {line} ({name})"));
                    self.plc = Some(p);
                    break;
                }
            }
            p.k += 1;
            if let Err(e) = r {
                p.log.push(format!("{t_scan:.4} fault {e}"));
                if !self.warns.contains(&e) {
                    self.warns.push(e);
                }
                self.plc = Some(p);
                break;
            }
            if self.plc_write(p, t_scan) {
                changed = true;
            }
        }
        if changed {
            self.discrete(None);
        }
        Ok(changed)
    }

    /// write the outputs of the scan that just finished at `t_scan`; true when something in the circuit changed
    pub(crate) fn plc_write(&mut self, mut p: PlcRun, t_scan: f64) -> bool {
        let mut changed = false;
        // outputs at the same instant: solenoid sides per valve, then live values
        let mut sols: HashMap<String, (bool, bool)> = HashMap::new();
        let mut lives: Vec<(String, String, f64)> = vec![];
        for b in &p.io {
            let Some(o) = &b.out else { continue };
            let v = p.vm.get(&b.var).unwrap_or(hydra_plc::V::B(false));
            if let Some(side) = &o.sol {
                let e = sols.entry(o.key.clone()).or_insert((false, false));
                match side.as_str() {
                    "b" => e.1 |= v.b(),
                    _ => e.0 |= v.b(),
                }
            }
            if let Some(l) = &o.live {
                lives.push((o.key.clone(), l.clone(), v.f()));
            }
            let s = v.to_json();
            if p.last_out.get(&b.var) != Some(&s) {
                if p.k > 1 || s != "false" {
                    p.log.push(format!("{t_scan:.4} {} = {s}", b.var));
                }
                p.last_out.insert(b.var.clone(), s);
            }
        }
        self.plc = Some(p);
        for (key, (a, b)) in sols {
            let Some(k) = self.find(&key) else { continue };
            if let Some(c) = &self.m.els[k].dcv {
                let mut s = c.st.borrow_mut();
                if !s.sol_on || s.sol_a != a || s.sol_b != b {
                    s.sol_on = true;
                    s.sol_a = a;
                    s.sol_b = b;
                    changed = true;
                }
            }
        }
        for (key, name, v) in lives {
            if self.get_live(&key, &name) != Some(v) {
                let Some(k) = self.find(&key) else { continue };
                if let Some(l) = self.m.els[k].live.iter().find(|l| l.name == name) {
                    l.cell.set(v);
                    changed = true;
                }
            }
        }
        changed
    }

    pub(crate) fn el_state(&self, key: &str) -> Value {
        let Some(k) = self.find(key) else { return Value::Null };
        let m = &self.m;
        let n = m.n;
        let ctx = m.ctx.borrow();
        let pv = Pv(&self.y[..n]);
        let e = &m.els[k];
        let xs = &self.y[n + m.off[k]..n + m.off[k] + e.ns];
        e.state.as_ref().map(|f| f(&ctx, &pv, xs)).unwrap_or(Value::Null)
    }
}
