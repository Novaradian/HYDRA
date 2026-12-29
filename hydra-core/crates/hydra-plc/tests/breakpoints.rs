use hydra_plc::{compile, V};

// line numbers count from 1 in the source text below
const SRC: &str = "FUNCTION_BLOCK Acc
VAR_INPUT x : INT; END_VAR
VAR_OUTPUT total : INT; END_VAR
total := total + x;
END_FUNCTION_BLOCK
PROGRAM Main
VAR i, n, s : INT; a : Acc; t1 : TON; q : BOOL; END_VAR
n := n + 1;
FOR i := 1 TO 3 DO
  s := s + i;
END_FOR;
a(x := n);
t1(IN := TRUE, PT := T#20ms);
q := t1.Q;
END_PROGRAM";

fn plain(scans: &[f64]) -> Vec<(String, V)> {
    let mut vm = compile(SRC).unwrap();
    for &t in scans {
        vm.scan_at(t).unwrap();
    }
    ["N", "S", "Q"].iter().map(|k| (k.to_string(), vm.get(k).unwrap())).collect()
}

#[test]
fn statement_lines_are_listed() {
    let vm = compile(SRC).unwrap();
    assert_eq!(vm.break_lines(), vec![4, 8, 9, 10, 12, 13, 14]);
}

#[test]
fn pauses_mid_scan_and_resumes_to_the_same_result() {
    let scans = [0.0, 0.01, 0.02, 0.03];
    let mut vm = compile(SRC).unwrap();
    vm.set_breakpoints(&[10]); // inside the FOR loop
    vm.scan_at(0.0).unwrap();
    let (name, line, t) = vm.paused().expect("should stop at line 10");
    assert_eq!((name.as_str(), line, t), ("MAIN", 10, 0.0));
    assert_eq!(vm.get("N"), Some(V::I(1))); // line 8 ran
    assert_eq!(vm.get("S"), Some(V::I(0))); // line 10 not yet
    assert_eq!(vm.scans, 0); // the scan is not finished
    assert!(vm.scan_at(0.01).is_err(), "a new scan must not start while paused");
    // each resume runs one more pass of the loop and stops at line 10 again
    assert_eq!(vm.resume().unwrap(), false);
    assert_eq!(vm.get("S"), Some(V::I(1)));
    assert_eq!(vm.resume().unwrap(), false);
    assert_eq!(vm.get("S"), Some(V::I(3)));
    // without breakpoints the scan finishes
    vm.set_breakpoints(&[]);
    assert_eq!(vm.resume().unwrap(), true);
    assert!(vm.paused().is_none());
    assert_eq!(vm.scans, 1);
    for &t in &scans[1..] {
        vm.scan_at(t).unwrap();
    }
    let got: Vec<(String, V)> = ["N", "S", "Q"].iter().map(|k| (k.to_string(), vm.get(k).unwrap())).collect();
    assert_eq!(got, plain(&scans));
}

#[test]
fn stops_inside_a_function_block_and_keeps_scan_time() {
    let mut vm = compile(SRC).unwrap();
    vm.set_breakpoints(&[4, 14]);
    vm.scan_at(0.0).unwrap();
    let (name, line, _) = vm.paused().unwrap();
    assert_eq!((name.as_str(), line), ("ACC", 4));
    assert_eq!(vm.resume().unwrap(), false);
    assert_eq!(vm.paused().unwrap().1, 14);
    assert_eq!(vm.resume().unwrap(), true);
    // breakpoints in every scan: the TON still times from scan times, not from how long we were paused
    for &t in &[0.01, 0.02] {
        vm.scan_at(t).unwrap();
        assert_eq!(vm.paused().unwrap().2, t);
        while !vm.resume().unwrap() {}
    }
    assert_eq!(vm.get("Q"), Some(V::B(true)));
    assert_eq!(vm.scans, 3);
}

#[test]
fn abandon_drops_the_paused_scan() {
    let mut vm = compile(SRC).unwrap();
    vm.set_breakpoints(&[10]);
    vm.scan_at(0.0).unwrap();
    vm.abandon_pause();
    assert!(vm.paused().is_none());
    vm.set_breakpoints(&[]);
    vm.scan_at(0.01).unwrap();
    assert_eq!(vm.scans, 1);
}

#[test]
fn watchdog_still_counts_across_a_pause() {
    let src = "PROGRAM Main VAR i : INT; END_VAR
WHILE TRUE DO
  i := i + 1;
END_WHILE;
END_PROGRAM";
    let mut vm = compile(src).unwrap();
    vm.limit = 1000;
    vm.set_breakpoints(&[3]);
    vm.scan_at(0.0).unwrap();
    vm.set_breakpoints(&[]);
    let e = vm.resume().unwrap_err();
    assert!(e.contains("watchdog"), "{e}");
}
