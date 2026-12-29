// Directional valves, every one in the library (golden/backtest/corpus_library.json holds each with its Valve Creator
// definition): in every box, with one port pressurised and the others at 0, exactly the ports the box joins to that
// port receive flow, each the rated restriction's flow (times the path's throttle share; check paths one way only, above
// 0.3 bar), plus the spool's P → T leakage; nothing is created or lost. Then the spool timing (a commanded box is
// reached exactly one response time later) and the switching overlap (positive: all shut while moving, negative: both
// boxes open while moving).
mod common;
use common::*;
use hydra_physics::*;
use serde_json::Value;
use std::path::PathBuf;

fn valves() -> Vec<FEl> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../golden/backtest/corpus_library.json");
    let d: Value = serde_json::from_str(&std::fs::read_to_string(&p).expect("golden/backtest/corpus_library.json")).unwrap();
    d["cases"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|c| {
            let circ: Circuit = serde_json::from_value(c["circuit"].clone()).ok()?;
            circ.els.into_iter().find(|e| e.tag == "UUT" && e.valve.is_some())
        })
        .collect()
}

/// the valve alone: port k on node k (in its port order), every node of its medium
fn alone(e: &FEl) -> One {
    let keys: Vec<String> = e.ports.keys().cloned().collect();
    let ports: serde_json::Map<String, Value> = keys.iter().enumerate().map(|(i, k)| (k.clone(), Value::from(i as i64))).collect();
    let d = e.valve.as_ref().unwrap();
    let boxes: Vec<Value> = d.boxes.iter().map(|b| serde_json::json!({"paths": b.paths.iter().map(|p| serde_json::json!({"a": p.a, "b": p.b, "thr": p.thr, "chk": p.chk})).collect::<Vec<_>>()})).collect();
    let v = serde_json::json!({"key": "uut", "tag": "UUT", "cls": e.cls, "id": e.id, "name": e.name, "medium": e.medium, "domain": e.domain, "values": e.values, "ports": ports,
        "pdefs": e.pdefs.iter().map(|p| serde_json::json!({"key": p.key, "name": p.name, "role": p.role, "x": p.x})).collect::<Vec<_>>(),
        "valve": {"n": d.n, "rest": d.rest, "letters": d.letters, "boxes": boxes, "opsL": d.ops_l, "opsR": d.ops_r, "seat": d.seat, "pswitch": d.pswitch}});
    let pneu = e.medium.as_deref() == Some("pneumatic");
    let media = vec![if pneu { "pneumatic" } else { "hydraulic" }; keys.len()];
    let o = one_from(v, &media, None);
    if o.el().live.iter().any(|l| l.name == "cmd") {
        o.set_live("cmd", 1.0);
    }
    o
}

/// put the spool in box b (command, then the discrete update one response time later)
fn shift(o: &mut One, b: usize) {
    let n = o.c.n;
    let ctl = o.el().dcv.clone().unwrap();
    ctl.command(b as i64, o.ctx.t);
    o.ctx.t = ctl.st.borrow().t_switch;
    o.disc(&vec![0.0; n], &mut []);
}

#[test]
fn every_box_of_every_library_valve_joins_what_its_definition_says() {
    let mut c = Check::default();
    let vs = valves();
    assert!(vs.len() > 250, "only {} valves in the corpus", vs.len());
    for e in &vs {
        let mut o = alone(e);
        let d = e.valve.clone().unwrap();
        let keys: Vec<String> = e.ports.keys().cloned().collect();
        let ix = |k: &str| keys.iter().position(|x| x == k);
        let h = e.medium.as_deref() != Some("pneumatic");
        let r = Restr::new(e.v("q", if h { 40.0 / 60000.0 } else { 800.0 / 60000.0 }), e.v("dp", if h { 5.0 * BAR } else { BAR }), h);
        let hi = if h { 100.0 * BAR } else { 6.0 * BAR };
        let leak_g = if h && !d.seat { e.v("leak", 0.05 / 60000.0) / (100.0 * BAR) } else { 0.0 };
        let (ip, it) = (ix("P"), ix("T").or(ix("R")));
        for b in 0..d.n {
            shift(&mut o, b);
            let pos = o.el().dcv.as_ref().unwrap().st.borrow().pos;
            c.ok(pos == b, || format!("{}: box {b} commanded, spool at {pos}", e.id));
            for i in 0..keys.len() {
                let mut p = vec![0.0; keys.len()];
                p[i] = hi;
                let q = o.port_flows(&p, &[]);
                let mut want = vec![0.0; keys.len()];
                for path in d.boxes.get(b).map(|x| x.paths.clone()).unwrap_or_default() {
                    let (Some(a), Some(bb)) = (ix(&path.a), ix(&path.b)) else { continue };
                    let th = if path.thr == 0.0 { 1.0 } else { path.thr };
                    let qq = if path.chk {
                        let dp = p[a] - p[bb];
                        if dp > 0.3 * BAR { r.q(o.ctx.dpt, p[a], p[bb], th * clamp01((dp - 0.3 * BAR) / (0.5 * BAR))) } else { 0.0 }
                    } else {
                        r.q(o.ctx.dpt, p[a], p[bb], th)
                    };
                    want[a] -= qq;
                    want[bb] += qq;
                }
                if let (Some(pp), Some(tt)) = (ip, it) {
                    if leak_g != 0.0 {
                        let qq = leak_g * (p[pp] - p[tt]);
                        want[pp] -= qq;
                        want[tt] += qq;
                    }
                }
                let ok = q.iter().zip(&want).all(|(g, w)| close(*g, *w, 1e-12, 1e-24));
                c.ok(ok, || format!("{} ({}) box {} port {} pressurised: flows {:?}, definition gives {:?}", e.id, e.name, d.letters.get(b).cloned().unwrap_or_default(), keys[i], q, want));
                let s: f64 = q.iter().sum();
                c.ok(s.abs() <= 1e-12 * hi, || format!("{} box {b}: Σ {s:e}", e.id));
            }
        }
    }
    c.done("library valve boxes");
}

