//! 0.8 technical-preference laws (crate::props) against hand-calculated / textbook values.
use hydra_physics::props::{efficiency::*, electric::*, fluid::*, friction::*, gas::*, heat::*, line::*, sizing::*};
use serde_json::json;

fn near(a: f64, b: f64, rel: f64) -> bool {
    (a - b).abs() <= rel * b.abs().max(1e-300)
}

#[test]
fn colebrook_and_haaland_moody_point() {
    // Moody chart: Re 1e5, ε/D 1e-4 → f ≈ 0.0185
    let fc = f_colebrook(1e5, 1e-4);
    let fh = f_haaland(1e5, 1e-4);
    assert!((fc - 0.0185).abs() < 0.0003, "Colebrook {fc}");
    assert!((fh - fc).abs() / fc < 0.02, "Haaland {fh} vs Colebrook {fc}");
    assert!(near(f_any(1000.0, 1e-4), 0.064, 1e-12), "laminar 64/Re");
}

#[test]
fn effective_bulk_modulus_one_percent_air_at_50_bar() {
    // Be = (1 + ε) / (1/K + ε/p), ε = x0 (p_atm/p)^(1/n), x0 = 0.01/0.99, n = 1, K = 1.4 GPa, p = 50 bar gauge
    let be = beta_eff(1.4e9, 0.01, 1.0, 50e5);
    assert!(near(be, 1.327_203_8e9, 1e-6), "{be}");
    // at atmospheric pressure the air dominates: far below the oil's modulus
    assert!(beta_eff(1.4e9, 0.01, 1.0, 0.0) < 0.02e9);
    assert_eq!(beta_eff(1.4e9, 0.0, 1.0, 50e5), 1.4e9);
}

#[test]
fn polytropic_compression_end_pressure() {
    assert!(near(poly_end(1e5, 1.0, 0.5, 1.4), 263_901.58, 1e-7));
    assert!(near(poly_end(1e5, 1.0, 0.5, 1.0), 2e5, 1e-12));
    // gas accumulator 4 L, precharge 90 bar, 100 → 200 bar
    let (p0, p1, p2) = (90e5 + 101325.0, 100e5 + 101325.0, 200e5 + 101325.0);
    assert!(near(accu_usable(0.004, p0, p1, p2, 1.0), 1.792_922_8e-3, 1e-6));
    assert!(near(accu_usable(0.004, p0, p1, p2, 1.4), 1.441_747_6e-3, 1e-6));
}

#[test]
fn euler_buckling_load() {
    // rod Ø36, free length 1 m, case 2 (pinned–pinned), steel E 210 GPa: π² E I / L², I = π d⁴ / 64
    let (fk, lk) = euler(0.036, 1.0, 2, 2.1e11);
    assert!(near(fk, 170_883.03, 1e-6), "{fk}");
    assert_eq!(lk, 1.0);
    // case 1 (fixed–free): buckling length 2 L, a quarter of the load
    assert!(near(euler(0.036, 1.0, 1, 2.1e11).0, fk / 4.0, 1e-12));
}

#[test]
fn pump_input_torque_from_eta_hm() {
    // Vg 16 cm³, Δp 100 bar, ηhm 0.9 → T = Vg Δp / (2π ηhm) = 28.294 N·m
    assert!(near(pump_torque(16e-6, 100e5, 0.9), 28.294_212, 1e-7));
    assert!(near(motor_torque(16e-6, 100e5, 0.9), 16e-6 * 100e5 * 0.9 / (2.0 * std::f64::consts::PI), 1e-12));
    // curve: ηv 0.9 at 200 bar, rated 1450 rpm → leak 10 % of Vg n at any speed
    let p = Perf { ev: Some(vec![(0.0, 1.0), (200e5, 0.9)]), em: Some(vec![(0.0, 0.8), (200e5, 0.9)]), nr: 1450.0 / 60.0, kl: 0.0, ev0: 0.95, em0: 0.9 };
    assert!(near(p.leak(16e-6, 200e5, 1.0), 0.1 * 16e-6 * 1450.0 / 60.0, 1e-12));
    assert!(near(p.leak(16e-6, 100e5, 1.0), 0.05 * 16e-6 * 1450.0 / 60.0, 1e-12));
    assert!(near(p.eta_hm(100e5), 0.85, 1e-12));
}

