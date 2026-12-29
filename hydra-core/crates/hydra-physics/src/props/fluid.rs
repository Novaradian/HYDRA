//! Hydraulic fluids: density versus temperature and pressure, viscosity versus temperature (Walther / ASTM D341 fitted
//! to the grade's ν40 and ν100; Vogel for water), liquid bulk modulus versus pressure and temperature, effective bulk
//! modulus with entrained air, vapour / air-release pressure for cavitation, specific heat.
//!
//! Plain-language summary of the laws (T in °C, p gauge in Pa):
//! * viscosity: log10(log10(ν + 0.7)) = A − B·log10(T + 273.15)      (ν in cSt; A, B from ν40 and ν100)
//! * density:   ρ(T, p) = ρ15 / (1 + α·(T − 15)) · (1 + p / K(T, p))  (α thermal expansion; water: Thiesen formula)
//! * liquid bulk modulus (tangent): K(T, p) = K0 · e^(−kT·(T − 40)) + K1 · p
//! * entrained air: ε(p) = x0 · (p_atm / p_abs)^(1/n)  air volume per oil volume at p (x0 = a / (1 − a) at p_atm, n = 1, isothermal bubbles)
//!   effective bulk modulus  Be = (1 + ε) / (1/K + ε / (n · p_abs))
//! * vapour / air-release pressure p_v (absolute): mineral oils and esters 0.063 bar (the 0.8 cavitation limit);
//!   water and water-glycol follow the water vapour pressure (Antoine).

use crate::laws::{BAR, PATM};

#[derive(Clone, Debug)]
pub struct Fluid {
    pub id: &'static str,
    pub name: &'static str,
    /// density at 15 °C, kg/m³
    pub rho15: f64,
    /// volumetric thermal expansion, 1/K
    pub alpha: f64,
    /// specific heat, J/(kg K)
    pub cp: f64,
    /// liquid tangent bulk modulus at 0 bar and 40 °C, Pa
    pub k0: f64,
    /// dK/dp (dimensionless)
    pub k1: f64,
    /// relative fall of K per kelvin
    pub kt: f64,
    /// ν at 40 °C and 100 °C, cSt
    pub nu40: f64,
    pub nu100: f64,
    /// water based (Vogel viscosity, Thiesen density, water vapour pressure ×`pv_f`)
    pub water: f64,
    /// air-release / vapour pressure of oils, Pa absolute
    pub pv_oil: f64,
}

/// the 0.8 cavitation limit, −0.95 bar gauge, as an absolute pressure
pub const PV_OIL: f64 = PATM - 0.95 * BAR;

pub const PRESETS: &[Fluid] = &[
    Fluid { id: "VG22", name: "ISO VG 22 mineral oil (HLP)", rho15: 860.0, alpha: 7.0e-4, cp: 1880.0, k0: 1.55e9, k1: 10.0, kt: 0.0059, nu40: 22.0, nu100: 4.3, water: 0.0, pv_oil: PV_OIL },
    Fluid { id: "VG32", name: "ISO VG 32 mineral oil (HLP)", rho15: 865.0, alpha: 7.0e-4, cp: 1880.0, k0: 1.57e9, k1: 10.0, kt: 0.0059, nu40: 32.0, nu100: 5.4, water: 0.0, pv_oil: PV_OIL },
    Fluid { id: "VG46", name: "ISO VG 46 mineral oil (HLP)", rho15: 870.0, alpha: 7.0e-4, cp: 1880.0, k0: 1.60e9, k1: 10.0, kt: 0.0059, nu40: 46.0, nu100: 6.8, water: 0.0, pv_oil: PV_OIL },
    Fluid { id: "VG68", name: "ISO VG 68 mineral oil (HLP)", rho15: 875.0, alpha: 7.0e-4, cp: 1880.0, k0: 1.62e9, k1: 10.0, kt: 0.0059, nu40: 68.0, nu100: 8.7, water: 0.0, pv_oil: PV_OIL },
    Fluid { id: "VG100", name: "ISO VG 100 mineral oil (HLP)", rho15: 880.0, alpha: 7.0e-4, cp: 1880.0, k0: 1.65e9, k1: 10.0, kt: 0.0059, nu40: 100.0, nu100: 11.2, water: 0.0, pv_oil: PV_OIL },
    Fluid { id: "HFC", name: "HFC water-glycol (ISO VG 46)", rho15: 1075.0, alpha: 6.3e-4, cp: 3300.0, k0: 3.4e9, k1: 8.0, kt: 0.0025, nu40: 46.0, nu100: 15.0, water: 0.9, pv_oil: PV_OIL },
    Fluid { id: "HFDU", name: "HFD-U synthetic ester (ISO VG 46)", rho15: 920.0, alpha: 7.5e-4, cp: 1950.0, k0: 1.9e9, k1: 10.0, kt: 0.005, nu40: 46.0, nu100: 9.5, water: 0.0, pv_oil: PV_OIL },
    Fluid { id: "HFDR", name: "HFD-R phosphate ester (ISO VG 46)", rho15: 1130.0, alpha: 7.5e-4, cp: 1600.0, k0: 2.3e9, k1: 10.0, kt: 0.005, nu40: 46.0, nu100: 5.3, water: 0.0, pv_oil: PV_OIL },
    Fluid { id: "WATER", name: "Water (HFA base)", rho15: 999.1, alpha: 2.1e-4, cp: 4180.0, k0: 2.2e9, k1: 7.0, kt: 0.0, nu40: 0.658, nu100: 0.294, water: 1.0, pv_oil: PV_OIL },
];

