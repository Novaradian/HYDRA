// Flow laws (laws.rs) against their closed forms over their whole operating range.
//  * hydraulic orifice q = K·√Δp above the laminar transition Δpt, q = K·Δp/√Δpt below it: odd in Δp, continuous at
//    Δpt, monotonic; a restriction rated at (q, Δp) passes exactly q at Δp,
//  * ISO 6358 pneumatic flow: choked (sonic) when p2/p1 ≤ b = 0.3, q = ρ0·C·p1 independent of p2; subsonic
//    q = ρ0·C·p1·√(1 − ((p2/p1 − b)/(1 − b))²); reversing the pressures reverses the flow; continuous at the
//    critical ratio and at the linearised zero-Δp end; C from Qn reproduces Qn at the 6 → 5 bar rating point.
mod common;
use common::*;
use hydra_physics::*;

const DPT: f64 = 0.15 * BAR;

#[test]
fn orifice_turbulent_and_laminar() {
    let mut c = Check::default();
    for &k in &geo(1e-9, 1e-5, 9) {
        for &dp in &geo(10.0, 5e7, 200) {
            let want = if dp >= DPT { k * dp.sqrt() } else { k * dp / DPT.sqrt() };
            let q = orifice(k, dp, DPT);
            c.ok(close(q, want, 1e-14, 0.0), || format!("K {k:e} Δp {dp:e}: q {q:e} want {want:e}"));
            let qn = orifice(k, -dp, DPT);
            c.ok(qn == -q, || format!("K {k:e} Δp {dp:e}: odd symmetry {qn:e} vs {q:e}"));
        }
        c.ok(orifice(k, 0.0, DPT) == 0.0, || format!("K {k:e}: flow at Δp 0"));
    }
    c.done("orifice law");
}

#[test]
fn orifice_monotonic_and_continuous_at_transition() {
    let mut c = Check::default();
    for &dpt in &geo(0.015 * BAR, 3.0 * BAR, 12) {
        for &k in &geo(1e-8, 1e-5, 4) {
            // continuity: left and right limits at Δpt meet (relative jump ≤ 1e-12), slope bounded
            let a = orifice(k, dpt * (1.0 - 1e-12), dpt);
            let b = orifice(k, dpt, dpt);
            c.ok(close(a, b, 1e-11, 0.0), || format!("Δpt {dpt}: jump {a:e} → {b:e}"));
            // monotonic over the whole range, both signs
            let xs = lin(-4.0 * dpt, 4.0 * dpt, 801);
            let mut prev = f64::NEG_INFINITY;
            let mut mono = true;
            for &x in &xs {
                let q = orifice(k, x, dpt);
                if q < prev {
                    mono = false;
                }
                prev = q;
            }
            c.ok(mono, || format!("Δpt {dpt} K {k:e}: not monotonic"));
        }
    }
    c.done("orifice monotonic / continuous");
}

#[test]
fn rated_restriction_passes_its_rating() {
    let mut c = Check::default();
    for &q in &geo(1.0 / 60000.0, 1000.0 / 60000.0, 12) {
        for &dp in &geo(0.2 * BAR, 50.0 * BAR, 12) {
            let r = Restr::new(q, dp, true);
            let got = r.q(DPT, dp, 0.0, 1.0);
            c.ok(close(got, q, 1e-12, 0.0), || format!("rated {q:e} at {dp}: passes {got:e}"));
            // opening o scales K: q(o) = o·q at the same Δp
            for &o in &[0.05, 0.25, 0.5, 0.9] {
                let g = r.q(DPT, dp, 0.0, o);
                c.ok(close(g, o * q, 1e-12, 0.0), || format!("rated {q:e} at {dp} open {o}: {g:e}"));
            }
            // same Δp at any pressure level
            let lv = r.q(DPT, 200.0 * BAR + dp, 200.0 * BAR, 1.0);
            c.ok(close(lv, q, 1e-9, 0.0), || format!("level independence: {lv:e} vs {q:e}"));
        }
    }
    // a rating below 0.01 bar is taken at 0.01 bar (K = q / √1000 Pa)
    let r = Restr::new(1e-4, 10.0, true);
    c.ok(close(r.k, 1e-4 / 1000f64.sqrt(), 1e-15, 0.0), || format!("tiny rating Δp: K {}", r.k));
    c.done("rated restriction");
}

