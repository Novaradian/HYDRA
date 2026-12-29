// Pneumatic part models against ISO 6358 and the ideal gas, each over a grid of its parameters and operating points.
// Pneumatic flows are mass flows (kg/s); capacities are V/(κ·R·T) (kg/Pa).
mod common;
use common::*;
use hydra_physics::*;
use serde_json::json;

const LPM: f64 = 1.0 / 60000.0;

#[test]
fn air_source_follows_iso6358() {
    let mut c = Check::default();
    for &ps in &[2.0, 6.0, 10.0] {
        for &qn in &[500.0, 5000.0, 20000.0] {
            let o = one("source", "p_source", &[("1", 0)], json!({"p": ps * BAR, "q": qn * LPM}), &air(1));
            for &p in &lin(-0.5 * BAR, 12.0 * BAR, 126) {
                let q = o.port_flows(&[p], &[])[0];
                let want = sonic(c_of_qn(qn * LPM), ps * BAR, p);
                c.ok(close(q, want, 1e-12, 1e-30), || format!("ps {ps} Qn {qn} p {}: {q:e} want {want:e}", p / BAR));
            }
        }
    }
    c.done("air source");
}

#[test]
fn compressor_delivers_until_cut_out_and_switches_with_hysteresis() {
    // delivers ρ0·Q until 0.05 bar above its cut-out (fading over 0.2 bar), stops at p_max, starts at p_max − band
    let mut c = Check::default();
    for &(pmax, band) in &[(8.0, 1.0), (10.0, 2.0), (6.0, 0.5)] {
        let o = one("pump", "p_compressor", &[("1", 0)], json!({"q": 300.0 * LPM, "pmax": pmax * BAR, "band": band * BAR}), &air(1));
        for &p in &lin(0.0, pmax * BAR - 0.2 * BAR, 50) {
            let q = o.port_flows(&[p], &[])[0];
            c.ok(close(q, RHO0 * 300.0 * LPM * clamp01((pmax * BAR + 0.05 * BAR - p) / (0.2 * BAR)), 1e-12, 0.0), || format!("p {}: {q:e}", p / BAR));
        }
        // rising: on until p_max; falling: off until p_max − band
        let mut on = true;
        let sweep: Vec<f64> = lin(0.0, (pmax + 0.5) * BAR, 300);
        for &p in sweep.iter().chain(sweep.iter().rev()) {
            o.disc(&[p], &mut []);
            if p >= pmax * BAR - 1e-6 {
                on = false
            } else if p <= (pmax - band) * BAR + 1e-6 {
                on = true
            }
            let s = o.state(&[p], &[])["on"].as_bool().unwrap();
            c.ok(s == on, || format!("pmax {pmax} band {band} at {} bar: on {s}, want {on}", p / BAR));
        }
    }
    c.done("compressor");
}

#[test]
fn receiver_capacity_is_v_over_kappa_r_t() {
    let mut c = Check::default();
    for &v in &[0.001, 0.01, 0.05, 0.5] {
        let o = one("receiver", "p_receiver", &[("1", 0), ("2", 1)], json!({"vol": v}), &air(2));
        for &p in &lin(0.0, 10.0 * BAR, 11) {
            let cap = o.caps(&[p, 0.0], &[]);
            c.ok(close(cap[0], v / (KAP * RT), 1e-15, 0.0) && cap[1] == 0.0, || format!("V {v}: {cap:?}"));
        }
        // the receiver's through-flow obeys its rated conductance
        let q = o.port_flows(&[6.0 * BAR, 5.0 * BAR], &[]);
        c.ok(close(q[1], sonic(c_of_qn(6000.0 * LPM), 6.0 * BAR, 5.0 * BAR), 1e-12, 0.0), || format!("receiver flow {q:?}"));
    }
    c.done("receiver");
}

#[test]
fn pneumatic_cylinder_mass_flow_is_density_area_speed() {
    // air taken by a chamber at speed v: ρ·A·v with ρ = p_abs/(R·T); chamber capacity (V_dead + A·x)/(κ·R·T)
    let mut c = Check::default();
    for &bore in &[0.016, 0.032, 0.063] {
        let rod = bore * 0.4;
        let o = one("cylinder", "p_cyl_magnet", &[("A", 0), ("B", 1)], json!({"bore": bore, "rod": rod, "stroke": 0.2, "dead": 4e-6}), &air(2));
        let (ac, ar) = (PI * bore * bore / 4.0, PI * (bore * bore - rod * rod) / 4.0);
        for &pa in &lin(0.0, 8.0 * BAR, 9) {
            for &v in &[-0.5, 0.0, 0.2, 1.0] {
                let pb = 3.0 * BAR;
                let q = o.port_flows(&[pa, pb], &[0.1, v]);
                c.ok(close(q[0], -(pa + PATM) / RT * ac * v, 1e-12, 1e-25) && close(q[1], (pb + PATM) / RT * ar * v, 1e-12, 1e-25), || format!("D {bore} pA {} v {v}: {q:?}", pa / BAR));
            }
        }
        for &x in &lin(0.0, 0.2, 5) {
            let cap = o.caps(&[0.0, 0.0], &[x, 0.0]);
            c.ok(close(cap[0], (4e-6 + ac * x) / (KAP * RT), 1e-12, 0.0) && close(cap[1], (4e-6 + ar * (0.2 - x)) / (KAP * RT), 1e-12, 0.0), || format!("x {x}: {cap:?}"));
        }
    }
    c.done("pneumatic cylinder");
}

