use hydra_elec::Elec;
use serde_json::Value;

fn st(e: &Elec) -> Value {
    serde_json::from_str(&e.state_json()).unwrap()
}
fn on(e: &Elec, id: &str) -> bool {
    e.part(id).unwrap().on
}
fn log_time(log: &str, id: &str, what: &str) -> Vec<f64> {
    let v: Value = serde_json::from_str(log).unwrap();
    v.as_array().unwrap().iter().filter(|r| r[1] == id && r[2].as_str().unwrap().contains(what)).map(|r| r[0].as_f64().unwrap()).collect()
}

// golden #28: relay start/stop latch. nodes: 0 = 0 V, 1 = +24 V, 2 = after stop, 3 = coil
const LATCH: &str = r#"{"nodes":5,"gnd":0,"parts":[
 {"id":"G1","k":"src","pins":[1,0],"p":{"v":24}},
 {"id":"S0","k":"sw","pins":[1,2],"p":{"closed":true}},
 {"id":"S1","k":"sw","pins":[2,3]},
 {"id":"K1a","k":"contact","tag":"K1","pins":[2,3]},
 {"id":"K1","k":"coil","tag":"K1","pins":[3,0],"p":{"v":24,"w":2}},
 {"id":"K1b","k":"contact","tag":"K1","pins":[1,4]},
 {"id":"H1","k":"lamp","pins":[4,0],"p":{"v":24,"w":1.2}}
]}"#;

#[test]
fn golden_28_latch() {
    let mut e = Elec::new(LATCH).unwrap();
    e.advance_to(0.1).unwrap();
    assert!(!on(&e, "K1"));
    e.set("S1", "closed", 1.0).unwrap(); // press start
    e.advance_to(0.2).unwrap();
    assert!(on(&e, "K1") && on(&e, "H1"));
    e.set("S1", "closed", 0.0).unwrap(); // release start: holds through its own contact
    e.advance_to(1.0).unwrap();
    assert!(on(&e, "K1"), "latch must hold after start is released");
    e.set("S0", "closed", 0.0).unwrap(); // press stop
    e.advance_to(1.1).unwrap();
    assert!(!on(&e, "K1") && !on(&e, "H1"));
    e.set("S0", "closed", 1.0).unwrap(); // release stop: stays off
    e.advance_to(1.5).unwrap();
    assert!(!on(&e, "K1"));
    e.set("S1", "closed", 1.0).unwrap();
    e.advance_to(1.6).unwrap();
    e.set("S1", "closed", 0.0).unwrap();
    e.advance_to(2.0).unwrap();
    assert!(on(&e, "K1"));
    e.set("G1", "closed", 0.0).unwrap(); // supply lost
    e.advance_to(2.2).unwrap();
    assert!(!on(&e, "K1"));
    e.set("G1", "closed", 1.0).unwrap(); // supply back: no restart without start
    e.advance_to(3.0).unwrap();
    assert!(!on(&e, "K1"), "must not restart by itself when the supply returns");
    let log = e.take_log();
    let pulls = log_time(&log, "K1", "pulled in");
    let drops = log_time(&log, "K1", "dropped out");
    println!("pull-in {pulls:?} drop-out {drops:?}");
    assert_eq!(pulls.len(), 2);
    assert_eq!(drops.len(), 2);
    for (got, want) in pulls.iter().zip([0.12, 1.52]) {
        assert!((got - want).abs() < 1e-9, "pull-in at {got}, expected {want}");
    }
    for (got, want) in drops.iter().zip([1.015, 2.015]) {
        assert!((got - want).abs() < 1e-9, "drop-out at {got}, expected {want}");
    }
    // the coil sees practically the full supply when on
    assert!(e.solves < 100, "solves {}", e.solves);
}

// golden #29: 1 A fuse, a 12 Ω load switched in at 0.5 s next to a relay coil
const FUSE: &str = r#"{"nodes":4,"gnd":0,"parts":[
 {"id":"G1","k":"src","pins":[1,0],"p":{"v":24}},
 {"id":"F1","k":"fuse","pins":[1,2],"p":{"in":1}},
 {"id":"K2","k":"coil","tag":"K2","pins":[2,0],"p":{"v":24,"w":2}},
 {"id":"S1","k":"sw","pins":[2,3]},
 {"id":"R1","k":"res","pins":[3,0],"p":{"r":12}}
]}"#;

