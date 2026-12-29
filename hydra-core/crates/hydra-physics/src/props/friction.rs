//! Actuator friction: breakaway (static), Coulomb and viscous friction with the Stribeck curve between them, and
//! seal friction that grows with the chamber pressures.
//!   breakaway        F_brk = F_s + k_seal · (pA + pB)
//!   sliding          F(v) = F_c + (F_s − F_c) · e^(−(v / v_s)²) + k_seal · (pA + pB)      (the viscous part b · v comes on top)
//! F_s static (breakaway) friction, F_c Coulomb friction, v_s Stribeck velocity, k_seal seal friction per pascal of
//! chamber pressure (only positive pressures press the seals).

#[derive(Clone, Copy, Debug)]
pub struct Stribeck {
    pub fs: f64,
    pub fc: f64,
    pub vs: f64,
    pub kseal: f64,
}

impl Stribeck {
    pub fn seal(&self, pa: f64, pb: f64) -> f64 {
        self.kseal * (pa.max(0.0) + pb.max(0.0))
    }
    pub fn breakaway(&self, pa: f64, pb: f64) -> f64 {
        self.fs + self.seal(pa, pb)
    }
    pub fn sliding(&self, v: f64, pa: f64, pb: f64) -> f64 {
        let r = v / self.vs.max(1e-6);
        self.fc + (self.fs - self.fc) * (-r * r).exp() + self.seal(pa, pb)
    }
}

/// Coefficient of restitution of an elastic end stop (spring k, damper c) hit by a mass m: e = exp(−ζπ / √(1 − ζ²)),
/// ζ = c / (2√(k m)); 0 when ζ ≥ 1 (the stop absorbs the impact).
pub fn restitution(k: f64, c: f64, m: f64) -> f64 {
    if k <= 0.0 || m <= 0.0 {
        return 0.0;
    }
    let z = c.max(0.0) / (2.0 * (k * m).sqrt());
    if z >= 1.0 {
        0.0
    } else {
        (-z * std::f64::consts::PI / (1.0 - z * z).sqrt()).exp()
    }
}

/// Peak force of an elastic end stop hit at speed v by mass m (spring k, damper c): the undamped estimate v·√(k m)
/// plus the damper's share c·v.
pub fn stop_force(k: f64, c: f64, m: f64, v: f64) -> f64 {
    v.abs() * ((k * m).max(0.0).sqrt() + c.max(0.0))
}
