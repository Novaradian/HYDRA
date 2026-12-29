use hydra_plc::{compile, V};

fn run(src: &str, scans: &[f64]) -> hydra_plc::Vm {
    let mut vm = compile(src).unwrap_or_else(|e| panic!("compile: {e:?}"));
    for &t in scans {
        vm.scan_at(t).unwrap();
    }
    vm
}

#[test]
fn ton_fires_at_preset() {
    let src = "PROGRAM Main VAR start : BOOL; t1 : TON; out : BOOL; END_VAR
      t1(IN := start, PT := T#500ms); out := t1.Q; END_PROGRAM";
    let mut vm = compile(src).unwrap();
    vm.scan_at(0.0).unwrap();
    assert_eq!(vm.get("out"), Some(V::B(false)));
    vm.set("start", V::B(true)).unwrap();
    vm.scan_at(0.1).unwrap();
    vm.scan_at(0.59).unwrap();
    assert_eq!(vm.get("out"), Some(V::B(false)));
    assert_eq!(vm.get("t1.ET").is_none(), true); // FB members are not host variables
    vm.scan_at(0.6).unwrap();
    assert_eq!(vm.get("out"), Some(V::B(true)));
    vm.set("start", V::B(false)).unwrap();
    vm.scan_at(0.7).unwrap();
    assert_eq!(vm.get("out"), Some(V::B(false)));
}

#[test]
fn tof_tp_and_triggers() {
    let src = "PROGRAM Main VAR i : BOOL; a : TOF; b : TP; r : R_TRIG; f : F_TRIG; qa, qb : BOOL; nr, nf : INT; END_VAR
      a(IN := i, PT := T#1s); qa := a.Q;
      b(IN := i, PT := T#200ms); qb := b.Q;
      r(CLK := i); IF r.Q THEN nr := nr + 1; END_IF;
      f(CLK := i); IF f.Q THEN nf := nf + 1; END_IF;
    END_PROGRAM";
    let mut vm = compile(src).unwrap();
    vm.scan_at(0.0).unwrap();
    vm.set("i", V::B(true)).unwrap();
    vm.scan_at(0.1).unwrap();
    assert_eq!((vm.get("qa"), vm.get("qb")), (Some(V::B(true)), Some(V::B(true))));
    vm.scan_at(0.31).unwrap();
    assert_eq!(vm.get("qb"), Some(V::B(false)));
    vm.set("i", V::B(false)).unwrap();
    vm.scan_at(0.5).unwrap();
    assert_eq!(vm.get("qa"), Some(V::B(true)));
    vm.scan_at(1.49).unwrap();
    assert_eq!(vm.get("qa"), Some(V::B(true)));
    vm.scan_at(1.5).unwrap();
    assert_eq!(vm.get("qa"), Some(V::B(false)));
    assert_eq!((vm.get("nr"), vm.get("nf")), (Some(V::I(1)), Some(V::I(1))));
}

#[test]
fn counters() {
    let src = "PROGRAM Main VAR p : BOOL; rst : BOOL; c : CTU; d : CTD; done : BOOL; n : INT; END_VAR
      c(CU := p, R := rst, PV := 3); done := c.Q; n := c.CV;
      d(CD := p, LD := rst, PV := 2);
    END_PROGRAM";
    let mut vm = compile(src).unwrap();
    let mut t = 0.0;
    for _ in 0..3 {
        vm.set("p", V::B(true)).unwrap();
        t += 0.1;
        vm.scan_at(t).unwrap();
        vm.set("p", V::B(false)).unwrap();
        t += 0.1;
        vm.scan_at(t).unwrap();
    }
    assert_eq!(vm.get("n"), Some(V::I(3)));
    assert_eq!(vm.get("done"), Some(V::B(true)));
    vm.set("rst", V::B(true)).unwrap();
    vm.scan_at(t + 0.1).unwrap();
    assert_eq!(vm.get("n"), Some(V::I(0)));
}

#[test]
fn control_flow_and_arrays() {
    let src = "PROGRAM Main VAR a : ARRAY[1..5] OF INT := [1,2,3,4,5]; s, k, w, c : INT; x : REAL; st : STRING; END_VAR
      s := 0;
      FOR k := 1 TO 5 DO s := s + a[k]; END_FOR;
      FOR k := 5 TO 1 BY -2 DO a[k] := 0; END_FOR;
      w := 0; WHILE w < 100 DO w := w + 7; IF w > 50 THEN EXIT; END_IF; END_WHILE;
      REPEAT c := c + 1; UNTIL c >= 3 END_REPEAT;
      CASE s OF 1..10: x := 1.0; 15: x := 2.5; ELSE x := -1.0; END_CASE;
      st := CONCAT('n=', INT_TO_STRING(s));
    END_PROGRAM";
    let vm = run(src, &[0.0]);
    assert_eq!(vm.get("s"), Some(V::I(15)));
    assert_eq!(vm.get("w"), Some(V::I(56)));
    assert_eq!(vm.get("c"), Some(V::I(3)));
    assert_eq!(vm.get("x"), Some(V::R(2.5)));
    assert_eq!(vm.get("st"), Some(V::S("n=15".into())));
}

#[test]
fn user_fb_and_function() {
    let src = "
    FUNCTION Sq : REAL VAR_INPUT v : REAL; END_VAR Sq := v * v; END_FUNCTION
    FUNCTION_BLOCK Blink
      VAR_INPUT en : BOOL; half : TIME; END_VAR
      VAR_OUTPUT q : BOOL; END_VAR
      VAR t : TON; END_VAR
      t(IN := en AND NOT t.Q, PT := half);
      IF t.Q THEN q := NOT q; END_IF;
    END_FUNCTION_BLOCK
    PROGRAM Main VAR b : ARRAY[0..1] OF Blink; y : REAL; lamp, lamp2 : BOOL; END_VAR
      b[0](en := TRUE, half := T#100ms, q => lamp);
      b[1](en := FALSE, half := T#100ms);
      lamp2 := b[1].q;
      y := Sq(3.0) + Sq(v := 1.5);
    END_PROGRAM";
    let mut vm = compile(src).unwrap();
    let mut toggles = 0;
    let mut last = false;
    for k in 0..=100 {
        vm.scan_at(k as f64 * 0.01).unwrap();
        let l = vm.get("lamp").unwrap().b();
        if l != last { toggles += 1; last = l; }
    }
    // on at 0.10, reset scan, restart at 0.12: a toggle every 0.12 s -> 0.10, 0.22 ... 0.94
    assert_eq!(toggles, 8);
    assert_eq!(vm.get("lamp2"), Some(V::B(false)));
    assert_eq!(vm.get("y"), Some(V::R(11.25)));
}

#[test]
fn globals_at_and_vars_json() {
    let src = "VAR_GLOBAL speed : REAL := 2.0; END_VAR
      PROGRAM Main VAR sw AT %IX0.0 : BOOL; out AT %QX0.1 : BOOL; END_VAR
        out := sw; speed := speed * 2.0; END_PROGRAM";
    let mut vm = compile(src).unwrap();
    vm.set("%IX0.0", V::B(true)).unwrap();
    vm.scan_at(0.0).unwrap();
    assert_eq!(vm.get("%QX0.1"), Some(V::B(true)));
    assert_eq!(vm.get("speed"), Some(V::R(4.0)));
    let j = vm.vars_json();
    assert!(j.contains("\"%QX0.1\""), "{j}");
}

#[test]
fn pid_pt1_ramp() {
    let src = "PROGRAM Main VAR p : PT1; r : RAMP; c : PID; a, b, u : REAL; END_VAR
      p(IN := 10.0, T := T#1s); a := p.OUT;
      r(IN := 10.0, RATE := 2.0); b := r.OUT;
      c(SP := 5.0, PV := 0.0, KP := 2.0, TI := T#1s, TD := T#0s, LO := 0.0, HI := 100.0); u := c.OUT;
    END_PROGRAM";
    let mut vm = compile(src).unwrap();
    // first scan with IN = 10 initialises PT1/RAMP to the input; check the dynamics after a step in a second program
    vm.scan_at(0.0).unwrap();
    assert_eq!(vm.get("a"), Some(V::R(10.0)));
    vm.scan_at(1.0).unwrap();
    // PID: P = 10, I after 1 s = 2*5*1/1 = 10
    assert!((vm.get("u").unwrap().f() - 20.0).abs() < 1e-9);
    let src2 = "PROGRAM Main VAR p : PT1; r : RAMP; x, a, b : REAL; END_VAR
      p(IN := x, T := T#1s); a := p.OUT; r(IN := x, RATE := 2.0); b := r.OUT; END_PROGRAM";
    let mut vm = compile(src2).unwrap();
    vm.scan_at(0.0).unwrap();
    vm.set("x", V::R(10.0)).unwrap();
    for k in 1..=100 { vm.scan_at(k as f64 * 0.01).unwrap(); }
    let a = vm.get("a").unwrap().f();
    assert!((a - 10.0 * (1.0 - (-1.0f64).exp())).abs() < 1e-6, "pt1 {a}");
    assert!((vm.get("b").unwrap().f() - 2.0).abs() < 1e-9);
}

#[test]
fn errors_have_line_numbers() {
    let e = compile("PROGRAM Main VAR a : INT; END_VAR\n a := b + 1;\nEND_PROGRAM").err().unwrap();
    assert!(e[0].contains("line 2") && e[0].contains("unknown variable B"), "{e:?}");
    let e = compile("PROGRAM Main VAR a : INT END_VAR END_PROGRAM").err().unwrap();
    assert!(e[0].contains("line 1"), "{e:?}");
    let e = compile("PROGRAM Main VAR a : FOO; END_VAR END_PROGRAM").err().unwrap();
    assert!(e[0].contains("unknown type FOO"), "{e:?}");
    // runtime: index out of range and watchdog
    let mut vm = compile("PROGRAM Main VAR a : ARRAY[1..3] OF INT; i : INT := 4; END_VAR\n\n a[i] := 1; END_PROGRAM").unwrap();
    let e = vm.scan_at(0.0).err().unwrap();
    assert!(e.contains("line 3") && e.contains("outside"), "{e}");
    let mut vm = compile("PROGRAM Main VAR x : INT; END_VAR WHILE TRUE DO x := x + 1; END_WHILE; END_PROGRAM").unwrap();
    let e = vm.scan_at(0.0).err().unwrap();
    assert!(e.contains("watchdog"), "{e}");
    let mut vm = compile("PROGRAM Main VAR x, y : INT; END_VAR x := 1 / y; END_PROGRAM").unwrap();
    assert!(vm.scan_at(0.0).err().unwrap().contains("division by zero"));
}

#[test]
fn host_io_names_and_sample_program() {
    // the s_sequence sample's program (v0.8.0 kept it as text only): END_IF without ';' and undeclared I/O names
    let src = "PROGRAM Sequence\nVAR step : INT := 0; END_VAR\nCASE step OF\n  0: IF Start THEN Y1 := TRUE; step := 1; END_IF\n  1: IF a1 THEN Y3 := TRUE; step := 2; END_IF\n  2: IF b1 THEN Y1 := FALSE; Y2 := TRUE; step := 3; END_IF\n  3: IF a0 THEN Y3 := FALSE; Y4 := TRUE; step := 4; END_IF\n  4: IF b0 THEN Y2 := FALSE; Y4 := FALSE; step := 0; END_IF\nEND_CASE\nEND_PROGRAM";
    let ext: Vec<(String, String)> = ["Start", "a0", "a1", "b0", "b1", "Y1", "Y2", "Y3", "Y4"].iter().map(|n| (n.to_string(), "BOOL".to_string())).collect();
    let mut vm = hydra_plc::compile_with(src, &ext).unwrap_or_else(|e| panic!("{e:?}"));
    vm.scan_at(0.0).unwrap();
    assert_eq!(vm.get("Y1"), Some(V::B(false)));
    vm.set("Start", V::B(true)).unwrap();
    vm.scan_at(0.01).unwrap();
    assert_eq!(vm.get("Y1"), Some(V::B(true)));
    assert_eq!(vm.get("step"), Some(V::I(1)));
    // a missing name is still an error, with its line
    let e = hydra_plc::compile_with("PROGRAM P\nVAR END_VAR\nQ := Nope;\nEND_PROGRAM", &[("Q".into(), "BOOL".into())]).err().unwrap();
    assert!(e[0].contains("line 3") && e[0].contains("NOPE"), "{e:?}");
}