#[test]
fn golden_29_fuse() {
    let mut e = Elec::new(FUSE).unwrap();
    e.advance_to(0.5).unwrap();
    assert!(on(&e, "K2"));
    assert!(!e.part("F1").unwrap().trip);
    e.set("S1", "closed", 1.0).unwrap();
    e.advance_to(0.5).unwrap(); // solve at the switch time
    let i = e.part("F1").unwrap().i.abs();
    let want = 0.5 + 3.0 / (i * i - 1.0); // default I²t = 3·In² for In = 1 A
    println!("fuse current {i:.4} A, expected trip at {want:.4} s");
    assert!(i > 1.9 && i < 2.1);
    assert!((e.next_event() - want).abs() < 1e-9);
    e.advance_to(2.0).unwrap();
    assert!(e.part("F1").unwrap().trip);
    assert!(!on(&e, "K2"), "downstream coil must drop out");
    let log = e.take_log();
    let t_blow = log_time(&log, "F1", "blown");
    let t_drop = log_time(&log, "K2", "dropped out");
    println!("blown {t_blow:?} coil drop {t_drop:?}");
    assert!((t_blow[0] - want).abs() < 1e-3, "trip at {}, expected {want} within 1 ms", t_blow[0]);
    assert!((t_drop[0] - (t_blow[0] + 0.015)).abs() < 1e-9);
    // reset with the load still on: trips again after the same time
    e.set("F1", "reset", 1.0).unwrap();
    e.advance_to(5.0).unwrap();
    let again = log_time(&e.take_log(), "F1", "blown");
    // the coil pulls in again at 2.02 s and adds its 83 mA, so allow a few ms
    assert!((again[0] - (2.0 + 3.0 / (i * i - 1.0))).abs() < 5e-3, "blown again at {again:?}");
    // without the overload a reset fuse stays in
    e.set("S1", "closed", 0.0).unwrap();
    e.set("F1", "reset", 1.0).unwrap();
    e.advance_to(10.0).unwrap();
    assert!(!e.part("F1").unwrap().trip);
    assert!(on(&e, "K2"));
}

#[test]
fn on_delay_timer() {
    let net = r#"{"nodes":5,"gnd":0,"parts":[
     {"id":"G1","k":"src","pins":[1,0],"p":{"v":24}},
     {"id":"S1","k":"sw","pins":[1,2]},
     {"id":"KT1","k":"coil","tag":"KT1","pins":[2,0],"p":{"v":24,"timer":"on","delay":2}},
     {"id":"KT1a","k":"contact","tag":"KT1","pins":[1,3],"p":{"timed":true}},
     {"id":"H1","k":"lamp","pins":[3,0],"p":{"v":24}}
    ]}"#;
    let mut e = Elec::new(net).unwrap();
    e.set("S1", "closed", 1.0).unwrap();
    e.advance_to(2.0).unwrap();
    assert!(!on(&e, "H1"));
    e.advance_to(2.1).unwrap();
    assert!(on(&e, "H1"));
    let log = e.take_log();
    let t = log_time(&log, "H1", "lamp on");
    assert!((t[0] - 2.02).abs() < 1e-9, "lamp on at {}", t[0]);
    e.set("S1", "closed", 0.0).unwrap();
    e.advance_to(2.2).unwrap();
    assert!(!on(&e, "H1"));
}

#[test]
fn buzzer_keeps_running_and_does_not_hang() {
    // a relay that opens its own supply: switches every 15 / 20 ms, as a real one does
    let net = r#"{"nodes":3,"gnd":0,"parts":[
     {"id":"G1","k":"src","pins":[1,0],"p":{"v":24}},
     {"id":"K1b","k":"contact","tag":"K1","pins":[1,2],"p":{"nc":true}},
     {"id":"K1","k":"coil","tag":"K1","pins":[2,0],"p":{"v":24}}
    ]}"#;
    let mut e = Elec::new(net).unwrap();
    e.advance_to(1.0).unwrap();
    let n = log_time(&e.take_log(), "K1", "pulled in").len();
    assert!(n > 20 && n < 40, "pulled in {n} times");
}

