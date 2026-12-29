//! Model assembly: builds every part, the node capacities, the state vector, the sparsity pattern of the
//! Jacobian, tolerances and the thermal model, then settles the discrete states and starts the solver.

use crate::*;

impl Engine {
    pub fn from_json(js: &str) -> Result<Engine, String> {
        let c: Circuit = serde_json::from_str(js).map_err(|e| format!("circuit: {}", e))?;
        Engine::new(&c)
    }

    pub fn new(c: &Circuit) -> Result<Engine, String> {
        let st = c.settings.clone();
        let mut b = Build::new(c);
        let els = b.all();
        let issues = b.issues.clone();
        let hyd = b.hyd.clone();
        let env = b.env.clone();
        let n = c.n;
        let mut cb = vec![0.0; n];
        // 0.8 technical preferences: drawn lines of a chosen material add their wall's elasticity; a fluid preset or
        // entrained air makes the oil's bulk modulus follow the pressure (Model::eval); a gas law sets the air chambers
        let wall = st.lmat.as_deref().and_then(hydra_physics::props::line::wall_modulus);
        let mut vbase = vec![0.0; n];
        let mut cwall = vec![0.0; n];
        for i in 0..n {
            let v = c.vol.get(i).copied().unwrap_or(0.0) + if hyd[i] { 2e-5 } else { 4e-6 };
            cb[i] = if hyd[i] { v / st.beta } else { v / (KAP * RT) };
            vbase[i] = v;
            if hyd[i] {
                if let Some(kw) = wall {
                    cwall[i] = c.vol.get(i).copied().unwrap_or(0.0) / kw;
                    cb[i] += cwall[i];
                }
                if env.variable() {
                    cb[i] = v / env.beta_at(0.0) + cwall[i];
                }
            } else if env.gas.is_some() {
                cb[i] = v / env.nrt();
            }
        }
        let mut th = Thermal { t: st.temp, tamb: 25.0, vol: b.th_vol, kamb: b.th_kamb, cth: 0.0 };
        if let Some((t0, ta)) = b.th_init {
            th.t = t0;
            th.tamb = ta;
        }
        let fluid = env.fl.borrow().f;
        th.cth = match fluid {
            Some(f) => (th.vol + c.vol.iter().sum::<f64>()).max(0.02) * f.rho(th.t, 0.0) * f.cp,
            None => (th.vol + c.vol.iter().sum::<f64>()).max(0.02) * st.rho * 1880.0,
        };
        env.set_temp(th.t, vf_of(th.t));
        let mut off = vec![];
        let mut roff = vec![];
        let (mut ns, mut nr) = (0, 0);
        for e in &els {
            off.push(ns);
            roff.push(nr);
            ns += e.ns;
            nr += e.nr;
        }
        let nv = n + ns;
        let mut vars = vec![];
        let mut set: std::collections::BTreeSet<(usize, usize)> = (0..nv).map(|i| (i, i)).collect();
        for (k, e) in els.iter().enumerate() {
            let mut v: Vec<usize> = vec![];
            for &nn in &e.nodes {
                if nn >= 0 && !v.contains(&(nn as usize)) {
                    v.push(nn as usize);
                }
            }
            let rows_nodes = v.clone();
            for r in 0..e.ns {
                v.push(n + off[k] + r);
            }
            if e.f.is_some() || e.cap.is_some() || e.deriv.is_some() {
                for &j in &v {
                    for &i in &rows_nodes {
                        set.insert((i, j));
                    }
                    for r in 0..e.ns {
                        set.insert((n + off[k] + r, j));
                    }
                }
                vars.push(v);
            } else {
                vars.push(vec![]);
            }
        }
        let pat: Vec<(usize, usize)> = set.into_iter().collect();
        let pidx = pat.iter().enumerate().map(|(k, p)| (*p, k)).collect();
        let vf = env.fl.borrow().vf().unwrap_or_else(|| vf_of(th.t));
        let rho = env.fl.borrow().rho().unwrap_or(st.rho);
        let cav_lo = env.fl.borrow().cav_p().unwrap_or(CAV_P);
        let ctx = Ctx { t: 0.0, vf, dpt: 0.15 * BAR * (vf * vf).clamp(0.1, 20.0), hyd: hyd.clone(), beta: st.beta, rho, pilot_auto: st.pilot_auto, temp: th.t, tamb: th.tamb };
        let mut y = vec![0.0; nv];
        for e in &els {
            if let Some((nn, p)) = e.init_p {
                if nn >= 0 {
                    y[nn as usize] = p;
                }
            }
        }
        for (k, e) in els.iter().enumerate() {
            for r in 0..e.ns {
                y[n + off[k] + r] = e.x0[r];
            }
        }
        // absolute tolerances (spec): 0.01 bar oil, 0.001 bar air, part states from the part
        let mut atol = vec![0.0; nv];
        for i in 0..n {
            atol[i] = if hyd[i] { 1000.0 } else { 100.0 };
        }
        for (k, e) in els.iter().enumerate() {
            for r in 0..e.ns {
                atol[n + off[k] + r] = e.atol.get(r).copied().unwrap_or(1e-5);
            }
        }
        let m = Rc::new(Model {
            els,
            off,
            roff,
            n,
            nv,
            nr,
            cb,
            hyd,
            ctx: RefCell::new(ctx),
            vars,
            pat,
            pidx,
            jac: RefCell::new((vec![], f64::NAN, vec![], false)),
            n_rhs: Cell::new(0),
            n_jac: Cell::new(0),
            scratch: RefCell::new(Scratch::default()),
            varb: env.variable(),
            vbase,
            cwall,
            cav_lo: Cell::new(cav_lo),
            env,
        });
        let mut eng = Engine {
            m,
            stepper: None,
            dropper: None,
            t: 0.0,
            y,
            issues,
            warns: vec![],
            tol: st.tol.clamp(1e-8, 1e-4),
            hmax: st.hmax.clamp(1e-5, 0.1),
            th,
            events: 0,
            ev_window: vec![],
            chatter: false,
            restarts: 0,
            error: None,
            max_p_seen: 0.0,
            atol,
            stop: f64::NAN,
            plc: None,
            steps_total: 0,
            heat: 0.0,
        };
        // settle the discrete states at t = 0 (valves held by pilots, cylinders at rest …)
        for _ in 0..4 {
            if !eng.discrete(None) {
                break;
            }
        }
        eng.start()?;
        Ok(eng)
    }
}
