//! The circuit as one ODE system: net flow and capacity per node, part derivatives, the sparse Jacobian
//! (finite differences over each part's own variables), root functions, and the cavitation gate.

use crate::*;

/// The circuit and its parts, shared by the solver's closures.
pub struct Model {
    pub els: Vec<El>,
    /// offset of each part's own states in y (after the node pressures)
    pub off: Vec<usize>,
    /// first root index of each part
    pub roff: Vec<usize>,
    pub n: usize,
    pub nv: usize,
    pub nr: usize,
    pub cb: Vec<f64>,
    pub hyd: Vec<bool>,
    pub ctx: RefCell<Ctx>,
    /// unique variables each part reads (node indices, then its own state indices)
    pub vars: Vec<Vec<usize>>,
    /// structural Jacobian entries (row, col)
    pub pat: Vec<(usize, usize)>,
    pub pidx: HashMap<(usize, usize), usize>,
    pub(crate) jac: RefCell<(Vec<f64>, f64, Vec<f64>, bool)>,
    pub n_rhs: Cell<u64>,
    pub n_jac: Cell<u64>,
    pub(crate) scratch: RefCell<Scratch>,
    /// 0.8: the oil's bulk modulus follows the pressure (fluid preset or entrained air): base capacities are
    /// vbase / Be(p) + cwall instead of the constant cb
    pub varb: bool,
    pub vbase: Vec<f64>,
    pub cwall: Vec<f64>,
    /// cavitation (vapour / air-release) limit, Pa gauge: −0.95 bar unless a fluid preset sets it
    pub cav_lo: Cell<f64>,
    pub env: Rc<Env>,
}

#[derive(Default)]
pub(crate) struct Scratch {
    f: Vec<f64>,
    c: Vec<f64>,
    out: Vec<f64>,
    out2: Vec<f64>,
    cap: Vec<f64>,
    d0: Vec<f64>,
    d1: Vec<f64>,
    xp: Vec<f64>,
}

