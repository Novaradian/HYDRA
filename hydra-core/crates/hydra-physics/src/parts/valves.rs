//! Directional valves (Valve Creator definitions): spool position, pilots, cams, solenoids, proportional command.

use super::*;

impl<'a> Build<'a> {
    // ----- directional valves -----
    pub(super) fn dcv(&self, e: &FEl, h: bool) -> El {
        let d = e.valve.clone().unwrap();
        let n = d.n.max(1);
        let rest = d.rest.min(n - 1);
        let letters = d.letters.clone();
        let start_txt = e.vs("start", "");
        let mut start = letters.iter().position(|x| start_txt.starts_with(&(x.clone() + " ")) || &start_txt == x).unwrap_or(rest);
        if start >= n {
            start = rest;
        }
        let ports = e.port_keys();
        let nodes: Vec<i32> = ports.iter().map(|k| e.node(k)).collect();
        let ix = |k: &str| ports.iter().position(|x| x == k).map(|x| x as i64).unwrap_or(-1);
        let r = Restr::new(e.v("q", if h { 40.0 / 60000.0 } else { 800.0 / 60000.0 }), e.v("dp", if h { 5.0 * BAR } else { BAR }), h);
        // 0.8 spool / orifice sizing: rated flow at Δp (0.8), orifice Ø + discharge coefficient, or a Δp-versus-flow
        // curve; pneumatic valves may give ISO 6358 C and b
        let sizing = e.vs("sizing", "Rated");
        let r = if h && sizing.starts_with("Orifice") {
            let a = std::f64::consts::PI * e.v("dor", 0.004).powi(2) / 4.0;
            Restr::from_k(e.v("cd", 0.7) * a * (2.0 / self.env.rho.get().max(1.0)).sqrt(), true)
        } else {
            pneu_cb(e, h, r, e.v("q", 800.0 / 60000.0))
        };
        let curve = if h && sizing.to_lowercase().contains("curve") { e.table("dpq").map(crate::props::clean_table) } else { None };
        let vr = Rc::new(VR { r, curve });
        let paths: Vec<Vec<(usize, usize, f64, bool)>> = (0..n)
            .map(|pos| {
                d.boxes
                    .get(pos)
                    .map(|b| b.paths.iter().filter_map(|x| {
                        let (a, bb) = (ix(&x.a), ix(&x.b));
                        if a >= 0 && bb >= 0 { Some((a as usize, bb as usize, if x.thr == 0.0 { 1.0 } else { x.thr }, x.chk)) } else { None }
                    }).collect())
                    .unwrap_or_default()
            })
            .collect();
        let leak_g = if h && !d.seat { e.v("leak", 0.05 / 60000.0) / (100.0 * BAR) } else { 0.0 };
        let ip = ix("P");
        let it = if ix("T") >= 0 { ix("T") } else { ix("R") };
        let spring = d.ops_l.iter().any(|o| o == "spring") || d.ops_r.iter().any(|o| o == "spring");
        let pilot_side = |left: bool| if left { d.ops_l.iter().any(|o| o == "pilot") } else { d.ops_r.iter().any(|o| o == "pilot") };
        let pil: Vec<(i32, bool)> = e
            .pdefs
            .iter()
            .filter(|p| p.role == "pilot" && e.ports.contains_key(&p.key))
            .map(|p| (e.node(&p.key), p.x < 0.0))
            .filter(|(_, left)| pilot_side(*left))
            .collect();
        let prop = d.ops_l.iter().chain(d.ops_r.iter()).any(|o| o == "proportional" || o == "servo");
        // 0.8 proportional spool: overlap (+) / underlap (−) as a share of the stroke, and spool dynamics (natural
        // frequency ωn, damping ζ: x'' = ωn² (cmd − x) − 2 ζ ωn x')
        let lap = if prop { (e.v("lap", 0.0) / 100.0).clamp(-0.5, 0.9) } else { 0.0 };
        let wn = if prop { e.v("wn", 0.0) * 2.0 * std::f64::consts::PI } else { 0.0 };
        let zeta = e.v("zeta", 0.7);
        let cmd = Rc::new(Cell::new(0.0f64));
        let cam = e.vs("cam", "").replace(char::is_whitespace, "");
        let pre = if e.tag.contains('/') { e.tag[..e.tag.rfind('/').unwrap() + 1].to_string() } else { String::new() };
        let ctl = Rc::new(DcvCtl {
            n,
            rest,
            letters,
            st: RefCell::new(DcvSt {
                pos: start,
                target: start,
                t_switch: 0.0,
                from: start,
                holder: 0,
                resp: e.v("resp", if h { 0.03 } else { 0.015 }),
                overlap: e.vs("overlap", "Zero"),
                sol_on: false,
                sol_a: false,
                sol_b: false,
            }),
        });
        let thr = if h { 5.0 * BAR } else { 1.5 * BAR };
        let c1 = ctl.clone();
        let cm1 = cmd.clone();
        let vr1 = vr.clone();
        let flows = Rc::new(move |c: &Ctx, p: &Pv, xs: &[f64], out: &mut [f64]| -> f64 {
            let s = c1.st.borrow();
            if lap != 0.0 || wn > 0.0 || vr1.curve.is_some() {
                return vr1.flows(c, p, &s, &paths, &nodes, rest, prop, if wn > 0.0 { xs[0] } else { cm1.get() }, lap, (h, leak_g, ip, it), out);
            }
            let moving = s.pos != s.target;
            let mut ps: Vec<&(usize, usize, f64, bool)> = vec![];
            if moving && s.overlap == "Positive" {
            } else if moving && s.overlap == "Negative" {
                ps.extend(paths[s.pos].iter());
                ps.extend(paths[s.target].iter());
            } else {
                ps.extend(paths[s.pos].iter());
            }
            let o = if prop { cm1.get().abs().max(0.02) } else { 1.0 };
            let mut tot: f64 = 0.0;
            for &&(a, b, th, ck) in &ps {
                let (pa, pb) = (p.g(nodes[a]), p.g(nodes[b]));
                let mut qq = r.q(c.dpt, pa, pb, (if s.pos == rest { 1.0 } else { o }) * th);
                if ck {
                    qq = if pa - pb > 0.3 * BAR { r.q(c.dpt, pa, pb, th * clamp01((pa - pb - 0.3 * BAR) / (0.5 * BAR))) } else { 0.0 };
                }
                out[a] -= qq;
                out[b] += qq;
                tot = tot.max(qq.abs());
            }
            if h && leak_g != 0.0 && ip >= 0 && it >= 0 {
                let (ip, it) = (ip as usize, it as usize);
                let qq = leak_g / c.vf * (p.g(nodes[ip]) - p.g(nodes[it]));
                out[ip] -= qq;
                out[it] += qq;
            }
            tot
        });
        let f1 = flows.clone();
        let nodes2: Vec<i32> = ports.iter().map(|k| e.node(k)).collect();
        let mut el = El::new(&e.key, &e.tag, "valve", nodes2.clone()).flow(move |c, p, x, out| {
            f1(c, p, x, out);
        });
        if wn > 0.0 {
            let cmw = cmd.clone();
            el.ns = 2;
            el.x0 = vec![0.0, 0.0];
            el.atol = vec![1e-4, 1e-2];
            el.deriv = Some(Box::new(move |_c, _p, x, dx| {
                dx[0] = x[1];
                dx[1] = wn * wn * (cmw.get() - x[0]) - 2.0 * zeta * wn * x[1];
            }));
        }
        // pilot thresholds are events
        el.nr = pil.len();
        let pil2 = pil.clone();
        el.roots = Some(Box::new(move |_c, p, _x, g| {
            for (i, (nn, _)) in pil2.iter().enumerate() {
                g[i] = p.g(*nn) - thr;
            }
        }));
        let c2 = ctl.clone();
        el.next = Some(Box::new(move |_c| {
            let s = c2.st.borrow();
            if s.pos != s.target {
                Some(s.t_switch)
            } else {
                None
            }
        }));
        let c3 = ctl.clone();
        el.disc = Some(Box::new(move |c, p, _x, w, fired| {
            let before = c3.st.borrow().clone();
            let t = c.t;
            {
                let s = c3.st.borrow();
                let (on, sa, sb) = (s.sol_on, s.sol_a, s.sol_b);
                drop(s);
                if on {
                    let tgt = c3.st.borrow().target;
                    let hold = c3.st.borrow().holder;
                    if sa && !sb {
                        if tgt != 0 {
                            c3.command(0, t)
                        }
                        c3.st.borrow_mut().holder = 1;
                    } else if sb && !sa {
                        if tgt != n - 1 {
                            c3.command(n as i64 - 1, t)
                        }
                        c3.st.borrow_mut().holder = 2;
                    } else if !sa && !sb && hold != 0 && spring {
                        c3.command(rest as i64, t)
                    }
                } else {
                    let (mut al, mut ar) = (false, false);
                    if c.pilot_auto {
                        for (nn, left) in &pil {
                            if p.g(*nn) > thr {
                                if *left {
                                    al = true
                                } else {
                                    ar = true
                                }
                            }
                        }
                    }
                    if !cam.is_empty() {
                        let last = cam.chars().last().unwrap();
                        if cam.len() > 1 && (last == '+' || last == '-' || last == '−') {
                            let want: String = cam.chars().take(cam.chars().count() - 1).collect();
                            let hit = w.act.get(&want).or_else(|| w.act.get(&(pre.clone() + &want)));
                            if let Some(&(x, l)) = hit {
                                let on = if last == '+' { x >= l - 0.002 } else { x <= 0.002 };
                                if on {
                                    al = true
                                }
                            }
                        }
                    }
                    let (tgt, hold) = { let s = c3.st.borrow(); (s.target, s.holder) };
                    if al && !ar && tgt != 0 {
                        c3.command(0, t);
                        c3.st.borrow_mut().holder = 1;
                    } else if ar && !al && tgt != n - 1 {
                        c3.command(n as i64 - 1, t);
                        c3.st.borrow_mut().holder = 2;
                    } else if !al && !ar && hold != 0 && spring {
                        c3.command(rest as i64, t)
                    }
                }
            }
            let mut s = c3.st.borrow_mut();
            if s.pos != s.target && t >= s.t_switch - 1e-12 {
                s.pos = s.target;
            }
            s.pos != before.pos || s.target != before.target || s.t_switch != before.t_switch
        }));
        let c4 = ctl.clone();
        let f2 = flows.clone();
        let nn = nodes2.len();
        el.state = Some(Box::new(move |c, p, x| {
            let s = c4.st.borrow();
            let mut o = vec![0.0; nn];
            drop(s);
            let q = f2(c, p, x, &mut o);
            let s = c4.st.borrow();
            if wn > 0.0 {
                return json!({"pos": s.pos, "target": s.target, "tSwitch": s.t_switch, "from": s.from, "holder": (["", "L", "R"][s.holder as usize]), "q": q, "spool": x[0]});
            }
            json!({"pos": s.pos, "target": s.target, "tSwitch": s.t_switch, "from": s.from, "holder": (["", "L", "R"][s.holder as usize]), "q": q})
        }));
        if prop {
            el.live.push(Live { name: "cmd".into(), cell: cmd });
        }
        el.dcv = Some(ctl);
        el
    }
}

