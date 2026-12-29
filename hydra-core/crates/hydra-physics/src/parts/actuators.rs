//! Cylinders, semi-rotary actuators, hydraulic and pneumatic motors.

use super::*;

impl<'a> Build<'a> {
    // ----- actuators (rigid end stops, stick/slip as modes) -----
    pub(super) fn actuator(&self, e: &FEl, h: bool) -> El {
        let id = e.id.clone();
        let rot = e.cls == "rotary";
        let (mut ac, mut ar, lmax, mass, fric);
        if rot {
            let d = e.v("disp", if h { 125e-6 } else { 38e-6 }) / (2.0 * std::f64::consts::PI);
            ac = d;
            ar = d;
            lmax = e.v("swing", 180.0).max(1.0) * std::f64::consts::PI / 180.0;
            mass = (e.v("inertia", 2.0) * 0.01).max(1e-3);
            fric = e.v("friction", if h { 10.0 } else { 0.3 });
        } else {
            let d = e.v("bore", 0.063);
            let dr = if id == "h_ram" || id == "p_rodless" { 0.0 } else { e.v("rod", 0.0).min(d * 0.95) };
            ac = std::f64::consts::PI * d * d / 4.0;
            ar = std::f64::consts::PI * (d * d - dr * dr) / 4.0;
            lmax = e.v("stroke", 0.2).max(0.002);
            mass = (e.v("load", 0.0) + e.v("mpist", if h { 2.0 } else { 0.2 })).max(0.01);
            fric = e.v("friction", if h { 400.0 } else { 30.0 });
        }
        if id.contains("through") || id.contains("rodless") {
            let a = if id == "p_rodless" { ac } else { ar };
            ac = a;
            ar = a;
        }
        let mut ch: Vec<(i32, f64)> = vec![];
        for (k, a) in [("A", ac), ("B", -ar), ("A1", ac), ("B1", -ar), ("A2", ac), ("B2", -ar)] {
            if e.ports.contains_key(k) {
                ch.push((e.node(k), a));
            }
        }
        let spring_re = id.ends_with("h_cyl_single") || id.contains("p_diaphragm") || id.contains("p_bellows") || id.contains("p_cyl_spring_ext") || id.contains("tele_single");
        let spring: f64 = if spring_re && !id.contains("load") { if id == "p_cyl_spring_ext" { 1.0 } else { -1.0 } } else { 0.0 };
        let f0 = e.v("F0", if h { 300.0 } else { 25.0 });
        let ks = e.v("ks", if h { 3.0 } else { 0.4 }) * 1000.0;
        let bvisc = e.v("vis", if rot { 0.5 } else if h { 2500.0 } else { 60.0 });
        let grav = if rot { 0.0 } else { -(e.v("load", 0.0) + e.v("mpist", 0.0)) * G * (e.v("angle", 0.0) * std::f64::consts::PI / 180.0).sin() };
        let cush = e.vs("cushion", "None");
        let is_cush = id.contains("cush");
        let cush_cap = is_cush && (cush == "Both ends" || cush == "Cap end");
        let cush_rod = is_cush && (cush == "Both ends" || cush == "Rod end");
        let cush_l = e.v("cushL", 0.025);
        let cush_b = e.v("cushB", 2e5);
        // pilot X: h_cyl_lock is locked until X reaches `unlock`; h_cyl_clamp (clamps under pressure, released by its
        // spring) is clamped while X is at or above its clamping pressure (Dec 28 fix: its X was never read)
        let clamp_inv = id == "h_cyl_clamp";
        let lock_x = if id == "h_cyl_lock" || clamp_inv { e.node("X") } else { -1 };
        let unlock = if clamp_inv { e.v("pclamp", e.v("unlock", 5.0 * BAR)) } else { e.v("unlock", 5.0 * BAR) };
        let leak_g = e.v("leakP", 0.0) / (100.0 * BAR);
        // 0.8 technical preferences: Stribeck + seal friction, cushion orifice, elastic end stops, gas law of the chambers
        let strib = if e.vs("fmodel", "Constant").starts_with("Stribeck") {
            Some(crate::props::friction::Stribeck { fs: e.v("fs", fric), fc: e.v("fc", 0.8 * fric), vs: e.v("vs", if rot { 0.05 } else { 0.01 }), kseal: e.v("fsp", 0.0) / BAR })
        } else {
            None
        };
        let cush_a = if e.v("cushd", 0.0) > 0.0 { std::f64::consts::PI * e.v("cushd", 0.0).powi(2) / 4.0 * e.v("cushcd", 0.7) } else { 0.0 };
        let kstop = e.v("kstop", 0.0) * 1e6; // kN/mm as the app shows it
        let cstop = e.v("cstop", 0.0);
        let ecoef = crate::props::friction::restitution(kstop, cstop, mass);
        let env = self.env.clone();
        let gas_part = if !h && e.vs("gasm", "Run").starts_with("Iso") { Some(1.0) } else if !h && e.vs("gasm", "Run").starts_with("Adia") { Some(1.4) } else { None };
        let new_gas = env.gas.is_some() || gas_part.is_some();
        let nrt = gas_part.map(|n| n * env.rt()).unwrap_or(env.nrt());
        let rt_air = env.rt();
        let var_b = env.variable();
        let ia = ch.iter().position(|c| c.1 > 0.0);
        let ib = ch.iter().position(|c| c.1 < 0.0);
        let nodes: Vec<i32> = ch.iter().map(|c| c.0).collect();
        let (na, nb) = (ia.map(|i| nodes[i]).unwrap_or(-1), ib.map(|i| nodes[i]).unwrap_or(-1));
        // breakaway and sliding friction (the 0.8 constant friction when no model is chosen)
        let brk = move |p: &Pv| match strib { Some(s) => s.breakaway(p.g(na), p.g(nb)), None => fric };
        let slide = move |p: &Pv, v: f64| match strib { Some(s) => s.sliding(v, p.g(na), p.g(nb)), None => fric };
        let dead = e.v("dead", if h { 3e-5 } else { 4e-6 });
        let mode = e.vs("lmode", "Constant");
        let tp = e.table("ltab");
        let tt = e.table("ltabt");
        let lf0 = e.v("lF0", 0.0);
        let lk = e.v("lk", 50.0);
        let fext = Rc::new(Cell::new(e.v("fext", if rot { e.v("torque", 0.0) } else { 0.0 })));
        let scale = Rc::new(Cell::new(1.0));
        let (fx1, sc1) = (fext.clone(), scale.clone());
        let load_f = Rc::new(move |x: f64, t: f64| {
            let base = if mode == "Spring" {
                lf0 + lk * 1000.0 * (if rot { 1.0 / 1000.0 * 180.0 / std::f64::consts::PI } else { 1.0 }) * x
            } else if mode == "Versus position" && tp.is_some() {
                interp(tp.as_ref().unwrap(), if rot { x * 180.0 / std::f64::consts::PI } else { x })
            } else if mode == "Versus time" && tt.is_some() {
                interp(tt.as_ref().unwrap(), t)
            } else {
                fx1.get()
            };
            base * sc1.get()
        });
        let start = e.vs("start", "");
        let mut x_start = if start.starts_with("Ext") || start == "End" { lmax } else { 0.0 };
        // startFrac (0..1, for tests and saved states): start part-way along the stroke, held by friction until moved
        if e.has_num("startFrac") {
            x_start = clamp01(e.v("startFrac", 0.0)) * lmax;
        }
        // modes: 0 stuck, 1 slipping +, 2 slipping −, 3 seated at 0, 4 seated at L, 5 locked
        let md = Rc::new(Cell::new(if x_start >= lmax { 4u8 } else if x_start <= 0.0 { 3u8 } else { 0u8 }));
        let imp = Rc::new(Cell::new((0.0f64, 0.0f64, 0.0f64))); // last impact speed, energy, max energy
        let fimp = Rc::new(Cell::new(0.0f64)); // 0.8: peak force of the hardest elastic end-stop impact so far
        let ch2 = ch.clone();
        let lf = load_f.clone();
        let drive = Rc::new(move |c: &Ctx, p: &Pv, x: f64| {
            // spring = −1: the return spring pulls the rod in, −(F0 + ks·x); spring = +1 (spring extend): it pushes the rod
            // out, +(F0 + ks·(L − x)). (Dec 28 fix: the sign was the other way round, a vented spring-return cylinder extended.)
            let sf = if spring != 0.0 { spring * (f0 + ks * if spring < 0.0 { x } else { lmax - x }) } else { 0.0 };
            let mut d = grav + sf - lf(x, c.t);
            for (nn, a) in &ch2 {
                d += a * p.g(*nn);
            }
            d
        });
        let mut el = El::new(&e.key, &e.tag, "actuator", nodes.clone());
        el.stroke = lmax;
        el.no_heat = true;
        el.ns = 2;
        el.x0 = vec![x_start, 0.0];
        el.atol = if rot { vec![1e-4, 1e-3] } else { vec![1e-5, 1e-4] };
        let ch3 = ch.clone();
        el.f = Some(Box::new(move |c, p, x, out| {
            let vn = x[1];
            for (i, (nn, a)) in ch3.iter().enumerate() {
                if *nn < 0 {
                    continue;
                }
                let k = if c.hyd[*nn as usize] { 1.0 } else if new_gas { (p.g(*nn) + PATM) / rt_air } else { (p.g(*nn) + PATM) / RT /* 0.8: mass displaced = rho*A*v with rho = p/(R*T); kappa only in the chamber capacitance */ };
                out[i] -= k * a * vn;
            }
            if leak_g != 0.0 {
                if let (Some(a), Some(b)) = (ia, ib) {
                    let q = leak_g / c.vf * (p.g(nodes[a]) - p.g(nodes[b]));
                    out[a] -= q;
                    out[b] += q;
                }
            }
        }));
        let ch4 = ch.clone();
        let env2 = env.clone();
        el.cap = Some(Box::new(move |c, p, x, cc| {
            let xx = x[0].clamp(0.0, lmax);
            for (nn, a) in &ch4 {
                if *nn < 0 {
                    continue;
                }
                let vc = dead + a.abs() * if *a > 0.0 { xx } else { lmax - xx };
                cc[*nn as usize] += if c.hyd[*nn as usize] {
                    if var_b { vc / env2.beta_at(p.g(*nn)) } else { vc / c.beta }
                } else if new_gas {
                    vc / nrt
                } else {
                    vc / (KAP * RT)
                };
            }
        }));
        let (d1, m1) = (drive.clone(), md.clone());
        el.deriv = Some(Box::new(move |c, p, x, dx| {
            let m = m1.get();
            if m == 1 || m == 2 {
                let sg = if m == 1 { 1.0 } else { -1.0 };
                let v = x[1];
                let mut b = bvisc;
                let in_c = (cush_cap && x[0] < cush_l && m == 2) || (cush_rod && x[0] > lmax - cush_l && m == 1);
                let mut fcu = 0.0;
                if in_c && !rot {
                    if cush_a > 0.0 {
                        fcu = cush_force(c.rho, if v > 0.0 { ar } else { ac }, cush_a, v);
                    } else {
                        b += cush_b;
                    }
                }
                dx[0] = v;
                dx[1] = if strib.is_some() { (d1(c, p, x[0]) - sg * slide(p, v) - b * v - fcu) / mass } else { (d1(c, p, x[0]) - sg * fric - b * v - fcu) / mass };
            } else {
                dx[0] = 0.0;
                dx[1] = 0.0;
            }
        }));
        el.nr = 4;
        let (d2, m2) = (drive.clone(), md.clone());
        el.roots = Some(Box::new(move |c, p, x, g| {
            let m = m2.get();
            let d = d2(c, p, x[0]);
            g.iter_mut().for_each(|v| *v = 1.0);
            if lock_x >= 0 {
                g[3] = p.g(lock_x) - unlock;
            }
            match m {
                1 => {
                    g[0] = x[1] + 1e-7;
                    g[1] = lmax - x[0];
                    g[2] = if cush_rod { (lmax - cush_l) - x[0] } else { 1.0 };
                }
                2 => {
                    g[0] = 1e-7 - x[1];
                    g[1] = x[0];
                    g[2] = if cush_cap { x[0] - cush_l } else { 1.0 };
                }
                0 => {
                    let fr = brk(p);
                    g[0] = fr - d;
                    g[1] = fr + d;
                }
                3 => g[0] = brk(p) - d,
                4 => g[0] = d + brk(p),
                _ => {}
            }
        }));
        let (d3, m3, i3) = (drive.clone(), md.clone(), imp.clone());
        let f3 = fimp.clone();
        el.disc = Some(Box::new(move |c, p, x, _w, fired| {
            let before = m3.get();
            let locked = lock_x >= 0 && if clamp_inv { p.g(lock_x) >= unlock } else { p.g(lock_x) < unlock };
            if locked {
                x[1] = 0.0;
                m3.set(5);
                return before != 5;
            }
            let mut m = if before == 5 { 0 } else { before };
            let d = d3(c, p, x[0]);
            let fric = brk(p);
            if let Some(k) = fired {
                match (m, k) {
                    (1, 0) | (2, 0) => {
                        x[1] = 0.0;
                        m = if d.abs() <= fric { 0 } else if d > 0.0 { 1 } else { 2 };
                        m3.set(m);
                        return true;
                    }
                    (1, 1) | (2, 1) => {
                        let vi = x[1].abs();
                        if vi > 0.002 {
                            let en = 0.5 * mass * vi * vi;
                            let mx = i3.get().2.max(en);
                            i3.set((vi, en, mx));
                            if kstop > 0.0 {
                                f3.set(f3.get().max(crate::props::friction::stop_force(kstop, cstop, mass, vi)));
                            }
                        }
                        x[0] = if m == 1 { lmax } else { 0.0 };
                        // 0.8 elastic end stop: it bounces back with the stop's coefficient of restitution
                        if kstop > 0.0 && ecoef * vi > 0.005 {
                            x[1] = if m == 1 { -ecoef * vi } else { ecoef * vi };
                            m3.set(if m == 1 { 2 } else { 1 });
                            return true;
                        }
                        x[1] = 0.0;
                        m3.set(if m == 1 { 4 } else { 3 });
                        return true;
                    }
                    (0, 0) | (3, 0) => {
                        m3.set(1);
                        return true;
                    }
                    (0, 1) | (4, 0) => {
                        m3.set(2);
                        return true;
                    }
                    _ => {
                        m3.set(m);
                        return true;
                    }
                }
            }
            // reaching an end stop: rigid stop, impact recorded, no bounce (0.8 elastic stop: bounces back)
            if (m == 1 && x[0] >= lmax - 1e-9) || (m == 2 && x[0] <= 1e-9) {
                let vi = x[1].abs();
                if vi > 0.002 {
                    let en = 0.5 * mass * vi * vi;
                    let mx = i3.get().2.max(en);
                    i3.set((vi, en, mx));
                    if kstop > 0.0 {
                        f3.set(f3.get().max(crate::props::friction::stop_force(kstop, cstop, mass, vi)));
                    }
                }
                x[0] = if m == 1 { lmax } else { 0.0 };
                if kstop > 0.0 && ecoef * vi > 0.005 && (x[1] * if m == 1 { 1.0 } else { -1.0 }) > 0.0 {
                    x[1] = if m == 1 { -ecoef * vi } else { ecoef * vi };
                    m = if m == 1 { 2 } else { 1 };
                    m3.set(m);
                    return true;
                }
                x[1] = 0.0;
                m = if m == 1 { 4 } else { 3 };
            }
            if m == 1 || m == 2 {
                let sg = if m == 1 { 1.0 } else { -1.0 };
                if x[1] * sg <= 1e-12 {
                    x[1] = 0.0;
                    m = if d.abs() <= fric { 0 } else if d > 0.0 { 1 } else { 2 };
                }
            }
            if m == 0 {
                x[1] = 0.0;
                if d > fric {
                    m = 1
                } else if d < -fric {
                    m = 2
                }
            }
            if m == 3 {
                x[0] = 0.0;
                x[1] = 0.0;
                if d >= fric {
                    m = 1
                }
            }
            if m == 4 {
                x[0] = lmax;
                x[1] = 0.0;
                if d <= -fric {
                    m = 2
                }
            }
            m3.set(m);
            m != before
        }));
        let (d4, m4, i4) = (drive.clone(), md.clone(), imp.clone());
        let f4 = fimp.clone();
        let tech = strib.is_some() || cush_a > 0.0 || kstop > 0.0 || e.vs("readx", "") == "on";
        let (slide4, brk4) = (slide, brk);
        let lf2 = load_f.clone();
        el.state = Some(Box::new(move |c, p, x| {
            let (iv, ie, im) = i4.get();
            let m = m4.get();
            let in_c = (cush_cap && x[0] < cush_l && m == 2) || (cush_rod && x[0] > lmax - cush_l && m == 1);
            let aclose = if x[1] > 0.0 { ar } else { ac };
            let pc = if in_c && !rot { if cush_a > 0.0 { cush_force(c.rho, aclose, cush_a, x[1]).abs() / aclose.max(1e-6) } else { cush_b * x[1].abs() / aclose.max(1e-6) } } else { 0.0 };
            let f = d4(c, p, x[0]);
            if tech {
                // 0.8 readouts: acceleration, friction force now, peak force of the last elastic end-stop impact
                let moving = m == 1 || m == 2;
                let sg = if m == 1 { 1.0 } else { -1.0 };
                let ffr = if moving { slide4(p, x[1]) } else { brk4(p).min(f.abs()) };
                let mut b = bvisc;
                let mut fcu = 0.0;
                if in_c && !rot { if cush_a > 0.0 { fcu = cush_force(c.rho, aclose, cush_a, x[1]); } else { b += cush_b; } }
                let acc = if moving { (f - sg * ffr - b * x[1] - fcu) / mass } else { 0.0 };
                return json!({"x": x[0], "v": x[1], "L": lmax, "F": f, "Fl": lf2(x[0], c.t), "mode": (["stuck", "moving +", "moving −", "seated at 0", "seated at end", "locked"][m as usize]),
                   "seat": if m == 3 { -1 } else if m == 4 { 1 } else { 0 }, "impV": iv, "impE": ie, "impMax": im, "pc": pc, "a": acc, "Ffr": ffr, "Fimp": f4.get()});
            }
            json!({"x": x[0], "v": x[1], "L": lmax, "F": f, "Fl": lf2(x[0], c.t), "mode": (["stuck", "moving +", "moving −", "seated at 0", "seated at end", "locked"][m as usize]),
                   "seat": if m == 3 { -1 } else if m == 4 { 1 } else { 0 }, "impV": iv, "impE": ie, "impMax": im, "pc": pc})
        }));
        el.live.push(Live { name: "load".into(), cell: if mode_is_const(e) { fext } else { scale } });
        el
    }

