//! C ABI over hydra-sim for WebAssembly (and any other host). Strings travel as UTF-8 bytes in wasm memory:
//! the host calls `hc_alloc(len)`, writes the bytes, and passes (ptr, len). Results come back through
//! `hc_result_ptr()` / `hc_result_len()` (valid until the next call). Every call returns 0 on success, 1 on error
//! (the result then holds the message).
use hydra_sim::Engine;
use std::cell::RefCell;

thread_local! {
    static ENGINES: RefCell<Vec<Option<Engine>>> = const { RefCell::new(Vec::new()) };
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_result(s: &str) {
    RESULT.with(|r| {
        let mut r = r.borrow_mut();
        r.clear();
        r.extend_from_slice(s.as_bytes());
    });
}

unsafe fn text<'a>(p: *const u8, n: usize) -> &'a str {
    if n == 0 {
        return "";
    }
    std::str::from_utf8(std::slice::from_raw_parts(p, n)).unwrap_or("")
}

fn with<F: FnOnce(&mut Engine) -> Result<String, String>>(h: u32, f: F) -> u32 {
    let r = ENGINES.with(|e| {
        let mut e = e.borrow_mut();
        match e.get_mut(h as usize).and_then(|x| x.as_mut()) {
            Some(eng) => f(eng),
            None => Err("no such engine".into()),
        }
    });
    match r {
        Ok(s) => {
            set_result(&s);
            0
        }
        Err(s) => {
            set_result(&s);
            1
        }
    }
}

#[no_mangle]
pub extern "C" fn hc_alloc(n: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(n.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `p` must come from `hc_alloc(n)`.
#[no_mangle]
pub unsafe extern "C" fn hc_free(p: *mut u8, n: usize) {
    drop(Vec::from_raw_parts(p, 0, n.max(1)));
}

#[no_mangle]
pub extern "C" fn hc_result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn hc_result_len() -> usize {
    RESULT.with(|r| r.borrow().len())
}

#[no_mangle]
pub extern "C" fn hc_version() -> u32 {
    set_result(concat!("hydra-core ", env!("CARGO_PKG_VERSION")));
    0
}

/// create an engine from circuit JSON; result = the handle as text
/// # Safety
/// (p, n) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_create(p: *const u8, n: usize) -> u32 {
    let js = text(p, n);
    match Engine::from_json(js) {
        Ok(eng) => {
            let h = ENGINES.with(|e| {
                let mut e = e.borrow_mut();
                e.push(Some(eng));
                e.len() - 1
            });
            set_result(&h.to_string());
            0
        }
        Err(s) => {
            set_result(&s);
            1
        }
    }
}

#[no_mangle]
pub extern "C" fn hc_destroy(h: u32) -> u32 {
    ENGINES.with(|e| {
        if let Some(x) = e.borrow_mut().get_mut(h as usize) {
            *x = None;
        }
    });
    0
}

/// advance by `dt` seconds; result = state JSON
#[no_mangle]
pub extern "C" fn hc_run(h: u32, dt: f64) -> u32 {
    with(h, |e| {
        e.run(dt)?;
        Ok(e.state().to_string())
    })
}

/// 0.8 speed: advance by `dt` seconds; result = the compact state (`Engine::state_lite`: no keys / tags / issues,
/// warnings from number `nw` on; `flags` bit 0: solver statistics too, bit 1: quiet, only the time, new warnings and error)
#[no_mangle]
pub extern "C" fn hc_run_lite(h: u32, dt: f64, nw: u32, flags: u32) -> u32 {
    with(h, |e| {
        e.run(dt)?;
        Ok(e.state_lite(nw as usize, flags & 1 != 0, flags & 2 != 0).to_string())
    })
}

/// 0.8 speed: the compact state now, without running (`Engine::state_lite`; `flags` bit 0: solver statistics too)
#[no_mangle]
pub extern "C" fn hc_state_lite(h: u32, nw: u32, flags: u32) -> u32 {
    with(h, |e| Ok(e.state_lite(nw as usize, flags & 1 != 0, false).to_string()))
}

#[no_mangle]
pub extern "C" fn hc_state(h: u32) -> u32 {
    with(h, |e| Ok(e.state().to_string()))
}

/// port flows, part capacities, node storage rates and heat at the current state (what the screen draws)
#[no_mangle]
pub extern "C" fn hc_flows(h: u32) -> u32 {
    with(h, |e| Ok(e.flows().to_string()))
}

/// every part's key and nodes, in the order `hc_flows` reports them (fixed for a run)
#[no_mangle]
pub extern "C" fn hc_layout(h: u32) -> u32 {
    with(h, |e| Ok(e.layout().to_string()))
}

/// # Safety
/// (k, kn) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_command(h: u32, k: *const u8, kn: usize, pos: i32) -> u32 {
    let key = text(k, kn).to_string();
    with(h, |e| if e.command(&key, pos as i64) { Ok("ok".into()) } else { Err(format!("no valve {}", key)) })
}

/// # Safety
/// (k, kn) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_toggle(h: u32, k: *const u8, kn: usize) -> u32 {
    let key = text(k, kn).to_string();
    with(h, |e| if e.toggle(&key) { Ok("ok".into()) } else { Err(format!("no shut-off {}", key)) })
}