#[test]
fn regulator_holds_its_outlet_and_relieves_above() {
    // flow 1 → 2 through C·o with o = (set − p2)/band, never backwards; above set + 0.15 bar the outlet relieves to 3
    let mut c = Check::default();
    for &set in &[2.0, 4.0, 6.0] {
        let o = one("pressure", "p_regulator", &[("1", 0), ("2", 1), ("3", 2)], json!({"set": set * BAR, "q": 2500.0 * LPM, "band": 0.25 * BAR}), &air(3));
        let cc = c_of_qn(2500.0 * LPM);
        for &p2 in &lin(0.0, (set + 1.0) * BAR, 81) {
            let q = o.port_flows(&[8.0 * BAR, p2, 0.0], &[]);
            let op = clamp01((set * BAR - p2) / (0.25 * BAR));
            let fwd = sonic(cc * op, 8.0 * BAR, p2).max(0.0);
            let ro = clamp01((p2 - set * BAR - 0.15 * BAR) / (0.25 * BAR));
            let rel = if ro > 0.0 { sonic(cc * 0.5 * ro, p2, 0.0).max(0.0) } else { 0.0 };
            c.ok(close(q[0], -fwd, 1e-12, 1e-30) && close(q[1], fwd - rel, 1e-12, 1e-30) && close(q[2], rel, 1e-12, 1e-30), || format!("set {set} p2 {}: {q:?}", p2 / BAR));
            c.ok(!(fwd > 0.0 && rel > 0.0), || format!("set {set} p2 {}: supplies and relieves at once", p2 / BAR));
        }
    }
    c.done("regulator");
}

#[test]
fn shuttle_and_and_valves_pick_their_inlet() {
    // OR (shuttle): the higher inlet feeds the outlet; AND (two-pressure valve): the lower inlet does
    let mut c = Check::default();
    let or = one("logic", "p_shuttle", &[("1", 0), ("1·2", 1), ("2", 2)], json!({}), &air(3));
    let and = one("logic", "p_and", &[("1", 0), ("1·2", 1), ("2", 2)], json!({}), &air(3));
    let cc = c_of_qn(400.0 * LPM);
    let mut rng = Rng(11);
    for _ in 0..2000 {
        let (a, b, o) = (rng.range(0.0, 8.0) * BAR, rng.range(0.0, 8.0) * BAR, rng.range(0.0, 8.0) * BAR);
        let q = or.port_flows(&[a, b, o], &[]);
        let hi = a.max(b);
        let want = sonic(cc, hi, o);
        c.ok(close(q[2], want, 1e-12, 1e-30) && close(if a >= b { q[0] } else { q[1] }, -want, 1e-12, 1e-30) && (if a >= b { q[1] } else { q[0] }) == 0.0, || format!("OR {a} {b} {o}: {q:?}"));
        let q = and.port_flows(&[a, b, o], &[]);
        let lo = a.min(b);
        let want = sonic(cc, lo, o);
        c.ok(close(q[2], want, 1e-12, 1e-30) && (q.iter().sum::<f64>()).abs() <= 1e-15, || format!("AND {a} {b} {o}: {q:?}"));
    }
    c.done("shuttle / AND");
}

#[test]
fn quick_exhaust_blends_supply_and_exhaust() {
    let mut c = Check::default();
    let o = one("logic", "p_quickexh", &[("1", 0), ("2", 1), ("3", 2)], json!({"q": 800.0 * LPM, "qx": 1500.0 * LPM}), &air(3));
    let (cs, cx) = (c_of_qn(800.0 * LPM), c_of_qn(1500.0 * LPM));
    for &p1 in &lin(0.0, 8.0 * BAR, 33) {
        for &p2 in &lin(0.0, 8.0 * BAR, 33) {
            let q = o.port_flows(&[p1, p2, 0.0], &[]);
            let s = clamp01((p1 - p2 + 0.1 * BAR) / (0.1 * BAR));
            let qs = if s > 0.0 { s * sonic(cs, p1, p2) } else { 0.0 };
            let qx = if s < 1.0 { (1.0 - s) * sonic(cx, p2, 0.0) } else { 0.0 };
            c.ok(close(q[0], -qs, 1e-12, 1e-30) && close(q[1], qs - qx, 1e-12, 1e-30) && close(q[2], qx, 1e-12, 1e-30), || format!("p1 {} p2 {}: {q:?}", p1 / BAR, p2 / BAR));
        }
    }
    c.done("quick exhaust");
}

