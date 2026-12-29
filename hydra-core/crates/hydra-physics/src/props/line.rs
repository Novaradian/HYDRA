//! Pipes and hoses: Darcy–Weisbach pressure drop with the laminar friction factor 64/Re below Re 2000, Haaland's
//! explicit turbulent factor above Re 4000 (a smooth blend between), and line capacitance from the fluid's bulk
//! modulus plus the elasticity of the wall.
//!   Δp = f · (L / D) · ρ · v² / 2          v = Q / (π D² / 4),  Re = v D / ν
//!   laminar  f = 64 / Re
//!   Haaland  1/√f = −1.8 · log10((ε/D / 3.7)^1.11 + 6.9 / Re)
//!   Colebrook 1/√f = −2 · log10(ε/D / 3.7 + 2.51 / (Re √f))          (iterated; used to check Haaland)
//!   line capacitance  C = V · (1/Be + 1/K_wall),  V = π D² L / 4
//! K_wall is the wall's effective bulk modulus: E · s / D for a tube (s wall thickness), the measured volumetric
//! expansion for a hose.

use super::smooth;
use std::f64::consts::PI;

pub fn f_laminar(re: f64) -> f64 {
    64.0 / re.max(1e-9)
}

pub fn f_haaland(re: f64, rel: f64) -> f64 {
    let x = -1.8 * ((rel / 3.7).powf(1.11) + 6.9 / re.max(1.0)).log10();
    1.0 / (x * x)
}

pub fn f_colebrook(re: f64, rel: f64) -> f64 {
    let mut f = f_haaland(re, rel);
    for _ in 0..50 {
        let x = -2.0 * (rel / 3.7 + 2.51 / (re * f.sqrt())).log10();
        let nf = 1.0 / (x * x);
        if (nf - f).abs() < 1e-14 {
            return nf;
        }
        f = nf;
    }
    f
}

/// friction factor at any Re (laminar below 2000, Haaland above 4000, blended between)
pub fn f_any(re: f64, rel: f64) -> f64 {
    let re = re.abs();
    if re <= 2000.0 {
        return f_laminar(re);
    }
    let w = smooth((re - 2000.0) / 2000.0);
    (1.0 - w) * f_laminar(re) + w * f_haaland(re, rel)
}

#[derive(Clone, Copy, Debug)]
pub struct Pipe {
    pub l: f64,
    pub d: f64,
    pub eps: f64,
    /// wall effective bulk modulus, Pa (0 = rigid)
    pub kw: f64,
}

impl Pipe {
    pub fn area(&self) -> f64 {
        PI * self.d * self.d / 4.0
    }
    pub fn volume(&self) -> f64 {
        self.area() * self.l
    }
    pub fn re(&self, q: f64, nu: f64) -> f64 {
        q.abs() / self.area() * self.d / nu
    }
    /// pressure drop (signed, in the direction of q)
    pub fn dp(&self, q: f64, nu: f64, rho: f64) -> f64 {
        let v = q / self.area();
        let re = (v * self.d / nu).abs();
        let f = f_any(re, self.eps / self.d);
        f * self.l / self.d * rho * 0.5 * v * v.abs()
    }
    /// flow (signed) for a pressure drop dp: Δp(Q) is increasing, solved by Newton with bisection
    pub fn q(&self, dp: f64, nu: f64, rho: f64) -> f64 {
        if dp == 0.0 {
            return 0.0;
        }
        let s = dp.signum();
        let dp = dp.abs();
        // laminar guess (Hagen–Poiseuille), then bracket
        let mu = nu * rho;
        let mut q = PI * self.d.powi(4) * dp / (128.0 * mu * self.l);
        let (mut lo, mut hi) = (0.0, q.max(1e-12));
        while self.dp(hi, nu, rho) < dp {
            lo = hi;
            hi *= 2.0;
        }
        q = q.min(hi);
        for _ in 0..60 {
            let g = self.dp(q, nu, rho) - dp;
            if g.abs() <= 1e-10 * dp {
                break;
            }
            if g > 0.0 {
                hi = q
            } else {
                lo = q
            }
            let h = (q * 1e-6).max(1e-15);
            let dg = (self.dp(q + h, nu, rho) - self.dp(q, nu, rho)) / h;
            let mut nq = if dg > 0.0 { q - g / dg } else { 0.5 * (lo + hi) };
            if !(nq > lo && nq < hi) {
                nq = 0.5 * (lo + hi);
            }
            if (nq - q).abs() <= 1e-15 * q.abs().max(1e-12) {
                q = nq;
                break;
            }
            q = nq;
        }
        s * q
    }
    /// capacitance of the line (m³/Pa) at fluid bulk modulus be
    pub fn cap(&self, be: f64) -> f64 {
        self.volume() * (1.0 / be + if self.kw > 0.0 { 1.0 / self.kw } else { 0.0 })
    }
}

/// wall effective bulk modulus (Pa) of the line materials offered in the app
pub fn wall_modulus(mat: &str) -> Option<f64> {
    let m = mat.to_lowercase();
    Some(if m.starts_with("steel") {
        2.1e11 * 0.1 // E · s / D with s / D = 0.1
    } else if m.starts_with("stainless") {
        1.93e11 * 0.1
    } else if m.starts_with("copper") {
        1.1e11 * 0.1
    } else if m.contains("1sn") || m.contains("1st") {
        3.5e8
    } else if m.contains("2sn") || m.contains("2st") {
        6.0e8
    } else if m.contains("4sp") {
        1.2e9
    } else if m.contains("4sh") {
        1.6e9
    } else if m.contains("thermoplastic") || m.contains("r7") {
        2.5e8
    } else if m.contains("polyurethane") || m.contains("pu ") || m.starts_with("pu") {
        4.0e7
    } else {
        return None;
    })
}

/// recommended inner diameter (m) for flow q at the guideline velocity of the line kind:
/// suction 1.0 m/s, return 3.0 m/s, pressure 4 / 5 / 6 m/s up to 100 / 200 / above 200 bar
pub fn guide_velocity(kind: &str, p: f64) -> f64 {
    match kind {
        "suction" => 1.0,
        "return" | "drain" => 3.0,
        _ => {
            if p <= 100e5 {
                4.0
            } else if p <= 200e5 {
                5.0
            } else {
                6.0
            }
        }
    }
}

pub fn recommended_id(q: f64, v: f64) -> f64 {
    (4.0 * q.abs() / (PI * v)).sqrt()
}