/// # Safety
/// (k, kn) and (m, mn) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_set_live(h: u32, k: *const u8, kn: usize, m: *const u8, mn: usize, v: f64) -> u32 {
    let key = text(k, kn).to_string();
    let name = text(m, mn).to_string();
    with(h, |e| if e.set_live(&key, &name, v) { Ok("ok".into()) } else { Err(format!("no live value {}.{}", key, name)) })
}

/// # Safety
/// (k, kn) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_set_sol(h: u32, k: *const u8, kn: usize, on: u32, a: u32, b: u32) -> u32 {
    let key = text(k, kn).to_string();
    with(h, |e| if e.set_sol(&key, on != 0, a != 0, b != 0) { Ok("ok".into()) } else { Err(format!("no valve {}", key)) })
}

/// load a Structured Text program into the engine: JSON {src, scan, io:[…]}; errors carry line numbers
/// # Safety
/// (p, n) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_plc_load(h: u32, p: *const u8, n: usize) -> u32 {
    let js = text(p, n).to_string();
    with(h, |e| e.set_plc(&js).map(|_| "ok".into()))
}

#[no_mangle]
pub extern "C" fn hc_plc_clear(h: u32) -> u32 {
    with(h, |e| {
        e.clear_plc();
        Ok("ok".into())
    })
}

/// set a PLC variable (by name, PROGRAM.name or %address) to a JSON value (true, 3, 2.5, "text")
/// # Safety
/// (k, kn) and (v, vn) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_plc_set(h: u32, k: *const u8, kn: usize, v: *const u8, vn: usize) -> u32 {
    let name = text(k, kn).to_string();
    let val = text(v, vn).to_string();
    with(h, |e| {
        let v = match serde_json::from_str::<serde_json::Value>(&val).map_err(|x| x.to_string())? {
            serde_json::Value::Bool(b) => hydra_plc::V::B(b),
            serde_json::Value::Number(x) if x.is_i64() => hydra_plc::V::I(x.as_i64().unwrap()),
            serde_json::Value::Number(x) => hydra_plc::V::R(x.as_f64().unwrap_or(0.0)),
            serde_json::Value::String(s) => hydra_plc::V::S(s.as_str().into()),
            _ => return Err("value must be true/false, a number or a text".into()),
        };
        e.plc_set(&name, v).map(|_| "ok".into())
    })
}

/// PLC breakpoints: a JSON list of source lines, e.g. [3, 7] ([] clears them)
/// # Safety
/// (p, n) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_plc_break(h: u32, p: *const u8, n: usize) -> u32 {
    let js = text(p, n).to_string();
    with(h, |e| {
        let lines: Vec<usize> = serde_json::from_str(&js).map_err(|x| format!("breakpoints: {x}"))?;
        e.plc_breakpoints(&lines).map(|_| "ok".into())
    })
}

/// go on from a PLC breakpoint (finish the scan or stop at the next breakpoint)
#[no_mangle]
pub extern "C" fn hc_plc_resume(h: u32) -> u32 {
    with(h, |e| e.plc_resume().map(|_| "ok".into()))
}

#[no_mangle]
pub extern "C" fn hc_plc_state(h: u32) -> u32 {
    with(h, |e| Ok(e.plc_state().to_string()))
}

/// compile-check Structured Text without an engine; result = "ok" or the errors, one per line
/// # Safety
/// (p, n) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_plc_check(p: *const u8, n: usize) -> u32 {
    match hydra_plc::compile(text(p, n)) {
        Ok(vm) => {
            set_result(&vm.vars_json());
            0
        }
        Err(e) => {
            set_result(&e.join("\n"));
            1
        }
    }
}

/// 0.8 sizing sheets (crates/hydra-physics/src/props/sizing.rs): request JSON → result JSON, no engine needed
/// # Safety
/// (p, n) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_sizing(p: *const u8, n: usize) -> u32 {
    match serde_json::from_str::<serde_json::Value>(text(p, n)) {
        Ok(v) => {
            set_result(&hydra_sim::hydra_physics::props::sizing::sizing(&v).to_string());
            0
        }
        Err(e) => {
            set_result(&format!("sizing: {e}"));
            1
        }
    }
}

