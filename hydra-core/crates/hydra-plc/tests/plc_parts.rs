// 0.8 PLC logic added for the PLC cards: TONR, MUX, MOVE, ADD … EXPT as functions, SHL / SHR / ROL / ROR, NORM_X / SCALE_X
use hydra_plc::{compile, V};

fn r(vm: &hydra_plc::Vm, n: &str) -> f64 {
    match vm.get(n) {
        Some(V::R(x)) | Some(V::T(x)) => x,
        Some(V::I(i)) => i as f64,
        Some(V::B(b)) => b as i64 as f64,
        o => panic!("{n}: {o:?}"),
    }
}

#[test]
fn tonr_adds_up_and_keeps_its_time() {
    let src = "PROGRAM Main VAR i, rs, q : BOOL; t : TONR; et : TIME; END_VAR
      t(IN := i, PT := T#1s, R := rs); q := t.Q; et := t.ET; END_PROGRAM";
    let mut vm = compile(src).unwrap();
    vm.scan_at(0.0).unwrap();
    vm.set("i", V::B(true)).unwrap();
    vm.scan_at(0.1).unwrap(); // starts here
    vm.scan_at(0.5).unwrap(); // 0.4 s
    assert!((r(&vm, "et") - 0.4).abs() < 1e-9, "{}", r(&vm, "et"));
    vm.set("i", V::B(false)).unwrap();
    vm.scan_at(0.6).unwrap();
    vm.scan_at(2.0).unwrap(); // IN off: ET kept
    assert!((r(&vm, "et") - 0.4).abs() < 1e-9);
    assert_eq!(vm.get("q"), Some(V::B(false)));
    vm.set("i", V::B(true)).unwrap();
    vm.scan_at(2.1).unwrap(); // starts again
    vm.scan_at(2.6).unwrap(); // 0.4 + 0.5
    assert!((r(&vm, "et") - 0.9).abs() < 1e-9);
    vm.scan_at(2.75).unwrap(); // reaches 1 s (capped)
    assert_eq!(vm.get("q"), Some(V::B(true)));
    assert!((r(&vm, "et") - 1.0).abs() < 1e-9);
    vm.set("i", V::B(false)).unwrap();
    vm.scan_at(3.0).unwrap();
    assert_eq!(vm.get("q"), Some(V::B(true)), "Q stays until R");
    vm.set("rs", V::B(true)).unwrap();
    vm.scan_at(3.1).unwrap();
    assert_eq!((vm.get("q"), r(&vm, "et")), (Some(V::B(false)), 0.0));
}

#[test]
fn scaling_pair_and_math_functions() {
    let src = "PROGRAM Main VAR raw : INT := 13824; n, bar, b2, a, s, m, d, e, mo, mv : LREAL; k : INT; x : LREAL; w1, w2, w3, w4, w5 : WORD; END_VAR
      n := NORM_X(MIN := 0, VALUE := raw, MAX := 27648);
      bar := SCALE_X(MIN := 0.0, VALUE := n, MAX := 250.0);
      b2 := SCALE_X(0.0, NORM_X(5530, 16589, 27648), 100.0);
      a := ADD(1.5, 2, 3); s := SUB(10, 4.5); m := MUL(2, 3, 4); d := DIV(9.0, 2); e := EXPT(2, 10); mo := MOD(17, 5); mv := MOVE(42.5);
      x := MUX(k, 10.0, 20.0, 30.0);
      w1 := SHL(16#00F0, 4); w2 := SHR(IN := 16#00F0, N := 4); w3 := ROL(16#8001, 1); w4 := ROR(16#0001, 1); w5 := SHL(16#FFFF, 16);
    END_PROGRAM";
    let mut vm = compile(src).unwrap();
    vm.scan_at(0.0).unwrap();
    assert!((r(&vm, "n") - 0.5).abs() < 1e-12);
    assert!((r(&vm, "bar") - 125.0).abs() < 1e-9);
    assert!((r(&vm, "b2") - 50.0).abs() < 0.01, "4–20 mA counts 5530 … 27648: mid = 50 %");
    assert_eq!((r(&vm, "a"), r(&vm, "s"), r(&vm, "m"), r(&vm, "d")), (6.5, 5.5, 24.0, 4.5));
    assert_eq!((r(&vm, "e"), r(&vm, "mo"), r(&vm, "mv")), (1024.0, 2.0, 42.5));
    assert_eq!(r(&vm, "x"), 10.0);
    vm.set("k", V::I(2)).unwrap();
    vm.scan_at(0.01).unwrap();
    assert_eq!(r(&vm, "x"), 30.0);
    assert_eq!((r(&vm, "w1"), r(&vm, "w2"), r(&vm, "w3"), r(&vm, "w4"), r(&vm, "w5")), (3840.0, 15.0, 3.0, 32768.0, 0.0));
    vm.set("k", V::I(3)).unwrap();
    assert!(vm.scan_at(0.02).is_err(), "MUX index outside its inputs is a runtime fault");
}

#[test]
fn bad_arguments_are_compile_errors() {
    assert!(compile("PROGRAM P VAR x : LREAL; END_VAR x := NORM_X(1, 2); END_PROGRAM").is_err());
    assert!(compile("PROGRAM P VAR x : LREAL; END_VAR x := NORM_X(LO := 1, VALUE := 2, MAX := 3); END_PROGRAM").is_err());
    assert!(compile("PROGRAM P VAR x : LREAL; END_VAR x := SUB(1, 2, 3); END_PROGRAM").is_err());
}
