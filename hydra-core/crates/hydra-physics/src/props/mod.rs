//! 0.8 technical preference laws (Automation Studio style component data): fluid properties, efficiency curves,
//! friction, line friction and compliance, gas laws, heat transfer, electric prime movers and protection.
//! Every law here is a pure function. The part models (`crate::parts`) call them only when the placed part (or the
//! run's settings) sets the matching parameter; with nothing set every part keeps its 0.8 law unchanged.
//! `sizing` gathers the same laws into the per-part sizing sheets the app shows.

pub mod fluid;
pub mod efficiency;
pub mod friction;
pub mod line;
pub mod gas;
pub mod heat;
pub mod electric;
pub mod sizing;

/// Linear interpolation in a table of (x, y) rows sorted by x; flat outside the table.
pub fn lerp_table(t: &[(f64, f64)], x: f64) -> f64 {
    if t.is_empty() {
        return 0.0;
    }
    if x <= t[0].0 {
        return t[0].1;
    }
    for i in 1..t.len() {
        if x <= t[i].0 {
            let (x0, y0) = t[i - 1];
            let (x1, y1) = t[i];
            return if x1 == x0 { y1 } else { y0 + (y1 - y0) * (x - x0) / (x1 - x0) };
        }
    }
    t[t.len() - 1].1
}

/// Sort a table by x and drop rows that are not finite.
pub fn clean_table(mut t: Vec<(f64, f64)>) -> Vec<(f64, f64)> {
    t.retain(|r| r.0.is_finite() && r.1.is_finite());
    t.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    t
}

/// Smooth step 0 → 1 over u in 0 … 1.
pub fn smooth(u: f64) -> f64 {
    if u <= 0.0 {
        0.0
    } else if u >= 1.0 {
        1.0
    } else {
        u * u * (3.0 - 2.0 * u)
    }
}