// ---- standalone Structured Text VM (the app's PLC panel runs ST programs on it, with either engine) ----
thread_local! {
    static VMS: RefCell<Vec<Option<hydra_plc::Vm>>> = const { RefCell::new(Vec::new()) };
}

fn json_to_v(x: &serde_json::Value) -> Result<hydra_plc::V, String> {
    Ok(match x {
        serde_json::Value::Bool(b) => hydra_plc::V::B(*b),
        serde_json::Value::Number(n) if n.is_i64() => hydra_plc::V::I(n.as_i64().unwrap()),
        serde_json::Value::Number(n) => hydra_plc::V::R(n.as_f64().unwrap_or(0.0)),
        serde_json::Value::String(s) => hydra_plc::V::S(s.as_str().into()),
        _ => return Err("value must be true/false, a number or a text".into()),
    })
}

/// compile a program into a standalone VM. `ext` = JSON [[name, type], …] host I/O names declared for the program.
/// Success: the result is {"handle": n, "vars": […]}; failure: the errors, one per line.
/// # Safety
/// (p, n) and (q, m) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_vm_new(p: *const u8, n: usize, q: *const u8, m: usize) -> u32 {
    let src = text(p, n);
    let ext: Vec<(String, String)> = match serde_json::from_str(if m == 0 { "[]" } else { text(q, m) }) {
        Ok(v) => v,
        Err(e) => {
            set_result(&format!("bad I/O list: {e}"));
            return 1;
        }
    };
    match hydra_plc::compile_with(src, &ext) {
        Ok(vm) => {
            let vars = vm.vars_json();
            let h = VMS.with(|v| {
                let mut v = v.borrow_mut();
                v.push(Some(vm));
                v.len() as u32
            });
            set_result(&format!("{{\"handle\":{h},\"vars\":{vars}}}"));
            0
        }
        Err(e) => {
            set_result(&e.join("\n"));
            1
        }
    }
}

/// one scan at time t: body = JSON {"set": {name: value, …}, "get": [name, …], "clear": true to forget an earlier fault first}; result = {"fault": null|text, "scans": n, "get": {name: value}}
/// # Safety
/// (p, n) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_vm_scan(h: u32, t: f64, p: *const u8, n: usize) -> u32 {
    let body: serde_json::Value = match serde_json::from_str(if n == 0 { "{}" } else { text(p, n) }) {
        Ok(v) => v,
        Err(e) => {
            set_result(&e.to_string());
            return 1;
        }
    };
    let r = VMS.with(|v| -> Result<String, String> {
        let mut v = v.borrow_mut();
        let vm = v.get_mut((h as usize).wrapping_sub(1)).and_then(|x| x.as_mut()).ok_or("no such PLC")?;
        if body.get("clear").and_then(|c| c.as_bool()) == Some(true) {
            vm.clear_fault();
        }
        if let Some(s) = body.get("set").and_then(|s| s.as_object()) {
            for (k, x) in s {
                vm.set(k, json_to_v(x)?)?;
            }
        }
        let _ = vm.scan_at(t); // a fault sticks in vm.fault and is reported below
        Ok(vm_result(vm, &body))
    });
    match r {
        Ok(s) => {
            set_result(&s);
            0
        }
        Err(e) => {
            set_result(&e);
            1
        }
    }
}

/// what a scan (or a resume) hands back: fault, scan count, the asked-for values, and where it is paused (or null)
fn vm_result(vm: &hydra_plc::Vm, body: &serde_json::Value) -> String {
    let mut out = serde_json::Map::new();
    if let Some(g) = body.get("get").and_then(|g| g.as_array()) {
        for k in g.iter().filter_map(|k| k.as_str()) {
            let val = vm.get(k).map(|x| x.to_json()).unwrap_or("null".into());
            out.insert(k.to_string(), serde_json::from_str(&val).unwrap_or(serde_json::Value::Null));
        }
    }
    let paused = vm.paused().map(|(pou, line, t)| serde_json::json!({"pou": pou, "line": line, "t": t}));
    serde_json::json!({"fault": vm.fault, "scans": vm.scans, "get": out, "paused": paused}).to_string()
}

/// breakpoints of a standalone PLC: a JSON list of source lines ([] clears them)
/// # Safety
/// (p, n) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_vm_break(h: u32, p: *const u8, n: usize) -> u32 {
    let js = text(p, n).to_string();
    let r = VMS.with(|v| -> Result<String, String> {
        let mut v = v.borrow_mut();
        let vm = v.get_mut((h as usize).wrapping_sub(1)).and_then(|x| x.as_mut()).ok_or("no such PLC")?;
        let lines: Vec<usize> = serde_json::from_str(&js).map_err(|e| format!("breakpoints: {e}"))?;
        vm.set_breakpoints(&lines);
        Ok("ok".into())
    });
    match r {
        Ok(s) => {
            set_result(&s);
            0
        }
        Err(e) => {
            set_result(&e);
            1
        }
    }
}

