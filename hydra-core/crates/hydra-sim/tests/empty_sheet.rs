// An empty sheet (nothing with a pressure or a position) must run without a panic. Found by the M6 save/open check:
// the solver's sparsity probe panicked on a system with no equations, which aborts the whole WebAssembly engine.
use hydra_sim::Engine;

#[test]
fn empty_sheet_runs() {
    let js = r#"{"n":0,"medium":[],"vol":[],"deg":[],"els":[],"settings":{"beta":1400000000,"rho":870,"pilotAuto":true,"nu40":46,"temp":40,"tol":0.000001,"hmax":0.001}}"#;
    let mut e = Engine::from_json(js).expect("empty sheet loads");
    e.run(0.5).expect("empty sheet runs");
    e.run(0.5).expect("and keeps running");
    assert!((e.t - 1.0).abs() < 1e-9, "clock at {}", e.t);
}
