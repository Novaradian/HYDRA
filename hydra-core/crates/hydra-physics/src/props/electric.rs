//! Electric prime movers of pumps and their protection.
//! Induction motor (Kloss):  T / T_k = 2 / (s / s_k + s_k / s),  s = (n_s − n) / n_s slip
//!   rated torque T_n = P_n / ω_n,  breakdown torque T_k = k_bd · T_n,  s_k = s_n · (k_bd + √(k_bd² − 1))
//!   speed at load T (< T_k): s = s_k · (T_k/T − √((T_k/T)² − 1))
//!   current  I = I_n · √(i0² + (1 − i0²) · (s / s_n)²), at most the locked-rotor current k_lr · I_n (i0 no-load share)
//!   rated current  I_n = P_n / (√3 · U · η · cos φ)
//! Protection (the same curves as the electric simulation, crates/hydra-elec):
//!   miniature breaker B / C / D (IEC 60898): thermal I²t = 40 · I_r² (heat grows with I² − I_r²), magnetic at
//!   4 / 7.5 / 15 × I_r (instant)
//!   overload relay class 10 / 20 / 30 (IEC 60947-4-1): I²t = class · (7.2² − 1) · I_r², i.e. it trips in `class`
//!   seconds at 7.2 × I_r

use std::f64::consts::PI;

#[derive(Clone, Copy, Debug)]
pub struct Motor {
    /// rated power W, rated speed rpm, synchronous speed rpm
    pub p: f64,
    pub n: f64,
    pub ns: f64,
    pub kbd: f64,
    pub kst: f64,
    pub klr: f64,
    pub i0: f64,
    pub i_n: f64,
}

/// synchronous speed (rpm) for a rated speed: the next 50 Hz pole speed above it (60 Hz when n is near 3600 / 1800 …)
pub fn sync_speed(n: f64) -> f64 {
    for ns in [3000.0, 1500.0, 1000.0, 750.0, 600.0, 500.0] {
        if n < ns && n > 0.85 * ns {
            return ns;
        }
    }
    for ns in [3600.0, 1800.0, 1200.0, 900.0] {
        if n < ns && n > 0.85 * ns {
            return ns;
        }
    }
    n * 1.04
}

pub fn rated_current(p: f64, u: f64, eta: f64, pf: f64) -> f64 {
    p / (3f64.sqrt() * u.max(1.0) * eta.clamp(0.1, 1.0) * pf.clamp(0.1, 1.0))
}

impl Motor {
    pub fn tn(&self) -> f64 {
        self.p / (self.n * 2.0 * PI / 60.0).max(1e-9)
    }
    pub fn sn(&self) -> f64 {
        ((self.ns - self.n) / self.ns).max(1e-4)
    }
    pub fn sk(&self) -> f64 {
        let k = self.kbd.max(1.0001);
        self.sn() * (k + (k * k - 1.0).sqrt())
    }
    pub fn tk(&self) -> f64 {
        self.kbd * self.tn()
    }
    /// slip for load torque t, None above the breakdown torque (the motor stalls)
    pub fn slip(&self, t: f64) -> Option<f64> {
        let tk = self.tk();
        if t <= 0.0 {
            return Some(0.0);
        }
        if t >= tk {
            return None;
        }
        let r = tk / t;
        Some(self.sk() * (r - (r * r - 1.0).sqrt()))
    }
    /// shaft speed (rpm) at load torque t, None when it stalls
    pub fn speed(&self, t: f64) -> Option<f64> {
        self.slip(t).map(|s| self.ns * (1.0 - s))
    }
    pub fn current(&self, s: f64) -> f64 {
        let r = s / self.sn();
        (self.i_n * (self.i0 * self.i0 + (1.0 - self.i0 * self.i0) * r * r).sqrt()).min(self.klr * self.i_n)
    }
    /// torque from the Kloss curve at slip s
    pub fn torque_at(&self, s: f64) -> f64 {
        let sk = self.sk();
        if s <= 0.0 {
            return 0.0;
        }
        2.0 * self.tk() / (s / sk + sk / s)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Prot {
    None,
    Mcb(f64),
    Ovl(f64),
}

/// protective device from the app's text ("MCB C", "Overload class 10" …)
pub fn prot(kind: &str) -> Prot {
    let k = kind.to_uppercase();
    if k.starts_with("MCB") || k.starts_with("BREAKER") {
        let mag = if k.ends_with('B') { 4.0 } else if k.ends_with('D') { 15.0 } else { 7.5 };
        Prot::Mcb(mag)
    } else if k.contains("CLASS") || k.starts_with("OVERLOAD") {
        let c: f64 = k.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty()).last().and_then(|s| s.parse().ok()).unwrap_or(10.0);
        Prot::Ovl(c)
    } else {
        Prot::None
    }
}

impl Prot {
    /// I²t budget (A²s) for rated current ir
    pub fn i2t(&self, ir: f64) -> f64 {
        match self {
            Prot::Mcb(_) => 40.0 * ir * ir,
            Prot::Ovl(c) => c * (7.2 * 7.2 - 1.0) * ir * ir,
            Prot::None => f64::INFINITY,
        }
    }
    /// trip time (s) at a steady current i, cold device; 0 = instant (magnetic), inf = never
    pub fn trip_time(&self, i: f64, ir: f64) -> f64 {
        if let Prot::Mcb(m) = self {
            if i > m * ir {
                return 0.0;
            }
        }
        let rate = i * i - ir * ir;
        if rate <= 0.0 || *self == Prot::None {
            f64::INFINITY
        } else {
            self.i2t(ir) / rate
        }
    }
}
