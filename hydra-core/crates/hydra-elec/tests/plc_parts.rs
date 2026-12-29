// 0.8: a PLC analog output channel is a source whose voltage the host sets during the run ("v")
use hydra_elec::Elec;
use serde_json::Value;

#[test]
fn analog_output_voltage_follows_the_host() {
    // AO channel (plc_out, 0 V at start) into a 10 kΩ input; a src the host changes too
    let net = r#"{"nodes":3,"gnd":0,"parts":[
      {"id":"AO0","k":"plc_out","pins":[1],"p":{"v":0,"closed":true}},
      {"id":"RIN","k":"res","pins":[1,0],"p":{"r":10000}},
      {"id":"G","k":"src","pins":[2,0],"p":{"v":24}},
      {"id":"R2","k":"res","pins":[2,0],"p":{"r":1000}}]}"#;
    let mut e = Elec::new(net).unwrap();
    e.advance_to(0.1).unwrap();
    e.set("AO0", "v", 7.5).unwrap();
    e.set("G", "v", 12.0).unwrap();
    e.advance_to(0.2).unwrap();
    let s: Value = serde_json::from_str(&e.state_json()).unwrap();
    let v1 = s["v"][1].as_f64().unwrap();
    let v2 = s["v"][2].as_f64().unwrap();
    assert!((v1 - 7.5).abs() < 0.01, "AO node {v1}");
    assert!((v2 - 12.0).abs() < 0.05, "src node {v2}");
    let i = s["parts"]["RIN"]["i"].as_f64().unwrap();
    assert!((i - 7.5e-4).abs() < 1e-6, "{i}");
    assert!(e.set("RIN", "v", 3.0).is_ok(), "v on a resistor is ignored, not an error");
}

#[test]
fn output_current_is_reported() {
    // a PLC output into 10 Ω: 24 V / (10 + 0.1) Ω ≈ 2.38 A; switched off: 0
    let net = r#"{"nodes":2,"gnd":0,"parts":[
      {"id":"Q","k":"plc_out","pins":[1],"p":{"v":24,"closed":true}},
      {"id":"R","k":"res","pins":[1,0],"p":{"r":10}}]}"#;
    let mut e = Elec::new(net).unwrap();
    e.advance_to(0.1).unwrap();
    let s: Value = serde_json::from_str(&e.state_json()).unwrap();
    let i = s["parts"]["Q"]["i"].as_f64().unwrap();
    assert!((i - 24.0 / 10.1).abs() < 0.01, "{i}");
    e.set("Q", "closed", 0.0).unwrap();
    e.advance_to(0.2).unwrap();
    let s: Value = serde_json::from_str(&e.state_json()).unwrap();
    assert_eq!(s["parts"]["Q"]["i"].as_f64().unwrap(), 0.0);
}