/// a preset by its id or its name (the app may send either); None for "Classic"
pub fn preset(id: &str) -> Option<&'static Fluid> {
    let norm = |s: &str| s.trim().to_uppercase().replace([' ', '-', '_', '(', ')'], "");
    let k = norm(id);
    if k.is_empty() || k.starts_with("CLASSIC") {
        return None;
    }
    PRESETS.iter().find(|f| f.id == k || norm(f.name) == k || k.starts_with(&norm(f.name)) || (f.id.starts_with("VG") && k.starts_with(&format!("ISO{}", f.id))) || k.starts_with(f.id) && !(f.id == "VG22" && k.starts_with("VG220")))
}

fn z(nu: f64) -> f64 {
    (nu + 0.7).log10().log10()
}

impl Fluid {
    /// Walther constants (A, B) from ν40 and ν100
    pub fn walther(&self) -> (f64, f64) {
        let (l40, l100) = (313.15f64.log10(), 373.15f64.log10());
        let b = (z(self.nu40) - z(self.nu100)) / (l100 - l40);
        (z(self.nu40) + b * l40, b)
    }
    /// kinematic viscosity, m²/s
    pub fn nu(&self, t: f64) -> f64 {
        if self.water >= 1.0 {
            // water: Vogel, μ = 2.414e-5 · 10^(247.8 / (T − 140)) Pa s
            let mu = 2.414e-5 * 10f64.powf(247.8 / (t + 273.15 - 140.0));
            return mu / self.rho(t, 0.0);
        }
        // oils, esters and water-glycol: Walther through ν40 / ν100
        let (a, b) = self.walther();
        let tk = (t + 273.15).max(200.0);
        let w = 10f64.powf(10f64.powf(a - b * tk.log10()));
        (w - 0.7).max(0.05) * 1e-6
    }
    /// density, kg/m³
    pub fn rho(&self, t: f64, p: f64) -> f64 {
        let r0 = if self.water >= 1.0 {
            // Thiesen
            1000.0 * (1.0 - (t + 288.9414) / (508929.2 * (t + 68.12963)) * (t - 3.9863) * (t - 3.9863))
        } else {
            self.rho15 / (1.0 + self.alpha * (t - 15.0))
        };
        r0 * (1.0 + p.max(0.0) / self.bulk(t, p))
    }
    /// liquid tangent bulk modulus, Pa
    pub fn bulk(&self, t: f64, p: f64) -> f64 {
        self.k0 * (-self.kt * (t - 40.0)).exp() + self.k1 * p.max(0.0)
    }
    /// vapour / air-release pressure, Pa absolute
    pub fn pvap(&self, t: f64) -> f64 {
        if self.water > 0.0 {
            let mmhg = 10f64.powf(8.07131 - 1730.63 / (233.426 + t.clamp(1.0, 100.0)));
            (mmhg * 133.322 * self.water).max(self.pv_oil.min(2000.0))
        } else {
            self.pv_oil
        }
    }
}

/// Effective bulk modulus of a liquid of bulk modulus `k` with entrained air `a` (volume share at atmospheric pressure,
/// 0 … 0.5) at gauge pressure `p`, air bubbles compressed with exponent `n`.
pub fn beta_eff(k: f64, a: f64, n: f64, p: f64) -> f64 {
    if a <= 0.0 {
        return k;
    }
    let pa = (p + PATM).max(0.02 * PATM);
    let x0 = a / (1.0 - a).max(0.5);
    let eps = x0 * (PATM / pa).powf(1.0 / n);
    (1.0 + eps) / (1.0 / k + eps / (n * pa))
}

/// The run's fluid: what the solver context needs, at the current oil temperature.
#[derive(Clone, Debug)]
pub struct FluidState {
    pub f: Option<&'static Fluid>,
    /// entrained air share at atmospheric (0 … 0.5); 0 = none
    pub air: f64,
    /// the 0.8 constant bulk modulus (Settings) used when no preset is chosen
    pub beta: f64,
    pub t: f64,
}

impl FluidState {
    /// true when the bulk modulus depends on pressure (a preset, or air)
    pub fn variable(&self) -> bool {
        self.f.is_some() || self.air > 0.0
    }
    pub fn beta_at(&self, p: f64) -> f64 {
        let k = match self.f {
            Some(f) => f.bulk(self.t, p),
            None => self.beta,
        };
        beta_eff(k, self.air, 1.0, p)
    }
    /// viscosity factor ν(T) / 46 cSt (the rating viscosity of the 0.8 part data)
    pub fn vf(&self) -> Option<f64> {
        self.f.map(|f| (f.nu(self.t) / 46e-6).clamp(0.01, 100.0))
    }
    pub fn rho(&self) -> Option<f64> {
        self.f.map(|f| f.rho(self.t, 0.0))
    }
    pub fn cp(&self) -> f64 {
        self.f.map(|f| f.cp).unwrap_or(1880.0)
    }
    /// cavitation limit, Pa gauge
    pub fn cav_p(&self) -> Option<f64> {
        self.f.map(|f| f.pvap(self.t) - PATM)
    }
}