/// 0.8 valve restriction: the rated / orifice / ISO 6358 restriction, or a Δp-versus-flow curve (rows: flow, Δp)
pub(super) struct VR {
    pub r: Restr,
    pub curve: Option<Vec<(f64, f64)>>,
}

impl VR {
    /// flow a → b with opening o
    pub fn q(&self, dpt: f64, pa: f64, pb: f64, o: f64) -> f64 {
        match &self.curve {
            None => self.r.q(dpt, pa, pb, o),
            Some(t) => o * curve_flow(t, pa - pb),
        }
    }
    /// the 0.8 flows with the technical preferences: curve / orifice restriction, spool overlap / underlap and the
    /// spool position (proportional valves)
    #[allow(clippy::too_many_arguments)]
    fn flows(&self, c: &Ctx, p: &Pv, s: &DcvSt, paths: &[Vec<(usize, usize, f64, bool)>], nodes: &[i32], rest: usize, prop: bool, cmd: f64, lap: f64,
             (h, leak_g, ip, it): (bool, f64, i64, i64), out: &mut [f64]) -> f64 {
        let moving = s.pos != s.target;
        let n = paths.len();
        let u = cmd.abs().min(1.0);
        // (paths, opening) that conduct now
        let mut set: Vec<(usize, f64)> = vec![];
        if prop && lap != 0.0 {
            if lap > 0.0 {
                set.push((s.pos, if s.pos == rest { 1.0 } else { clamp01((u - lap) / (1.0 - lap)) }));
            } else {
                let ul = -lap;
                if s.pos == rest {
                    set.push((rest, 1.0));
                    if n >= 3 {
                        let o = clamp01((ul - u) / (1.0 + ul));
                        set.push((0, o));
                        set.push((n - 1, o));
                    }
                } else {
                    set.push((s.pos, clamp01((u + ul) / (1.0 + ul))));
                    let other = if s.pos == 0 { n - 1 } else { 0 };
                    if other != rest {
                        set.push((other, clamp01((ul - u) / (1.0 + ul))));
                    }
                }
            }
        } else {
            let o = if prop { u.max(0.02) } else { 1.0 };
            if moving && s.overlap == "Positive" {
            } else if moving && s.overlap == "Negative" {
                set.push((s.pos, if s.pos == rest { 1.0 } else { o }));
                set.push((s.target, if s.pos == rest { 1.0 } else { o }));
            } else {
                set.push((s.pos, if s.pos == rest { 1.0 } else { o }));
            }
        }
        let mut tot: f64 = 0.0;
        for (k, o) in set {
            if o <= 0.0 {
                continue;
            }
            for &(a, b, th, ck) in &paths[k] {
                let (pa, pb) = (p.g(nodes[a]), p.g(nodes[b]));
                let mut qq = self.q(c.dpt, pa, pb, o * th);
                if ck {
                    qq = if pa - pb > 0.3 * BAR { self.q(c.dpt, pa, pb, th * clamp01((pa - pb - 0.3 * BAR) / (0.5 * BAR))) } else { 0.0 };
                }
                out[a] -= qq;
                out[b] += qq;
                tot = tot.max(qq.abs());
            }
        }
        if h && leak_g != 0.0 && ip >= 0 && it >= 0 {
            let (ip, it) = (ip as usize, it as usize);
            let qq = leak_g / c.vf * (p.g(nodes[ip]) - p.g(nodes[it]));
            out[ip] -= qq;
            out[it] += qq;
        }
        tot
    }
}

/// flow (signed) through a Δp-versus-flow curve of rows (flow, Δp): linear between the rows, through the origin below
/// the first row and on the square law Q ∝ √Δp beyond the last
pub fn curve_flow(t: &[(f64, f64)], dp: f64) -> f64 {
    let s = dp.signum();
    let d = dp.abs();
    let mut prev = (0.0, 0.0);
    for &(q, p) in t {
        if p <= prev.1 {
            continue;
        }
        if d <= p {
            return s * (prev.0 + (q - prev.0) * (d - prev.1) / (p - prev.1));
        }
        prev = (q, p);
    }
    if prev.1 <= 0.0 {
        return 0.0;
    }
    s * prev.0 * (d / prev.1).sqrt()
}
