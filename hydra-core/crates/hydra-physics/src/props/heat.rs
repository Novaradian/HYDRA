//! Heat transfer of the hydraulic power unit.
//!   reservoir loss to ambient  Q = h · A · (T − T_amb)      (h surface heat transfer coefficient, A wetted surface)
//!   cooler (capacity curve)    Q = P(ΔT) · min(1, Q_oil / Q_rated),  ΔT = T_oil − T_coolant inlet
//!   oil temperature            m · c · dT/dt = losses + heater − cooler − reservoir loss

use super::lerp_table;

/// cooling power (W, positive = removed) from a capacity curve of rows (ΔT in K, power in W)
pub fn cooler_curve(t: &[(f64, f64)], dt: f64) -> f64 {
    if dt <= 0.0 {
        0.0
    } else {
        lerp_table(t, dt).max(0.0)
    }
}

/// reservoir surface loss coefficient (W/K)
pub fn tank_kamb(h: f64, area: f64) -> f64 {
    h.max(0.0) * area.max(0.0)
}

/// oil temperature after dt seconds with constant heat input q (W), loss coefficient k (W/K), heat capacity c (J/K)
/// (the exact solution of c dT/dt = q − k (T − Ta))
pub fn temp_after(t0: f64, ta: f64, q: f64, k: f64, c: f64, dt: f64) -> f64 {
    if k <= 0.0 {
        return t0 + q * dt / c;
    }
    let tinf = ta + q / k;
    tinf + (t0 - tinf) * (-k * dt / c).exp()
}