#[test]
fn zero_delay_chatter_is_reported() {
    let net = r#"{"nodes":3,"gnd":0,"parts":[
     {"id":"G1","k":"src","pins":[1,0],"p":{"v":24}},
     {"id":"K1b","k":"contact","tag":"K1","pins":[1,2],"p":{"nc":true}},
     {"id":"K1","k":"coil","tag":"K1","pins":[2,0],"p":{"v":24,"tpull":0,"tdrop":0}}
    ]}"#;
    let mut e = Elec::new(net).unwrap();
    let r = e.advance_to(0.1);
    assert!(r.err().unwrap().contains("does not settle"));
}

#[test]
fn overload_trips_motor_contactor() {
    // 400 V AC motor (3-phase drawn as L1-L2-L3 off three sources), overload set 1 A with a 2 A motor
    let net = r#"{"nodes":9,"gnd":0,"parts":[
     {"id":"G1","k":"src","pins":[1,0],"p":{"v":230}},
     {"id":"KM1m","k":"contact","tag":"KM1","pins":[1,2]},
     {"id":"F2","k":"ovl","tag":"F2","pins":[2,3],"p":{"in":1,"class":10}},
     {"id":"M1","k":"motor","pins":[3,0],"p":{"v":230,"i":2}},
     {"id":"G2","k":"src","pins":[5,0],"p":{"v":24}},
     {"id":"F2c","k":"contact","tag":"F2","pins":[5,6],"p":{"nc":true}},
     {"id":"S1","k":"sw","pins":[6,7],"p":{"closed":true}},
     {"id":"KM1","k":"coil","tag":"KM1","pins":[7,0],"p":{"v":24}}
    ]}"#;
    let mut e = Elec::new(net).unwrap();
    e.advance_to(1.0).unwrap();
    assert!(on(&e, "KM1") && on(&e, "M1"));
    e.advance_to(400.0).unwrap();
    let log = e.take_log();
    let t = log_time(&log, "F2", "overload tripped");
    // class 10: I2t = 10·(7.2²−1)·In²; at 2 A: t = I2t / (4 − 1)
    let want = 0.02 + 10.0 * (7.2 * 7.2 - 1.0) / 3.0;
    println!("overload tripped at {t:?}, expected about {want:.2}");
    assert_eq!(t.len(), 1);
    assert!((t[0] - want).abs() < 0.5);
    assert!(!on(&e, "KM1") && !on(&e, "M1"));
}

#[test]
fn breaker_magnetic_trip() {
    let net = r#"{"nodes":3,"gnd":0,"parts":[
     {"id":"G1","k":"src","pins":[1,0],"p":{"v":230}},
     {"id":"Q1","k":"breaker","pins":[1,2],"p":{"in":6,"char":"C"}},
     {"id":"S1","k":"sw","pins":[2,0]}
    ]}"#;
    let mut e = Elec::new(net).unwrap();
    e.advance_to(0.5).unwrap();
    e.set("S1", "closed", 1.0).unwrap(); // short circuit
    e.advance_to(0.5).unwrap();
    assert!(e.part("Q1").unwrap().trip);
    let log = e.take_log();
    assert!((log_time(&log, "Q1", "magnetic")[0] - 0.5).abs() < 1e-12);
}

// VFD: L N DI1 DI2 DCOM RA RC AA AC ; control 24 V
const VFD: &str = r#"{"nodes":12,"gnd":0,"parts":[
 {"id":"G1","k":"src","pins":[1,2],"p":{"v":230}},
 {"id":"G2","k":"src","pins":[3,0],"p":{"v":24}},
 {"id":"S1","k":"sw","pins":[3,4]},
 {"id":"S2","k":"sw","pins":[3,5]},
 {"id":"U1","k":"vfd","pins":[1,2,4,5,0,3,6,3,7],"p":{"v":230,"tup":2,"tdown":1,"set":1,"kw":0.75}},
 {"id":"H1","k":"lamp","pins":[6,0],"p":{"v":24}},
 {"id":"H2","k":"lamp","pins":[7,0],"p":{"v":24}}
]}"#;