/// go on from a breakpoint; body {"get": [...]} as for hc_vm_scan, same result
/// # Safety
/// (p, n) must be valid UTF-8 bytes in wasm memory.
#[no_mangle]
pub unsafe extern "C" fn hc_vm_resume(h: u32, p: *const u8, n: usize) -> u32 {
    let body: serde_json::Value = serde_json::from_str(if n == 0 { "{}" } else { text(p, n) }).unwrap_or(serde_json::Value::Null);
    let r = VMS.with(|v| -> Result<String, String> {
        let mut v = v.borrow_mut();
        let vm = v.get_mut((h as usize).wrapping_sub(1)).and_then(|x| x.as_mut()).ok_or("no such PLC")?;
        let _ = vm.resume(); // a fault sticks in vm.fault
        Ok(vm_result(vm, &body))
    });
    match r {
        Ok(s) => {
            set_result(&s);
            0
        }
        Err(e) => {
            set_result(&e);
            1
        }
    }
}

/// all variables with their current values (for the variable table)
#[no_mangle]
pub extern "C" fn hc_vm_vars(h: u32) -> u32 {
    VMS.with(|v| match v.borrow().get((h as usize).wrapping_sub(1)).and_then(|x| x.as_ref()) {
        Some(vm) => {
            set_result(&vm.vars_json());
            0
        }
        None => {
            set_result("no such PLC");
            1
        }
    })
}

#[no_mangle]
pub extern "C" fn hc_vm_free(h: u32) {
    VMS.with(|v| {
        if let Some(x) = v.borrow_mut().get_mut((h as usize).wrapping_sub(1)) {
            *x = None;
        }
    });
}

// ---------- electric network (M4): JSON netlist in, JSON state out ----------
thread_local! {
    static ELS: std::cell::RefCell<Vec<Option<hydra_elec::Elec>>> = std::cell::RefCell::new(Vec::new());
}
fn with_el<F: FnOnce(&mut hydra_elec::Elec) -> Result<String, String>>(h: u32, f: F) -> u32 {
    ELS.with(|v| {
        let mut v = v.borrow_mut();
        match v.get_mut((h as usize).wrapping_sub(1)).and_then(|x| x.as_mut()) {
            Some(e) => match f(e) {
                Ok(s) => {
                    set_result(&s);
                    0
                }
                Err(s) => {
                    set_result(&s);
                    1
                }
            },
            None => {
                set_result("no such electric network");
                1
            }
        }
    })
}

/// netlist JSON → handle (result: {"handle":h}) or an error text
#[no_mangle]
pub unsafe extern "C" fn hc_el_new(p: *const u8, n: usize) -> u32 {
    match hydra_elec::Elec::new(text(p, n)) {
        Ok(e) => {
            let h = ELS.with(|v| {
                let mut v = v.borrow_mut();
                v.push(Some(e));
                v.len() as u32
            });
            set_result(&format!("{{\"handle\":{h}}}"));
            0
        }
        Err(e) => {
            set_result(&e);
            1
        }
    }
}

/// set an input: part id, key ("closed", "set", "reset", "pos1"), value
#[no_mangle]
pub unsafe extern "C" fn hc_el_set(h: u32, k: *const u8, kn: usize, m: *const u8, mn: usize, v: f64) -> u32 {
    let (id, key) = (text(k, kn).to_string(), text(m, mn).to_string());
    with_el(h, |e| e.set(&id, &key, v).map(|_| String::new()))
}

/// advance to absolute time t; result: state JSON with the event log of the step under "log"
#[no_mangle]
pub extern "C" fn hc_el_run(h: u32, t: f64) -> u32 {
    with_el(h, |e| {
        e.advance_to(t)?;
        let st = e.state_json();
        let log = e.take_log();
        Ok(format!("{},\"log\":{}}}", &st[..st.len() - 1], log))
    })
}

#[no_mangle]
pub extern "C" fn hc_el_state(h: u32) -> u32 {
    with_el(h, |e| Ok(e.state_json()))
}

#[no_mangle]
pub extern "C" fn hc_el_next(h: u32) -> f64 {
    ELS.with(|v| v.borrow().get((h as usize).wrapping_sub(1)).and_then(|x| x.as_ref()).map(|e| e.next_event()).unwrap_or(f64::INFINITY))
}

#[no_mangle]
pub extern "C" fn hc_el_free(h: u32) {
    ELS.with(|v| {
        if let Some(x) = v.borrow_mut().get_mut((h as usize).wrapping_sub(1)) {
            *x = None;
        }
    });
}