impl Model {
    pub(crate) fn states<'a>(&self, k: usize, y: &'a [f64]) -> &'a [f64] {
        let e = &self.els[k];
        &y[self.n + self.off[k]..self.n + self.off[k] + e.ns]
    }

    /// net flow F and capacity C per node, part derivatives into dy[n..]
    pub(crate) fn eval(&self, ctx: &Ctx, y: &[f64], f: &mut [f64], c: &mut [f64], dy: &mut [f64], out: &mut Vec<f64>) {
        let n = self.n;
        f.iter_mut().for_each(|v| *v = 0.0);
        for i in 0..n {
            c[i] = self.cb[i];
        }
        if self.varb {
            for i in 0..n {
                if self.hyd[i] {
                    c[i] = self.vbase[i] / self.env.beta_at(y[i]) + self.cwall[i];
                }
            }
        }
        let pv = Pv(&y[..n]);
        for (k, e) in self.els.iter().enumerate() {
            let xs = self.states(k, y);
            if let Some(ff) = &e.f {
                out.clear();
                out.resize(e.nodes.len(), 0.0);
                ff(ctx, &pv, xs, out);
                for (a, &nn) in e.nodes.iter().enumerate() {
                    if nn >= 0 {
                        f[nn as usize] += out[a];
                    }
                }
            }
            if let Some(cf) = &e.cap {
                cf(ctx, &pv, xs, c);
            }
            if let Some(df) = &e.deriv {
                let o = n + self.off[k];
                df(ctx, &pv, xs, &mut dy[o..o + e.ns]);
            }
        }
    }

    pub fn rhs(&self, y: &[f64], t: f64, dy: &mut [f64]) {
        self.n_rhs.set(self.n_rhs.get() + 1);
        let mut ctx = self.ctx.borrow_mut();
        ctx.t = t;
        let mut s = self.scratch.borrow_mut();
        let Scratch { f, c, out, .. } = &mut *s;
        f.resize(self.n, 0.0);
        c.resize(self.n, 0.0);
        self.eval(&ctx, y, f, c, dy, out);
        let lo = self.cav_lo.get();
        for i in 0..self.n {
            dy[i] = f[i] / c[i];
            if self.hyd[i] && f[i] < 0.0 {
                dy[i] *= cav_at(y[i], lo).0;
            }
            if self.hyd[i] && y[i] < lo {
                dy[i] += (lo - y[i]) / CAV_TAU;
            }
        }
    }

    pub(crate) fn fd_h(&self, j: usize, x: f64) -> f64 {
        if j < self.n {
            if self.hyd[j] {
                (200.0f64).max(x.abs() * 1e-5)
            } else {
                (5.0f64).max(x.abs() * 1e-5)
            }
        } else {
            1e-8 * (1.0 + x.abs())
        }
    }

    /// Jacobian values at (y, t), part by part (finite differences over each part's own variables)
    pub(crate) fn jac_values(&self, y: &[f64], t: f64, vals: &mut [f64]) {
        self.n_jac.set(self.n_jac.get() + 1);
        vals.iter_mut().for_each(|v| *v = 0.0);
        let n = self.n;
        let mut ctx = self.ctx.borrow_mut();
        ctx.t = t;
        let ctx = &*ctx;
        let mut s = self.scratch.borrow_mut();
        let Scratch { f, c, out, out2, cap, d0, d1, xp } = &mut *s;
        f.resize(n, 0.0);
        c.resize(n, 0.0);
        let mut dyf = vec![0.0; self.nv];
        self.eval(ctx, y, f, c, &mut dyf, out);
        cap.clear();
        cap.resize(n, 0.0);
        xp.clear();
        xp.extend_from_slice(y);
        for (k, e) in self.els.iter().enumerate() {
            let vars = &self.vars[k];
            if vars.is_empty() {
                continue;
            }
            let o = n + self.off[k];
            // base values of this part
            let local = |xx: &[f64], out: &mut Vec<f64>, cap: &mut Vec<f64>, d: &mut Vec<f64>| {
                let pv = Pv(&xx[..n]);
                let xs = &xx[o..o + e.ns];
                out.clear();
                out.resize(e.nodes.len(), 0.0);
                if let Some(ff) = &e.f {
                    ff(ctx, &pv, xs, out);
                }
                if let Some(cf) = &e.cap {
                    for &nn in &e.nodes {
                        if nn >= 0 {
                            cap[nn as usize] = 0.0;
                        }
                    }
                    cf(ctx, &pv, xs, cap);
                }
                d.clear();
                d.resize(e.ns, 0.0);
                if let Some(df) = &e.deriv {
                    df(ctx, &pv, xs, d);
                }
            };
            let mut cap0 = vec![0.0; e.nodes.len()];
            local(xp, out, cap, d0);
            for (a, &nn) in e.nodes.iter().enumerate() {
                if nn >= 0 {
                    cap0[a] = cap[nn as usize];
                }
            }
            for &j in vars {
                let keep = xp[j];
                let h = self.fd_h(j, keep);
                xp[j] = keep + h;
                local(xp, out2, cap, d1);
                xp[j] = keep;
                // node rows
                let mut seen: Vec<i32> = vec![];
                for (a, &nn) in e.nodes.iter().enumerate() {
                    if nn < 0 || seen.contains(&nn) {
                        continue;
                    }
                    seen.push(nn);
                    let i = nn as usize;
                    // sum over every slot of this node (a node listed twice)
                    let mut df = 0.0;
                    for (b, &mm) in e.nodes.iter().enumerate() {
                        if mm == nn {
                            df += (out2[b] - out[b]) / h;
                        }
                    }
                    let dc = if e.cap.is_some() { (cap[i] - cap0[a]) / h } else { 0.0 };
                    let v = df / c[i] - f[i] / (c[i] * c[i]) * dc;
                    if let Some(&p) = self.pidx.get(&(i, j)) {
                        vals[p] += v;
                    }
                }
                for r in 0..e.ns {
                    if let Some(&p) = self.pidx.get(&(o + r, j)) {
                        vals[p] += (d1[r] - d0[r]) / h;
                    }
                }
            }
        }
        if self.varb {
            // the base capacity's own change with pressure: d(F/C)/dp gets −F/C² · dC/dp on the diagonal
            for i in 0..n {
                if !self.hyd[i] || f[i] == 0.0 {
                    continue;
                }
                let h = self.fd_h(i, y[i]);
                let c1 = self.vbase[i] / self.env.beta_at(y[i] + h) + self.cwall[i];
                let dc = (c1 - c[i]) / h;
                if let Some(&p) = self.pidx.get(&(i, i)) {
                    vals[p] -= f[i] / (c[i] * c[i]) * dc;
                }
            }
        }
        self.cav_rows(y, f, c, vals);
    }

    /// rows of oil nodes being drained near vacuum: scale by the cavitation gate, add its slope on the diagonal
    pub(crate) fn cav_rows(&self, y: &[f64], f: &[f64], c: &[f64], vals: &mut [f64]) {
        let lo = self.cav_lo.get();
        for (p, &(i, j)) in self.pat.iter().enumerate() {
            if i < self.n && self.hyd[i] && f[i] < 0.0 {
                let (g, dg) = cav_at(y[i], lo);
                if g < 1.0 {
                    vals[p] *= g;
                    if j == i {
                        vals[p] += f[i] / c[i] * dg;
                    }
                }
            }
            if i < self.n && j == i && self.hyd[i] && y[i] < lo {
                vals[p] -= 1.0 / CAV_TAU;
            }
        }
    }

    pub fn jac_mul(&self, y: &[f64], t: f64, v: &[f64], out: &mut [f64]) {
        let mut jc = self.jac.borrow_mut();
        let (jy, jt, vals, ok) = &mut *jc;
        if !*ok || *jt != t || jy.as_slice() != y {
            jy.clear();
            jy.extend_from_slice(y);
            *jt = t;
            vals.resize(self.pat.len(), 0.0);
            self.jac_values(y, t, vals);
            *ok = true;
        }
        out.iter_mut().for_each(|x| *x = 0.0);
        for (p, &(i, j)) in self.pat.iter().enumerate() {
            out[i] += vals[p] * v[j];
        }
    }

    pub fn invalidate(&self) {
        self.jac.borrow_mut().3 = false;
    }

    pub fn roots(&self, y: &[f64], t: f64, g: &mut [f64]) {
        let mut ctx = self.ctx.borrow_mut();
        ctx.t = t;
        let pv = Pv(&y[..self.n]);
        g.iter_mut().for_each(|v| *v = 1.0);
        for (k, e) in self.els.iter().enumerate() {
            if e.nr == 0 {
                continue;
            }
            if let Some(rf) = &e.roots {
                let r = self.roff[k];
                rf(&ctx, &pv, self.states(k, y), &mut g[r..r + e.nr]);
            }
        }
    }
}

/// Oil cannot be pulled below vacuum. As in v0.8.0 (which clamped a node at −0.95 bar gauge), a node that is
/// being drained stops falling between −0.90 and −0.95 bar: the gate scales its pressure fall to zero there.
/// The cavity is not refilled later (the same simplification as v0.8.0). Returns (gate, d gate / d p).
/// A step that still lands below −0.95 bar (a BDF predictor can overshoot the flat gate) is pulled back up by a
/// fast first-order term (time constant CAV_TAU), so a node never ends below the vapour limit.
pub const CAV_P: f64 = -0.95 * BAR;
pub const CAV_TAU: f64 = 2e-4;
pub fn cav(p: f64) -> (f64, f64) {
    cav_at(p, -0.95 * BAR)
}
/// the cavitation gate below the limit `lo` (Pa gauge): the 0.8 gate for lo = −0.95 bar
pub fn cav_at(p: f64, lo: f64) -> (f64, f64) {
    let w = 0.05 * BAR;
    let u = (p - lo) / w;
    if u >= 1.0 {
        (1.0, 0.0)
    } else if u <= 0.0 {
        (0.0, 0.0)
    } else {
        (u * u * (3.0 - 2.0 * u), 6.0 * u * (1.0 - u) / w)
    }
}
