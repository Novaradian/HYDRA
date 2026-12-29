//! Pump and hydraulic motor performance (Automation Studio style curves).
//!
//! Volumetric efficiency ηv(Δp) and hydro-mechanical efficiency ηhm(Δp) are given as curves measured at the rated
//! speed n_r and the rating viscosity (46 cSt). Leakage is laminar, so it depends on pressure and viscosity but not on
//! speed: the leak the curve shows at n_r is the leak at any speed.
//!   leak               Q_L(Δp) = (1 − ηv(Δp)) · Vg · n_r / vf        (or a leakage coefficient: Q_L = k_L · Δp / vf)
//!   pump delivery      Q = Vg · n − Q_L                                (never below zero)
//!   pump shaft torque  T = Vg · Δp / (2π · ηhm(Δp))
//!   pump input power   P = T · ω
//!   motor intake       Q = Vg · n + Q_L
//!   motor torque       T = Vg · Δp · ηhm(Δp) / 2π                     (breakaway with the starting efficiency)
//! Vg is per revolution (m³), n in rev/s, ω = 2π n, vf = ν / 46 cSt.

use super::lerp_table;
use std::f64::consts::PI;

#[derive(Clone, Debug, Default)]
pub struct Perf {
    /// ηv versus Δp (0 … 1), at the rated speed
    pub ev: Option<Vec<(f64, f64)>>,
    /// ηhm versus Δp (0 … 1)
    pub em: Option<Vec<(f64, f64)>>,
    /// rated speed of the curves, rev/s
    pub nr: f64,
    /// laminar leakage coefficient, m³/(s Pa) (replaces the ηv curve when set)
    pub kl: f64,
    /// constant efficiencies used where no curve is given (0 … 1)
    pub ev0: f64,
    pub em0: f64,
}

impl Perf {
    pub fn eta_v_rated(&self, dp: f64) -> f64 {
        self.ev.as_ref().map(|t| lerp_table(t, dp.max(0.0))).unwrap_or(self.ev0).clamp(0.01, 1.0)
    }
    pub fn eta_hm(&self, dp: f64) -> f64 {
        self.em.as_ref().map(|t| lerp_table(t, dp.max(0.0))).unwrap_or(self.em0).clamp(0.01, 1.0)
    }
    /// leakage at Δp (m³/s) for a machine of displacement vg (m³/rev)
    pub fn leak(&self, vg: f64, dp: f64, vf: f64) -> f64 {
        let dp = dp.max(0.0);
        if self.kl > 0.0 {
            self.kl * dp / vf
        } else {
            (1.0 - self.eta_v_rated(dp)) * vg * self.nr / vf
        }
    }
}

/// pump shaft torque (N·m) for displacement vg (m³/rev) at Δp with hydro-mechanical efficiency ηhm
pub fn pump_torque(vg: f64, dp: f64, ehm: f64) -> f64 {
    vg * dp.max(0.0) / (2.0 * PI * ehm.max(0.01))
}

/// hydraulic motor output torque (N·m)
pub fn motor_torque(vg: f64, dp: f64, ehm: f64) -> f64 {
    vg * dp * ehm / (2.0 * PI)
}