    pub(super) fn motor(&self, e: &FEl) -> El {
        let disp = Rc::new(Cell::new(e.v("disp", 100.0) / 100.0));
        let ev = e.v("ev", 96.0) / 100.0;
        let em = e.v("em", 92.0) / 100.0;
        let vg0 = e.v("vg", 25e-6);
        let j = (e.v("inertia", 10.0) * 0.01).max(0.002);
        let tl = e.v("torque", 50.0);
        let bv = 0.02;
        let wmax = e.v("nmax", 3000.0) * 2.0 * std::f64::consts::PI / 60.0;
        let (a, bb, l) = (e.node("A"), e.node("B"), e.node("L"));
        // Motor with a spring-applied brake: the brake holds (extra friction torque tb) until the
        // pilot pressure at X reaches the release pressure; between prel-band and prel it slips.
        let xb = if e.id.contains("motor_brake") { e.node("X") } else { -1 };
        let tb = if e.id.contains("motor_brake") { e.v("tb", 400.0) } else { 0.0 };
        let prel = e.v("prel", 15.0 * BAR);
        let band = (0.2 * prel).max(BAR);
        let tlf = move |px: f64| tl + tb * ((prel - px) / band).clamp(0.0, 1.0);
        let leak_g = e.v("leak", if e.id.contains("motor_drain") { 0.5 / 60000.0 } else { 0.0 }) / (100.0 * BAR);
        let md = Rc::new(Cell::new(0u8)); // 0 stuck, 1 +, 2 −
        if e.vs("effm", "Constant").starts_with("Curve") {
            return self.motor_curves(e, (a, bb, l, xb), (vg0, disp, j, bv, wmax), Rc::new(tlf), leak_g, ev, em, md);
        }
        let ds = disp.clone();
        let kk = Rc::new(move |c: &Ctx| {
            let k0 = vg0 * ds.get() / (2.0 * std::f64::consts::PI);
            (k0, k0 / (1.0 - (1.0 - ev) / c.vf))
        });
        let k1 = kk.clone();
        let mut el = El::new(&e.key, &e.tag, "motor", if xb >= 0 { vec![a, bb, l, xb] } else { vec![a, bb, l] }).flow(move |c, p, x, out| {
            let (_, k) = k1(c);
            let wn = x[0];
            out[0] -= k * wn;
            out[1] += k * wn;
            if l >= 0 && leak_g != 0.0 {
                let lk = leak_g / c.vf * (p.g(a) - p.g(l)).max(0.0);
                out[0] -= lk;
                out[2] += lk;
            }
        });
        el.no_heat = true;
        el.ns = 2;
        el.x0 = vec![0.0, 0.0];
        el.atol = vec![1e-3, 1e-3];
        let (k2, m1) = (kk.clone(), md.clone());
        el.deriv = Some(Box::new(move |c, p, x, dx| {
            let m = m1.get();
            let (k0, _) = k2(c);
            let d = k0 * em * (p.g(a) - p.g(bb));
            let tl = tlf(if xb >= 0 { p.g(xb) } else { 0.0 });
            if m == 0 {
                dx[0] = 0.0;
            } else {
                let sg = if m == 1 { 1.0 } else { -1.0 };
                dx[0] = (d - sg * tl - bv * x[0]) / j;
            }
            dx[1] = x[0];
        }));
        el.nr = 2;
        let (k3, m2) = (kk.clone(), md.clone());
        el.roots = Some(Box::new(move |c, p, x, g| {
            let (k0, _) = k3(c);
            let d = k0 * em * (p.g(a) - p.g(bb));
            let tl = tlf(if xb >= 0 { p.g(xb) } else { 0.0 });
            match m2.get() {
                0 => {
                    g[0] = tl - d;
                    g[1] = tl + d;
                }
                1 => {
                    g[0] = x[0] + 1e-6;
                    g[1] = 1.0;
                }
                _ => {
                    g[0] = 1e-6 - x[0];
                    g[1] = 1.0;
                }
            }
        }));
        let (k4, m3) = (kk.clone(), md.clone());
        el.disc = Some(Box::new(move |c, p, x, _w, fired| {
            let before = m3.get();
            let (k0, _) = k4(c);
            let d = k0 * em * (p.g(a) - p.g(bb));
            let tl = tlf(if xb >= 0 { p.g(xb) } else { 0.0 });
            let mut m = before;
            if let Some(k) = fired {
                let nm = match (m, k) {
                    (0, 0) => 1,
                    (0, 1) => 2,
                    _ => {
                        x[0] = 0.0;
                        if d.abs() <= tl { 0 } else if d > 0.0 { 1 } else { 2 }
                    }
                };
                m3.set(nm);
                return true;
            }
            if m != 0 {
                let sg = if m == 1 { 1.0 } else { -1.0 };
                if x[0] * sg <= 1e-12 {
                    x[0] = 0.0;
                    m = 0;
                }
            }
            if m == 0 {
                x[0] = 0.0;
                if d > tl {
                    m = 1
                } else if d < -tl {
                    m = 2
                }
            }
            m3.set(m);
            m != before
        }));
        let k5 = kk.clone();
        let tag = e.tag.clone();
        el.post = Some(Box::new(move |c, p, x, _dt, acc| {
            let (_, k) = k5(c);
            if x[0].abs() > wmax {
                acc.warns.push(format!("Motor {} over its max. speed {} rpm", tag, (wmax * 60.0 / (2.0 * std::f64::consts::PI)).round()));
            }
            acc.heat += (k * x[0] * (p.g(a) - p.g(bb))).abs() * (1.0 - em * ev);
        }));
        el.state = Some(Box::new(move |_c, p, x| json!({"w": x[0], "ang": x[1], "brake": if tb > 0.0 { ((prel - if xb >= 0 { p.g(xb) } else { 0.0 }) / band).clamp(0.0, 1.0) } else { 0.0 }})));
        if e.id.contains("var") {
            el.live.push(Live { name: "disp".into(), cell: disp });
        }
        el
    }