#[test]
fn fluid_presets() {
    let vg46 = preset("ISO VG 46 mineral oil (HLP)").unwrap();
    assert_eq!(vg46.id, "VG46");
    assert_eq!(preset("VG32").unwrap().id, "VG32");
    assert!(preset("Classic (0.8)").is_none());
    // Walther fit passes through the grade's ν40 and ν100
    assert!(near(vg46.nu(40.0), 46e-6, 1e-9) && near(vg46.nu(100.0), 6.8e-6, 1e-9));
    // and is far thicker cold (typical HLP 46 at 0 °C: ~500–700 cSt)
    let n0 = vg46.nu(0.0) * 1e6;
    assert!(n0 > 400.0 && n0 < 900.0, "{n0}");
    // water: Vogel μ(20 °C) ≈ 1.00 mPa s, Thiesen ρ(4 °C) = 1000 kg/m³, boiling at 100 °C (Antoine)
    let w = preset("WATER").unwrap();
    assert!((w.nu(20.0) - 1.004e-6).abs() < 0.01e-6, "{}", w.nu(20.0));
    assert!((w.rho(3.9863, 0.0) - 1000.0).abs() < 1e-9);
    assert!((w.pvap(100.0) - 101325.0).abs() < 1000.0);
    // oil density falls as it warms and rises with pressure
    assert!(vg46.rho(60.0, 0.0) < vg46.rho(20.0, 0.0) && vg46.rho(40.0, 200e5) > vg46.rho(40.0, 0.0));
    assert_eq!(vg46.pvap(40.0), PV_OIL);
}

#[test]
fn pipe_flow_inverts_the_pressure_drop() {
    let pipe = Pipe { l: 5.0, d: 0.012, eps: 1.5e-6, kw: 3.5e8 };
    for q in [1e-6, 1e-4, 6.6e-4, 2e-3] {
        let dp = pipe.dp(q, 46e-6, 870.0);
        assert!(near(pipe.q(dp, 46e-6, 870.0), q, 1e-8), "q {q}");
    }
    // laminar: Hagen–Poiseuille
    let q = 1e-5;
    let hp = 128.0 * 46e-6 * 870.0 * 5.0 * q / (std::f64::consts::PI * 0.012f64.powi(4));
    assert!(near(pipe.dp(q, 46e-6, 870.0), hp, 1e-9));
    // a 1SN hose stores more oil per bar than a steel tube of the same size
    let steel = Pipe { kw: wall_modulus("Steel tube").unwrap(), ..pipe };
    assert!(pipe.cap(1.6e9) > 3.0 * steel.cap(1.6e9));
    assert!(near(recommended_id(40.0 / 60000.0, 4.0), (4.0 * 40.0 / 60000.0 / (std::f64::consts::PI * 4.0)).sqrt(), 1e-12));
}

#[test]
fn motor_curve_and_protection() {
    let m = Motor { p: 5500.0, n: 1450.0, ns: sync_speed(1450.0), kbd: 2.5, kst: 2.0, klr: 6.5, i0: 0.4, i_n: 11.0 };
    assert_eq!(m.ns, 1500.0);
    let tn = m.tn();
    assert!(near(tn, 5500.0 / (1450.0 * 2.0 * std::f64::consts::PI / 60.0), 1e-12));
    // at rated torque the Kloss curve gives the rated speed and the rated current
    assert!(near(m.speed(tn).unwrap(), 1450.0, 1e-9));
    assert!(near(m.current(m.sn()), 11.0, 1e-12));
    assert!(near(m.torque_at(m.sk()), m.tk(), 1e-12));
    assert!(m.speed(2.6 * tn).is_none(), "above breakdown: stalls");
    // overload class 10 trips in 10 s at 7.2 × Ir; MCB C instantly above 7.5 × Ir, thermally at 2 × Ir in 40/3 s
    assert!(near(prot("Overload class 10").trip_time(72.0, 10.0), 10.0, 1e-12));
    assert!(near(prot("Overload class 20").trip_time(72.0, 10.0), 20.0, 1e-12));
    assert_eq!(prot("MCB C").trip_time(80.0, 10.0), 0.0);
    assert!(near(prot("MCB C").trip_time(20.0, 10.0), 40.0 / 3.0, 1e-12));
    assert_eq!(prot("MCB B"), Prot::Mcb(4.0));
    assert!(prot("None").trip_time(100.0, 10.0).is_infinite());
    assert!(near(rated_current(5500.0, 400.0, 0.88, 0.85), 5500.0 / (3f64.sqrt() * 400.0 * 0.88 * 0.85), 1e-12));
}

