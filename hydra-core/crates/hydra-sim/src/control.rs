//! Control from the app: valve clicks, PLC / electric solenoids, shut-off taps and live values.

use crate::*;

impl Engine {
    // ----- control from the app -----
    pub(crate) fn find(&self, key: &str) -> Option<usize> {
        self.m.els.iter().position(|e| e.key == key)
    }

    pub fn command(&mut self, key: &str, pos: i64) -> bool {
        let Some(k) = self.find(key) else { return false };
        let Some(c) = &self.m.els[k].dcv else { return false };
        c.command(pos, self.t);
        let _ = self.start();
        true
    }

    pub fn set_sol(&mut self, key: &str, on: bool, a: bool, b: bool) -> bool {
        let Some(k) = self.find(key) else { return false };
        let Some(c) = &self.m.els[k].dcv else { return false };
        {
            let mut s = c.st.borrow_mut();
            s.sol_on = on;
            s.sol_a = a;
            s.sol_b = b;
        }
        if self.discrete(None) {
            let _ = self.start();
        }
        true
    }

    pub fn toggle(&mut self, key: &str) -> bool {
        let Some(k) = self.find(key) else { return false };
        let Some(t) = &self.m.els[k].toggle else { return false };
        t.set(!t.get());
        let _ = self.start();
        true
    }

    pub fn set_live(&mut self, key: &str, name: &str, v: f64) -> bool {
        let Some(k) = self.find(key) else { return false };
        let e = &self.m.els[k];
        let Some(l) = e.live.iter().find(|l| l.name == name) else { return false };
        l.cell.set(v);
        if name == "cmd" {
            if let Some(c) = &e.dcv {
                let sd = if v < -0.01 { 0 } else if v > 0.01 { c.n as i64 - 1 } else { c.rest as i64 };
                c.command(sd, self.t);
            }
        }
        let _ = self.start();
        true
    }

    pub fn get_live(&self, key: &str, name: &str) -> Option<f64> {
        let k = self.find(key)?;
        self.m.els[k].live.iter().find(|l| l.name == name).map(|l| l.cell.get())
    }
}