#[test]
fn pneumatic_relief_and_silencer_vent_to_atmosphere() {
    let mut c = Check::default();
    let o = one("pressure", "p_relief", &[("1", 0)], json!({"set": 7.0 * BAR, "q": 1500.0 * LPM}), &air(1));
    let cc = c_of_qn(1500.0 * LPM);
    for &p in &lin(0.0, 9.0 * BAR, 91) {
        let q = o.port_flows(&[p], &[])[0];
        let op = clamp01((p - 7.0 * BAR) / (0.25 * BAR));
        c.ok(close(q, -sonic(cc * op, p, 0.0), 1e-12, 1e-30) && (p > 7.0 * BAR || q == 0.0), || format!("relief at {} bar: {q:e}", p / BAR));
    }
    let s = one("silencer", "p_silencer", &[("3", 0)], json!({"q": 2000.0 * LPM}), &air(1));
    for &p in &lin(0.0, 8.0 * BAR, 41) {
        let q = s.node_flows(&[p], &[])[0];
        c.ok(close(q, -sonic(c_of_qn(2000.0 * LPM), p, 0.0), 1e-12, 1e-30), || format!("silencer at {}: {q:e}", p / BAR));
    }
    c.done("relief / silencer");
}

#[test]
fn ejector_vacuum_and_air_use() {
    // air use through the nozzle from port 1; suction at V towards p_vac·on, on = p1 / 4 bar (full from 4 bar)
    let mut c = Check::default();
    let o = one("vacuum", "p_ejector", &[("1", 0), ("V", 1)], json!({"q": 150.0 * LPM, "qv": 80.0 * LPM, "pvac": -0.85 * BAR}), &air(2));
    for &p1 in &lin(0.0, 7.0 * BAR, 29) {
        for &pv in &lin(-0.9 * BAR, 0.0, 19) {
            let q = o.port_flows(&[p1, pv], &[]);
            let on = clamp01(p1 / (4.0 * BAR));
            let want_v = if on > 0.0 { -sonic(c_of_qn(80.0 * LPM) * on, pv, -0.85 * BAR * on).max(0.0) } else { 0.0 };
            c.ok(close(q[0], -sonic(c_of_qn(150.0 * LPM), p1, 0.0), 1e-12, 1e-30) && close(q[1], want_v, 1e-12, 1e-30), || format!("p1 {} pV {}: {q:?}", p1 / BAR, pv / BAR));
            c.ok(q[1] <= 0.0, || "the ejector never blows into V".into());
        }
    }
    c.done("ejector");
}

#[test]
fn timer_switches_after_its_delay() {
    // the timer passes 1 → 2 once its pilot 12 has been above 1.5 bar for the delay; its next event is due exactly then
    let mut c = Check::default();
    for &delay in &[0.1, 0.5, 2.0] {
        let mut o = one("logic", "p_timer", &[("12", 0), ("1", 1), ("2", 2)], json!({"delay": delay}), &air(3));
        let p = [6.0 * BAR, 6.0 * BAR, 0.0];
        o.ctx.t = 1.0;
        o.disc(&p, &mut []);
        let due = o.el().next.as_ref().unwrap()(&o.ctx);
        c.ok(due.map(|t| (t - (1.0 + delay)).abs() < 1e-12).unwrap_or(false), || format!("delay {delay}: next event {due:?}"));
        o.ctx.t = 1.0 + delay * 0.999;
        o.disc(&p, &mut []);
        c.ok(!o.state(&p, &[])["on"].as_bool().unwrap(), || format!("delay {delay}: on early"));
        c.ok(o.port_flows(&p, &[])[0] == 0.0, || "passes air before its time".into());
        o.ctx.t = 1.0 + delay;
        o.disc(&p, &mut []);
        c.ok(o.state(&p, &[])["on"].as_bool().unwrap(), || format!("delay {delay}: not on at its time"));
        c.ok(o.port_flows(&p, &[])[1] > 0.0, || "does not pass air when on".into());
        o.disc(&[0.0, 6.0 * BAR, 0.0], &mut []);
        c.ok(!o.state(&p, &[])["on"].as_bool().unwrap(), || "stays on without its pilot".into());
    }
    c.done("timer");
}