#[test]
fn friction_stops_and_heat() {
    let s = Stribeck { fs: 600.0, fc: 400.0, vs: 0.01, kseal: 1e-5 };
    assert_eq!(s.breakaway(0.0, 0.0), 600.0);
    assert!(near(s.sliding(1.0, 0.0, 0.0), 400.0, 1e-12));
    assert!(near(s.sliding(0.01, 0.0, 0.0), 400.0 + 200.0 * (-1f64).exp(), 1e-12));
    assert!(near(s.breakaway(100e5, 0.0), 700.0, 1e-12));
    assert_eq!(restitution(1e7, 0.0, 10.0), 1.0);
    assert_eq!(restitution(1e7, 2.0 * (1e7f64 * 10.0).sqrt(), 10.0), 0.0);
    let z: f64 = 0.2;
    assert!(near(restitution(1e7, 2.0 * z * (1e8f64).sqrt(), 10.0), (-z * std::f64::consts::PI / (1.0 - z * z).sqrt()).exp(), 1e-12));
    // c dT/dt = q − k (T − Ta): steady state Ta + q/k
    assert!(near(temp_after(40.0, 25.0, 1000.0, 50.0, 1e5, 1e6), 45.0, 1e-9));
    assert!(near(cooler_curve(&[(0.0, 0.0), (20.0, 4000.0)], 10.0), 2000.0, 1e-12));
    assert!(near(tank_kamb(15.0, 2.0), 30.0, 1e-12));
}

#[test]
fn sizing_sheets_use_the_laws() {
    let r = sizing(&json!({"kind": "cylinder", "values": {"bore": 0.063, "rod": 0.036, "stroke": 0.5, "friction": 0.0, "mcase": 2, "lmount": 0.5}, "p": 100e5, "q": 40.0 / 60000.0}));
    let ac = std::f64::consts::PI * 0.063f64.powi(2) / 4.0;
    assert!(near(r["Fext"].as_f64().unwrap(), 100e5 * ac, 1e-12));
    assert!(near(r["vext"].as_f64().unwrap(), 40.0 / 60000.0 / ac, 1e-12));
    assert!(near(r["Fk"].as_f64().unwrap(), 170_883.03, 1e-6));
    let p = sizing(&json!({"kind": "pump", "values": {"vg": 16e-6, "n": 1450.0, "em": 90.0, "ev": 95.0}, "p": 100e5}));
    assert!(near(p["T"].as_f64().unwrap(), 28.294_212, 1e-7));
    let a = sizing(&json!({"kind": "accumulator", "values": {"vol": 0.004, "pre": 90e5, "pmin": 100e5, "pmax": 200e5, "poly": "Isothermal"}}));
    assert!(near(a["dV"].as_f64().unwrap(), 1.792_922_8e-3, 1e-6));
    let l = sizing(&json!({"kind": "line", "values": {"lid": 0.012, "llen": 5.0}, "q": 40.0 / 60000.0, "p": 100e5}));
    assert!(l["dp"].as_f64().unwrap() > 0.0 && l["id_suction"].as_f64().unwrap() > l["id_pressure"].as_f64().unwrap());
    let em = sizing(&json!({"kind": "emotor", "values": {"p": 5500.0, "n": 1450.0, "brk": "Overload class 10", "ibr": 11.0, "inr": 11.0}, "T": 2.0 * 5500.0 / (1450.0 * 2.0 * std::f64::consts::PI / 60.0)}));
    assert!(em["Iload"].as_f64().unwrap() > 11.0 && em["ttrip"].as_f64().unwrap().is_finite());
}