#[test]
fn vfd_ramp_ready_and_undervoltage() {
    let mut e = Elec::new(VFD).unwrap();
    e.advance_to(0.1).unwrap();
    assert!(e.part("U1").unwrap().ready && on(&e, "H1"));
    e.set("S1", "closed", 1.0).unwrap(); // forward
    e.advance_to(1.1).unwrap();
    assert!((e.part("U1").unwrap().speed - 0.5).abs() < 1e-9, "half speed after 1 s of a 2 s ramp");
    e.advance_to(3.0).unwrap();
    let u = e.part("U1").unwrap();
    assert!((u.speed - 1.0).abs() < 1e-12 && u.at_speed && on(&e, "H2"));
    let log = e.take_log();
    assert!((log_time(&log, "U1", "at speed")[0] - 2.1).abs() < 1e-9);
    // reverse: down at the 1 s ramp, then up at 2 s
    e.set("S1", "closed", 0.0).unwrap();
    e.set("S2", "closed", 1.0).unwrap();
    e.advance_to(3.0).unwrap();
    e.advance_to(10.0).unwrap();
    let log = e.take_log();
    let t = log_time(&log, "U1", "at speed");
    assert!((t[0] - 6.0).abs() < 1e-9, "reverse at speed at {t:?}");
    assert!((e.part("U1").unwrap().speed + 1.0).abs() < 1e-12);
    // supply lost while running: fault, does not restart when the supply returns
    e.set("G1", "closed", 0.0).unwrap();
    e.advance_to(10.5).unwrap();
    assert!(e.part("U1").unwrap().fault.is_some() && !on(&e, "H1"));
    e.set("G1", "closed", 1.0).unwrap();
    e.advance_to(11.0).unwrap();
    assert!(!e.part("U1").unwrap().ready);
    e.set("U1", "reset", 1.0).unwrap();
    e.advance_to(11.0).unwrap();
    assert!(e.part("U1").unwrap().ready);
    let s: Value = st(&e);
    assert!(s["parts"]["U1"]["ready"].as_bool().unwrap());
}

// servo: L N EN IN1 IN2 COM RA RC PA PC
fn servo_net(ef: f64) -> String {
    format!(
        r#"{{"nodes":12,"gnd":0,"parts":[
 {{"id":"G1","k":"src","pins":[1,2],"p":{{"v":230}}}},
 {{"id":"G2","k":"src","pins":[3,0],"p":{{"v":24}}}},
 {{"id":"S1","k":"sw","pins":[3,4]}},
 {{"id":"S2","k":"sw","pins":[3,5]}},
 {{"id":"S3","k":"sw","pins":[3,6]}},
 {{"id":"A1","k":"servo","pins":[1,2,4,5,6,0,3,7,3,8],"p":{{"v":230,"vmax":0.5,"amax":2,"tau":0.01,"efmax":{ef},"pos1":0.2,"pos2":0}}}},
 {{"id":"H1","k":"lamp","pins":[8,0],"p":{{"v":24}}}}
]}}"#
    )
}

#[test]
fn servo_moves_and_reports_in_position() {
    let mut e = Elec::new(&servo_net(0.01)).unwrap();
    e.set("S1", "closed", 1.0).unwrap();
    e.advance_to(0.1).unwrap();
    assert!(e.part("A1").unwrap().enabled);
    e.set("S2", "closed", 1.0).unwrap();
    e.advance_to(2.0).unwrap();
    let a = e.part("A1").unwrap();
    assert!((a.x - 0.2).abs() < 0.0005, "x {}", a.x);
    assert!(a.in_pos && on(&e, "H1"));
    let log = e.take_log();
    let t = log_time(&log, "A1", "in position");
    // trapezoid: 0.25 s accel, 0.15 s cruise, 0.25 s decel = 0.65 s, plus the lag settling within 0.5 mm
    println!("in position at {t:?}");
    let t = *t.last().unwrap(); // the first one is at 0 s, where it was enabled standing at position 2
    assert!(t > 0.1 + 0.64 && t < 0.1 + 0.75, "in position at {t}");
    e.set("S2", "closed", 0.0).unwrap();
    e.set("S3", "closed", 1.0).unwrap();
    e.advance_to(4.0).unwrap();
    assert!(e.part("A1").unwrap().x.abs() < 0.0005);
}

