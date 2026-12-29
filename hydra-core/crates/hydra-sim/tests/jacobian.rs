// The solver's Jacobian (finite differences part by part over each part's own variables, assembled into the sparsity
// pattern built from the parts' node lists) against forward differences of the whole right-hand side with the same
// step per variable, column by column, at states taken from every corpus run. A part that reads a node it does not
// list (an entry missing from the pattern), a capacity or cavitation term left out of the assembly, or a part state
// derivative not wired to its row shows up as a column that disagrees. Both sides use the same step, so a kink of a
// part law inside the step (cracking points, band edges, the laminar transition) is seen the same way by both. Rows of
// oil nodes inside the cavitation band (below −0.90 bar) are left out: there the engine uses the gate's exact slope,
// which a 200 Pa difference across the gate's curved edge does not reproduce.
mod common;
use common::*;
use hydra_sim::Engine;

/// the engine's difference step for variable j (model.rs fd_h)
fn step(e: &Engine, j: usize, x: f64) -> f64 {
    if j < e.m.n {
        if e.m.hyd[j] {
            200f64.max(x.abs() * 1e-5)
        } else {
            5f64.max(x.abs() * 1e-5)
        }
    } else {
        1e-8 * (1.0 + x.abs())
    }
}

/// largest relative mismatch over the columns at the engine's current state: (mismatch, row, column)
fn mismatch(e: &Engine) -> (f64, usize, usize) {
    let m = &e.m;
    let nv = m.nv;
    let mut f0 = vec![0.0; nv];
    m.rhs(&e.y, e.t, &mut f0);
    let mut worst = (0.0, 0, 0);
    for j in 0..nv {
        let h = step(e, j, e.y[j]);
        let mut v = vec![0.0; nv];
        v[j] = 1.0;
        let mut jv = vec![0.0; nv];
        m.jac_mul(&e.y, e.t, &v, &mut jv);
        let mut yp = e.y.clone();
        yp[j] += h;
        let mut fp = vec![0.0; nv];
        m.rhs(&yp, e.t, &mut fp);
        let fd: Vec<f64> = fp.iter().zip(&f0).map(|(a, b)| (a - b) / h).collect();
        let norm = fd.iter().chain(jv.iter()).fold(0.0f64, |a, b| a.max(b.abs()));
        for i in 0..nv {
            if i < m.n && m.hyd[i] && e.y[i] < -0.90 * BAR {
                continue;
            }
            let d = (jv[i] - fd[i]).abs() / norm.max(1e-300);
            if d > worst.0 {
                worst = (d, i, j);
            }
        }
    }
    m.invalidate();
    worst
}

fn suite(name: &str) -> (usize, Vec<String>) {
    let mut checked = 0;
    let mut bad = vec![];
    for c in corpus(name) {
        let cn = c["name"].as_str().unwrap().to_string();
        let mut k = 0usize;
        let mut worst = (0.0, 0usize, 0usize, 0.0);
        replay(&c, |e| {
            k += 1;
            if k % 5 != 1 {
                return;
            }
            checked += 1;
            let (d, i, j) = mismatch(e);
            if d > worst.0 {
                worst = (d, i, j, e.t);
            }
        })
        .unwrap();
        // the two differ only by second-order terms of the part-by-part assembly (≪ 0.1 %); a missing entry gives 100 %
        if worst.0 > 1e-3 {
            bad.push(format!("{cn}: column {} off by {:.3} % of its largest entry in row {} at t = {:.3}", worst.2, worst.0 * 100.0, worst.1, worst.3));
        }
    }
    eprintln!("{name}: {checked} states, {} cases off", bad.len());
    (checked, bad)
}

#[test]
fn jacobian_matches_the_right_hand_side() {
    let mut all = vec![];
    let mut n = 0;
    for s in ["golden", "samples", "library"] {
        let (k, b) = suite(s);
        n += k;
        all.extend(b);
    }
    assert!(all.is_empty(), "{} of the corpus runs have a Jacobian that does not match the right-hand side ({n} states):\n{}", all.len(), all.join("\n"));
}
