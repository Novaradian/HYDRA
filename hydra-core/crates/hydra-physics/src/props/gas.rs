//! Gas laws for pneumatic chambers and gas accumulators.
//!   polytropic change  p · V^n = const   (n = 1 isothermal, 1.4 adiabatic air)
//!   chamber capacitance  dm/dp = V / (n · R · T)
//!   ISO 6358 flow: mass flow = ρ0 · C · p1 · φ(p2/p1, b),  φ = √(1 − ((r − b)/(1 − b))²) above the critical ratio b
//!   accumulator usable volume between p1 and p2 (precharge p0, size V0, absolute pressures):
//!     ΔV = V0 · ((p0/p1)^(1/n) − (p0/p2)^(1/n))

use crate::laws::{PATM, RHO0};

pub const R_AIR: f64 = 287.05;

/// end pressure (absolute) of a polytropic compression from (p0, v0) to v1
pub fn poly_end(p0: f64, v0: f64, v1: f64, n: f64) -> f64 {
    p0 * (v0 / v1).powf(n)
}

pub fn phi_b(r: f64, b: f64) -> f64 {
    if r <= b {
        return 1.0;
    }
    if r >= 0.999 {
        let x = (0.999 - b) / (1.0 - b);
        let p9 = (1.0 - x * x).max(0.0).sqrt();
        return p9 * (1.0 - r) / 0.001;
    }
    let x = (r - b) / (1.0 - b);
    (1.0 - x * x).max(0.0).sqrt()
}

/// ISO 6358 mass flow 1 → 2 (gauge pressures), sonic conductance c (m³/(s Pa)), critical pressure ratio b
pub fn sonic_b(c: f64, b: f64, p1: f64, p2: f64) -> f64 {
    let a = p1 + PATM;
    let bb = p2 + PATM;
    if a >= bb {
        RHO0 * c * a * phi_b(bb / a.max(1.0), b)
    } else {
        -RHO0 * c * bb * phi_b(a / bb.max(1.0), b)
    }
}

/// sonic conductance from the nominal flow Qn (6 → 5 bar) for a critical ratio b
pub fn c_of_qn_b(qn: f64, b: f64) -> f64 {
    qn / (7.013e5 * phi_b(6.013 / 7.013, b))
}

pub fn accu_usable(v0: f64, p0: f64, p1: f64, p2: f64, n: f64) -> f64 {
    if p1 < p0 {
        return v0 * (1.0 - (p0 / p2).powf(1.0 / n)).max(0.0);
    }
    v0 * ((p0 / p1).powf(1.0 / n) - (p0 / p2).powf(1.0 / n)).max(0.0)
}

/// exponent from the app's choice text ("Isothermal", "Adiabatic", "Polytropic") and the given n
pub fn exponent(kind: &str, n: f64) -> f64 {
    let k = kind.to_lowercase();
    if k.starts_with("iso") {
        1.0
    } else if k.starts_with("adia") {
        1.4
    } else if n > 0.5 {
        n
    } else {
        1.2
    }
}