#[test]
fn iso6358_choked_and_subsonic() {
    let mut c = Check::default();
    for &cc in &geo(1e-10, 1e-7, 7) {
        for &p1 in &geo(0.5 * BAR, 16.0 * BAR, 24) {
            let a = p1 + PATM;
            for &rr in &lin(0.0, 0.998, 300) {
                let b = rr * a;
                let p2 = b - PATM;
                let want = if rr <= B_CRIT { RHO0 * cc * a } else { RHO0 * cc * a * (1.0 - ((rr - B_CRIT) / (1.0 - B_CRIT)).powi(2)).sqrt() };
                let q = sonic(cc, p1, p2);
                c.ok(close(q, want, 1e-12, 1e-300), || format!("C {cc:e} p1 {p1} r {rr}: {q:e} want {want:e}"));
                let back = sonic(cc, p2, p1);
                c.ok(close(back, -q, 1e-12, 1e-300), || format!("C {cc:e} p1 {p1} r {rr}: reverse {back:e} vs {q:e}"));
            }
        }
    }
    c.done("ISO 6358 flow");
}

#[test]
fn iso6358_choked_flow_independent_of_downstream() {
    let mut c = Check::default();
    for &p1 in &geo(2.0 * BAR, 12.0 * BAR, 20) {
        let a = p1 + PATM;
        let q0 = sonic(1e-8, p1, -PATM);
        for &rr in &lin(0.0, B_CRIT, 50) {
            let q = sonic(1e-8, p1, rr * a - PATM);
            c.ok(q == q0, || format!("p1 {p1}: choked flow changes with p2 (r {rr}): {q:e} vs {q0:e}"));
        }
        // above the critical ratio the flow falls, continuously (the ellipse leaves b with zero slope)
        let qa = sonic(1e-8, p1, (B_CRIT + 1e-6) * a - PATM);
        let qb = sonic(1e-8, p1, (B_CRIT + 0.01) * a - PATM);
        c.ok(qa <= q0 && close(qa, q0, 1e-9, 0.0) && qb < qa, || format!("p1 {p1}: at the critical ratio {qa:e} / {qb:e} vs {q0:e}"));
    }
    c.done("choked flow");
}

#[test]
fn phi_shape() {
    let mut c = Check::default();
    let xs = lin(0.0, 1.0, 20001);
    let mut prev = f64::INFINITY;
    for &r in &xs {
        let f = phi(r);
        c.ok(f <= prev + 1e-15 && (0.0..=1.0).contains(&f), || format!("φ({r}) = {f}, previous {prev}"));
        prev = f;
    }
    // the linear end below Δp → 0 meets the ellipse at r = 0.999 and reaches 0 at r = 1
    let x = (0.999 - B_CRIT) / (1.0 - B_CRIT);
    let e = (1.0 - x * x).sqrt();
    c.ok(close(phi(0.999), e, 1e-12, 0.0), || format!("φ(0.999) {} vs ellipse {e}", phi(0.999)));
    c.ok(close(phi(0.999 - 1e-12), e, 1e-9, 0.0), || "φ continuous at 0.999".into());
    c.ok(phi(1.0).abs() < 1e-15, || format!("φ(1) = {}", phi(1.0)));
    c.ok(phi(B_CRIT) == 1.0 && close(phi(B_CRIT + 1e-12), 1.0, 1e-9, 0.0), || "φ continuous at b".into());
    c.done("φ(r)");
}

#[test]
fn sonic_conductance_from_qn() {
    // C = Qn / (7.013e5 Pa · φn): at the rating point (6 bar → 5 bar gauge) the law gives back Qn in normal m³/s.
    // The rating uses 7.013 bar absolute where gauge + PATM is 7.01325 bar, so it is exact to 1e-4.
    let mut c = Check::default();
    for &qn in &geo(10.0 / 60000.0, 20000.0 / 60000.0, 40) {
        let cc = c_of_qn(qn);
        let q = sonic(cc, 6.0 * BAR, 5.0 * BAR) / RHO0;
        c.ok(close(q, qn, 1e-4, 0.0), || format!("Qn {qn:e}: law gives {q:e}"));
        let r = Restr::new(qn, BAR, false);
        c.ok(r.k == cc && !r.hyd, || "pneumatic Restr is C from Qn".into());
        c.ok(r.q(DPT, 6.0 * BAR, 5.0 * BAR, 0.0) == 0.0, || "closed pneumatic restriction passes nothing".into());
    }
    let x = (6.013 / 7.013 - B_CRIT) / (1.0 - B_CRIT);
    c.ok(close(phi_n(), (1.0 - x * x).sqrt(), 1e-15, 0.0), || "φn".into());
    c.done("C from Qn");
}

#[test]
fn helpers() {
    let mut c = Check::default();
    for &x in &lin(-3.0, 3.0, 61) {
        let want = x.clamp(0.0, 1.0);
        c.ok(clamp01(x) == want, || format!("clamp01({x})"));
        let s = sqrt_reg(x.abs() * BAR, DPT);
        let w = if x.abs() * BAR >= DPT { (x.abs() * BAR).sqrt() } else { x.abs() * BAR / DPT.sqrt() };
        c.ok(s == w, || format!("sqrt_reg({x} bar)"));
    }
    c.done("clamp01 / sqrt_reg");
}