    /// 0.8: hydraulic motor with performance curves (Automation Studio style):
    ///   intake  Q = Vg · ω / 2π + Q_L(Δp),   torque  T = Vg · Δp · ηhm(Δp) / 2π,
    ///   breakaway with the starting efficiency η_start (the torque a stalled motor gives), heat = Δp · Q − T · ω
    #[allow(clippy::too_many_arguments)]
    fn motor_curves(&self, e: &FEl, (a, bb, l, xb): (i32, i32, i32, i32), (vg0, disp, j, bv, wmax): (f64, Rc<Cell<f64>>, f64, f64, f64),
                    tlf: Rc<dyn Fn(f64) -> f64>, leak_g: f64, ev: f64, em: f64, md: Rc<Cell<u8>>) -> El {
        let pf = Rc::new(super::pumps::perf_of(e, ev, em));
        let em0 = e.v("em0", 0.0) / 100.0;
        let ds = disp.clone();
        let k0f = Rc::new(move || vg0 * ds.get() / (2.0 * std::f64::consts::PI));
        // signed internal leak A → B
        let pfl = pf.clone();
        let leak = Rc::new(move |c: &Ctx, dp: f64, vg: f64| dp.signum() * pfl.leak(vg, dp.abs(), c.vf));
        // torque the motor gives: moving (curve) or breaking away (starting efficiency)
        let pft = pf.clone();
        let tq = Rc::new(move |k0: f64, dp: f64, moving: bool| {
            let eh = if !moving && em0 > 0.0 { em0 } else { pft.eta_hm(dp.abs()) };
            k0 * eh * dp
        });
        let (k1, lk1) = (k0f.clone(), leak.clone());
        let ds1 = disp.clone();
        let mut el = El::new(&e.key, &e.tag, "motor", if xb >= 0 { vec![a, bb, l, xb] } else { vec![a, bb, l] }).flow(move |c, p, x, out| {
            let k0 = k1();
            let q = k0 * x[0] + lk1(c, p.g(a) - p.g(bb), vg0 * ds1.get());
            out[0] -= q;
            out[1] += q;
            if l >= 0 && leak_g != 0.0 {
                let lk = leak_g / c.vf * (p.g(a) - p.g(l)).max(0.0);
                out[0] -= lk;
                out[2] += lk;
            }
        });
        el.no_heat = true;
        el.ns = 2;
        el.x0 = vec![0.0, 0.0];
        el.atol = vec![1e-3, 1e-3];
        let (k2, m1, t1, tl1) = (k0f.clone(), md.clone(), tq.clone(), tlf.clone());
        el.deriv = Some(Box::new(move |_c, p, x, dx| {
            let m = m1.get();
            let d = t1(k2(), p.g(a) - p.g(bb), true);
            let tl = tl1(if xb >= 0 { p.g(xb) } else { 0.0 });
            if m == 0 {
                dx[0] = 0.0;
            } else {
                let sg = if m == 1 { 1.0 } else { -1.0 };
                dx[0] = (d - sg * tl - bv * x[0]) / j;
            }
            dx[1] = x[0];
        }));
        el.nr = 2;
        let (k3, m2, t2, tl2) = (k0f.clone(), md.clone(), tq.clone(), tlf.clone());
        el.roots = Some(Box::new(move |_c, p, x, g| {
            let tl = tl2(if xb >= 0 { p.g(xb) } else { 0.0 });
            match m2.get() {
                0 => {
                    let d = t2(k3(), p.g(a) - p.g(bb), false);
                    g[0] = tl - d;
                    g[1] = tl + d;
                }
                1 => {
                    g[0] = x[0] + 1e-6;
                    g[1] = 1.0;
                }
                _ => {
                    g[0] = 1e-6 - x[0];
                    g[1] = 1.0;
                }
            }
        }));
        let (k4, m3, t3, tl3) = (k0f.clone(), md.clone(), tq.clone(), tlf.clone());
        el.disc = Some(Box::new(move |_c, p, x, _w, fired| {
            let before = m3.get();
            let d0 = t3(k4(), p.g(a) - p.g(bb), false);
            let tl = tl3(if xb >= 0 { p.g(xb) } else { 0.0 });
            let mut m = before;
            if let Some(k) = fired {
                let nm = match (m, k) {
                    (0, 0) => 1,
                    (0, 1) => 2,
                    _ => {
                        x[0] = 0.0;
                        if d0.abs() <= tl { 0 } else if d0 > 0.0 { 1 } else { 2 }
                    }
                };
                m3.set(nm);
                return true;
            }
            if m != 0 {
                let sg = if m == 1 { 1.0 } else { -1.0 };
                if x[0] * sg <= 1e-12 {
                    x[0] = 0.0;
                    m = 0;
                }
            }
            if m == 0 {
                x[0] = 0.0;
                if d0 > tl {
                    m = 1
                } else if d0 < -tl {
                    m = 2
                }
            }
            m3.set(m);
            m != before
        }));
        let (k5, t5, lk5, ds5) = (k0f.clone(), tq.clone(), leak.clone(), disp.clone());
        let tag = e.tag.clone();
        let m5 = md.clone();
        el.post = Some(Box::new(move |c, p, x, _dt, acc| {
            if x[0].abs() > wmax {
                acc.warns.push(format!("Motor {} over its max. speed {} rpm", tag, (wmax * 60.0 / (2.0 * std::f64::consts::PI)).round()));
            }
            let dp = p.g(a) - p.g(bb);
            let k0 = k5();
            let q = k0 * x[0] + lk5(c, dp, vg0 * ds5.get());
            let t = t5(k0, dp, m5.get() != 0);
            acc.heat += (dp * q - t * x[0]).abs();
        }));
        let (k6, t6, lk6, ds6) = (k0f.clone(), tq.clone(), leak.clone(), disp.clone());
        let m6 = md.clone();
        let pf6 = pf.clone();
        el.state = Some(Box::new(move |c, p, x| {
            let dp = p.g(a) - p.g(bb);
            let k0 = k6();
            let t = t6(k0, dp, m6.get() != 0);
            let q = k0 * x[0] + lk6(c, dp, vg0 * ds6.get());
            json!({"w": x[0], "ang": x[1], "brake": 0.0, "T": t, "P": t * x[0], "q": q, "ehm": pf6.eta_hm(dp.abs()), "ev": if q.abs() > 1e-12 { k0 * x[0] / q } else { 0.0 }})
        }));
        if e.id.contains("var") {
            el.live.push(Live { name: "disp".into(), cell: disp });
        }
        el
    }

    pub(super) fn pneu_motor(&self, e: &FEl) -> El {
        let ks = e.port_keys();
        let a = e.node(&ks[0]);
        let b = ks.get(1).map(|k| e.node(k)).unwrap_or(-1);
        let c = c_of_qn(e.v("q", 200.0 / 60000.0));
        let mut el = El::new(&e.key, &e.tag, "motor", vec![a, b]).flow(move |_c, p, _x, out| two!(out, sonic(c, p.g(a), p.g(b))));
        el.no_heat = true;
        el.with_state(move |_c, p, _x| json!({"q": sonic(c, p.g(a), p.g(b))}))
    }
}

/// 0.8 cushion orifice: the oil trapped in the cushion chamber (area ac) leaves through an orifice of effective area
/// cd·a: Δp = ρ/2 · (ac · v / (cd a))², braking force Δp · ac (against the motion)
pub(super) fn cush_force(rho: f64, ac: f64, cda: f64, v: f64) -> f64 {
    let q = ac * v;
    let dp = 0.5 * rho * (q / cda).powi(2);
    v.signum() * dp * ac
}