#[test]
fn servo_following_error_fault() {
    let mut e = Elec::new(&servo_net(0.002)).unwrap();
    e.set("S1", "closed", 1.0).unwrap();
    e.set("S2", "closed", 1.0).unwrap();
    e.advance_to(2.0).unwrap();
    let a = e.part("A1").unwrap();
    assert!(a.fault.as_deref().unwrap_or("").contains("following error"), "{:?}", a.fault);
    assert!(!a.enabled && !a.in_pos);
}

#[test]
fn bad_netlists_are_rejected() {
    assert!(Elec::new(r#"{"nodes":2,"parts":[{"id":"X","k":"what","pins":[0,1]}]}"#).err().unwrap().contains("unknown"));
    assert!(Elec::new(r#"{"nodes":2,"parts":[{"id":"X","k":"res","pins":[0,5]}]}"#).err().unwrap().contains("outside"));
    assert!(Elec::new(r#"{"nodes":2,"parts":[{"id":"X","k":"vfd","pins":[0,1]}]}"#).err().unwrap().contains("needs 9"));
}

// 0.8: diodes. Forward: the lamp lights with 0.7 V less; reversed: nothing flows.
#[test]
fn diode_forward_and_reverse() {
    let fwd = r#"{"nodes":3,"gnd":0,"parts":[
 {"id":"G1","k":"src","pins":[1,0],"p":{"v":24}},
 {"id":"V1","k":"diode","pins":[1,2]},
 {"id":"H1","k":"lamp","pins":[2,0],"p":{"v":24,"w":1.2}}]}"#;
    let mut e = Elec::new(fwd).unwrap();
    e.advance_to(0.1).unwrap();
    let s = st(&e);
    assert!(on(&e, "V1") && on(&e, "H1"), "forward diode conducts: {s}");
    let u = s["parts"]["H1"]["u"].as_f64().unwrap();
    assert!((u - 23.3).abs() < 0.05, "lamp gets 24 V minus the 0.7 V drop, got {u}");
    let rev = fwd.replace(r#""pins":[1,2]}"#, r#""pins":[2,1]}"#);
    let mut e = Elec::new(&rev).unwrap();
    e.advance_to(0.1).unwrap();
    assert!(!on(&e, "V1") && !on(&e, "H1"), "reversed diode blocks");
    assert!(st(&e)["parts"]["H1"]["u"].as_f64().unwrap().abs() < 0.01);
}

// blocking diodes as an OR: either button lights the shared lamp, and neither button's own lamp lights from the other
#[test]
fn diode_or_does_not_back_feed() {
    let net = r#"{"nodes":5,"gnd":0,"parts":[
 {"id":"G1","k":"src","pins":[1,0],"p":{"v":24}},
 {"id":"S1","k":"sw","pins":[1,2]},
 {"id":"S2","k":"sw","pins":[1,3]},
 {"id":"H1","k":"lamp","pins":[2,0],"p":{"v":24,"w":1.2}},
 {"id":"H2","k":"lamp","pins":[3,0],"p":{"v":24,"w":1.2}},
 {"id":"V1","k":"diode","pins":[2,4]},
 {"id":"V2","k":"diode","pins":[3,4]},
 {"id":"H3","k":"lamp","pins":[4,0],"p":{"v":24,"w":1.2}}]}"#;
    let mut e = Elec::new(net).unwrap();
    e.advance_to(0.1).unwrap();
    assert!(!on(&e, "H3"));
    e.set("S1", "closed", 1.0).unwrap();
    e.advance_to(0.2).unwrap();
    assert!(on(&e, "H1") && on(&e, "H3") && !on(&e, "H2"), "S1: H1 and H3 on, H2 off: {}", st(&e));
    e.set("S1", "closed", 0.0).unwrap();
    e.set("S2", "closed", 1.0).unwrap();
    e.advance_to(0.3).unwrap();
    assert!(on(&e, "H2") && on(&e, "H3") && !on(&e, "H1"), "S2: H2 and H3 on, H1 off: {}", st(&e));
    e.set("S2", "closed", 0.0).unwrap();
    e.advance_to(0.4).unwrap();
    assert!(!on(&e, "H3") && !on(&e, "V1") && !on(&e, "V2"));
}

// 0.8: latching (impulse) relay, flasher, ganged poles, live resistance
fn relay_net(timer: &str) -> String {
    format!(r#"{{"nodes":4,"gnd":0,"parts":[
 {{"id":"G1","k":"src","pins":[1,0],"p":{{"v":24}}}},
 {{"id":"S1","k":"sw","pins":[1,2]}},
 {{"id":"K1","k":"coil","tag":"K1","pins":[2,0],"p":{{"v":24,"w":2,"timer":"{timer}","delay":0.5}}}},
 {{"id":"K1a","k":"contact","tag":"K1","pins":[1,3]}},
 {{"id":"H1","k":"lamp","pins":[3,0],"p":{{"v":24,"w":1.2}}}}
]}}"#)
}

#[test]
fn latching_relay_toggles_on_each_pulse() {
    let mut e = Elec::new(&relay_net("latch")).unwrap();
    e.advance_to(0.1).unwrap();
    assert!(!on(&e, "H1"));
    e.set("S1", "closed", 1.0).unwrap();
    e.advance_to(0.2).unwrap();
    e.set("S1", "closed", 0.0).unwrap();
    e.advance_to(0.5).unwrap();
    assert!(on(&e, "H1"), "first pulse latches on");
    e.set("S1", "closed", 1.0).unwrap();
    e.advance_to(0.6).unwrap();
    e.set("S1", "closed", 0.0).unwrap();
    e.advance_to(1.0).unwrap();
    assert!(!on(&e, "H1"), "second pulse latches off");
}

#[test]
fn flasher_toggles_while_energised() {
    let mut e = Elec::new(&relay_net("flash")).unwrap();
    e.set("S1", "closed", 1.0).unwrap();
    e.advance_to(0.2).unwrap();
    assert!(on(&e, "H1"));
    e.advance_to(0.7).unwrap();
    assert!(!on(&e, "H1"), "off after one period");
    e.advance_to(1.2).unwrap();
    assert!(on(&e, "H1"), "on again");
    e.set("S1", "closed", 0.0).unwrap();
    e.advance_to(2.0).unwrap();
    assert!(!on(&e, "H1"), "stops when de-energised");
}

#[test]
fn ganged_breaker_poles_trip_together_and_res_changes() {
    let net = r#"{"nodes":4,"gnd":0,"parts":[
 {"id":"G1","k":"src","pins":[1,0],"p":{"v":230}},
 {"id":"Q1a","k":"breaker","pins":[1,2],"p":{"in":2,"gang":"Q1"}},
 {"id":"Q1b","k":"breaker","pins":[1,3],"p":{"in":2,"gang":"Q1"}},
 {"id":"R1","k":"res","pins":[2,0],"p":{"r":1}},
 {"id":"R2","k":"res","pins":[3,0],"p":{"r":10000}}
]}"#;
    let mut e = Elec::new(net).unwrap();
    e.advance_to(0.5).unwrap();
    assert!(e.part("Q1a").unwrap().trip && e.part("Q1b").unwrap().trip, "short on one pole opens both");
    let net2 = r#"{"nodes":2,"gnd":0,"parts":[{"id":"G1","k":"src","pins":[1,0],"p":{"v":10}},{"id":"R1","k":"res","pins":[1,0],"p":{"r":100}}]}"#;
    let mut e = Elec::new(net2).unwrap();
    e.advance_to(0.1).unwrap();
    let i0 = e.part("R1").unwrap().i;
    e.set("R1", "r", 50.0).unwrap();
    e.advance_to(0.2).unwrap();
    let i1 = e.part("R1").unwrap().i;
    assert!((i0 - 0.1).abs() < 1e-3 && (i1 - 0.2).abs() < 1e-3, "{i0} {i1}");
}