#[test]
fn spool_reaches_its_box_exactly_one_response_time_later() {
    let mut c = Check::default();
    for e in valves().iter().step_by(7) {
        let mut o = alone(e);
        let n = o.c.n;
        let d = e.valve.as_ref().unwrap();
        let resp = e.v("resp", if e.medium.as_deref() == Some("pneumatic") { 0.015 } else { 0.03 });
        for b in 0..d.n {
            let ctl = o.el().dcv.clone().unwrap();
            let from = ctl.st.borrow().pos;
            o.ctx.t += 0.25;
            let t0 = o.ctx.t;
            ctl.command(b as i64, t0);
            let due = o.el().next.as_ref().unwrap()(&o.ctx);
            if b == from {
                c.ok(due.is_none(), || format!("{}: an event is due while already in box {b}", e.id));
                continue;
            }
            c.ok(due.map(|t| (t - (t0 + resp)).abs() < 1e-12).unwrap_or(false), || format!("{} box {b}: switch due at {due:?}, want {}", e.id, t0 + resp));
            o.ctx.t = t0 + resp - 1e-6;
            o.disc(&vec![0.0; n], &mut []);
            c.ok(ctl.st.borrow().pos == from, || format!("{} box {b}: moved before its response time", e.id));
            o.ctx.t = t0 + resp;
            o.disc(&vec![0.0; n], &mut []);
            c.ok(ctl.st.borrow().pos == b, || format!("{} box {b}: not there at its response time", e.id));
        }
    }
    c.done("spool timing");
}

#[test]
fn switching_overlap() {
    // a 4/3 closed-centre valve moving from its centre to box a: positive overlap shuts every path while it moves,
    // negative overlap opens the paths of both boxes, zero overlap keeps the box it leaves until it arrives
    let mut c = Check::default();
    let base = valves().into_iter().find(|e| e.id == "v_43_closed" || e.name.contains("4/3") && e.valve.as_ref().unwrap().n == 3).expect("a 4/3 valve");
    for ov in ["Positive", "Negative", "Zero"] {
        let mut e = base.clone();
        e.values.insert("overlap".into(), Value::from(ov));
        e.values.insert("leak".into(), Value::from(0.0));
        let mut o = alone(&e);
        let keys: Vec<String> = e.ports.keys().cloned().collect();
        let d = e.valve.clone().unwrap();
        let rest = d.rest;
        shift(&mut o, rest);
        let ctl = o.el().dcv.clone().unwrap();
        ctl.command(0, o.ctx.t);
        let mut p = vec![0.0; keys.len()];
        if let Some(i) = keys.iter().position(|k| k == "P") {
            p[i] = 100.0 * BAR;
        }
        let moving: f64 = o.port_flows(&p, &[]).iter().map(|x| x.abs()).sum();
        let at = |o: &mut One, b: usize| {
            shift(o, b);
            o.port_flows(&p, &[]).iter().map(|x| x.abs()).sum::<f64>()
        };
        let mut b0 = base.clone();
        b0.values.insert("leak".into(), Value::from(0.0));
        let mut oc = alone(&b0);
        let (q_rest, q_a) = (at(&mut oc, rest), at(&mut oc, 0));
        let want = match ov {
            "Positive" => 0.0,
            "Negative" => q_rest + q_a,
            _ => q_rest,
        };
        c.ok(close(moving, want, 1e-9, 1e-12), || format!("{ov} overlap while moving: Σ|q| {moving:e}, want {want:e}"));
    }
    c.done("switching overlap");
}
