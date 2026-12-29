//! Flow laws and constants (same values as HYDRA v0.8.0).

pub const BAR: f64 = 1e5;
pub const PATM: f64 = 101325.0;
pub const RT: f64 = 287.05 * 293.15;
pub const KAP: f64 = 1.2;
pub const RHO0: f64 = 1.185;
pub const G: f64 = 9.81;
pub const B_CRIT: f64 = 0.3;

/// φ at the ISO 6358 rating point (6 bar → 5 bar gauge)
pub fn phi_n() -> f64 {
    let x = (6.013 / 7.013 - B_CRIT) / (1.0 - B_CRIT);
    (1.0 - x * x).sqrt()
}

pub fn clamp01(x: f64) -> f64 {
    if x < 0.0 {
        0.0
    } else if x > 1.0 {
        1.0
    } else {
        x
    }
}

/// Square root with a linear (laminar) part below the transition pressure `dpt`.
pub fn sqrt_reg(x: f64, dpt: f64) -> f64 {
    if x >= dpt {
        x.sqrt()
    } else {
        x / dpt.sqrt()
    }
}

/// Hydraulic orifice, K = q/√Δp.
pub fn orifice(k: f64, dp: f64, dpt: f64) -> f64 {
    if dp >= 0.0 {
        k * sqrt_reg(dp, dpt)
    } else {
        -k * sqrt_reg(-dp, dpt)
    }
}

pub fn phi(r: f64) -> f64 {
    if r <= B_CRIT {
        return 1.0;
    }
    if r >= 0.999 {
        let x = (0.999 - B_CRIT) / (1.0 - B_CRIT);
        let p9 = (1.0 - x * x).sqrt();
        return p9 * (1.0 - r) / 0.001;
    }
    let x = (r - B_CRIT) / (1.0 - B_CRIT);
    (1.0 - x * x).sqrt()
}

/// Pneumatic mass flow 1 → 2 through sonic conductance C (ISO 6358).
pub fn sonic(c: f64, p1: f64, p2: f64) -> f64 {
    let a = p1 + PATM;
    let b = p2 + PATM;
    if a >= b {
        RHO0 * c * a * phi(b / a.max(1.0))
    } else {
        -RHO0 * c * b * phi(a / b.max(1.0))
    }
}

/// Qn (normal m³/s at 6 bar, Δp 1 bar) → sonic conductance C.
pub fn c_of_qn(qn: f64) -> f64 {
    qn / (7.013e5 * phi_n())
}

/// A restriction from a rated point: hydraulic q at Δp (K = q/√Δp), pneumatic Qn (sonic conductance).
#[derive(Clone, Copy, Debug)]
pub struct Restr {
    pub hyd: bool,
    pub k: f64,
    /// 0.8: ISO 6358 critical pressure ratio of a pneumatic restriction (B_CRIT unless the part sets it)
    pub b: f64,
}

impl Restr {
    pub fn new(q: f64, dp: f64, hyd: bool) -> Restr {
        if hyd {
            Restr { hyd, k: q / dp.max(1e3).sqrt(), b: B_CRIT }
        } else {
            Restr { hyd, k: c_of_qn(q), b: B_CRIT }
        }
    }
    /// 0.8: a hydraulic restriction from its constant K = q/√Δp (orifice: Cd · A · √(2/ρ))
    pub fn from_k(k: f64, hyd: bool) -> Restr {
        Restr { hyd, k, b: B_CRIT }
    }
    /// flow a → b with opening `o`
    #[inline]
    pub fn q(&self, dpt: f64, pa: f64, pb: f64, o: f64) -> f64 {
        if self.hyd {
            orifice(self.k * o, pa - pb, dpt)
        } else if o <= 0.0 {
            0.0
        } else if self.b == B_CRIT {
            sonic(self.k * o, pa, pb)
        } else {
            crate::props::gas::sonic_b(self.k * o, self.b, pa, pb)
        }
    }
}
