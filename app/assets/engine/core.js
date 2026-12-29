// hydra-core JS glue: wraps the WebAssembly C ABI. Works in a Web Worker, a page, or Node.
// const core = await HydraCore.load(wasmBytes); const sim = core.create(circuitJson); const st = sim.run(0.02);
(function (root) {
  const enc = new TextEncoder(), dec = new TextDecoder();
  async function load(bytes) {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const x = instance.exports;
    const mem = () => new Uint8Array(x.memory.buffer);
    const put = s => { const b = enc.encode(s); const p = x.hc_alloc(b.length); mem().set(b, p); return [p, b.length]; };
    const res = () => dec.decode(mem().slice(x.hc_result_ptr(), x.hc_result_ptr() + x.hc_result_len()));
    const call = (rc) => { const r = res(); if (rc !== 0) throw new Error(r); return r; };
    const withStr = (s, f) => { const [p, n] = put(s); try { return f(p, n); } finally { x.hc_free(p, n); } };
    x.hc_version(); const version = res();
    function create(json) {
      const h = +withStr(typeof json === 'string' ? json : JSON.stringify(json), (p, n) => call(x.hc_create(p, n)));
      return {
        handle: h,
        run: dt => JSON.parse(call(x.hc_run(h, dt))),
        state: () => JSON.parse(call(x.hc_state(h))),
        // 0.8 speed: run + the compact state (no keys / tags / issues; warnings from number nw on; solver statistics when
        // asked; quiet: only the time, new warnings and error, for a step whose state nobody reads); null on an older engine
        runLite: x.hc_run_lite ? (dt, nw, stats, quiet) => JSON.parse(call(x.hc_run_lite(h, dt, nw | 0, (stats ? 1 : 0) | (quiet ? 2 : 0)))) : null,
        stateLite: x.hc_state_lite ? (nw, stats) => JSON.parse(call(x.hc_state_lite(h, nw | 0, stats ? 1 : 0))) : null,
        // what the screen draws: port flows per part, part capacities, node storage rates, heat (hc_flows); layout = each part's key and nodes
        flows: () => JSON.parse(call(x.hc_flows(h))),
        layout: () => JSON.parse(call(x.hc_layout(h))),
        command: (key, pos) => withStr(key, (p, n) => call(x.hc_command(h, p, n, pos))),
        toggle: key => withStr(key, (p, n) => call(x.hc_toggle(h, p, n))),
        setLive: (key, name, v) => withStr(key, (p, n) => withStr(name, (q, m) => call(x.hc_set_live(h, p, n, q, m, v)))),
        setSol: (key, on, a, b) => withStr(key, (p, n) => call(x.hc_set_sol(h, p, n, on ? 1 : 0, a ? 1 : 0, b ? 1 : 0))),
        // Structured Text PLC inside the engine: spec = {src, scan (s), io: [{var, in:{key,field}|{node}} | {var, out:{key, sol:'a'|'b'} | {key, live}}]}
        plcLoad: spec => withStr(typeof spec === 'string' ? spec : JSON.stringify(spec), (p, n) => call(x.hc_plc_load(h, p, n))),
        plcClear: () => call(x.hc_plc_clear(h)),
        plcSet: (name, v) => withStr(name, (p, n) => withStr(JSON.stringify(v), (q, m) => call(x.hc_plc_set(h, p, n, q, m)))),
        plcState: () => JSON.parse(call(x.hc_plc_state(h))),
        plcBreak: lines => withStr(JSON.stringify(lines || []), (p, n) => call(x.hc_plc_break(h, p, n))),
        plcResume: () => call(x.hc_plc_resume(h)),
        destroy: () => { x.hc_destroy(h); },
      };
    }
    // compile-check Structured Text: returns the program's variables, or throws the errors (one per line, with line numbers)
    const plcCheck = src => JSON.parse(withStr(src, (p, n) => call(x.hc_plc_check(p, n))));
    // a standalone Structured Text VM: ext = [[name, 'BOOL'|'REAL'|…], …] host I/O names the program may use undeclared
    function vm(src, ext) {
      const r = JSON.parse(withStr(src, (p, n) => withStr(JSON.stringify(ext || []), (q, m) => call(x.hc_vm_new(p, n, q, m)))));
      const h = r.handle;
      return {
        vars0: r.vars,
        scan: (t, set, get, clear) => JSON.parse(withStr(JSON.stringify(clear ? { set: set || {}, get: get || [], clear: true } : { set: set || {}, get: get || [] }), (p, n) => call(x.hc_vm_scan(h, t, p, n)))),
        vars: () => JSON.parse(call(x.hc_vm_vars(h))),
        // breakpoints: source lines; a scan that reaches one comes back with paused = {pou, line, t} and resume() goes on
        setBreaks: lines => withStr(JSON.stringify(lines || []), (p, n) => call(x.hc_vm_break(h, p, n))),
        resume: get => JSON.parse(withStr(JSON.stringify({ get: get || [] }), (p, n) => call(x.hc_vm_resume(h, p, n)))),
        free: () => x.hc_vm_free(h),
      };
    }
    // electric network (M4): netlist {nodes, gnd, parts:[{id,k,tag,pins,p}]}; run(t) advances to absolute time t
    function elec(net) {
      const r = JSON.parse(withStr(typeof net === 'string' ? net : JSON.stringify(net), (p, n) => call(x.hc_el_new(p, n))));
      const h = r.handle;
      return {
        set: (id, key, v) => withStr(id, (p, n) => withStr(key, (q, m) => call(x.hc_el_set(h, p, n, q, m, +v)))),
        run: t => JSON.parse(call(x.hc_el_run(h, t))),
        state: () => JSON.parse(call(x.hc_el_state(h))),
        next: () => x.hc_el_next(h),
        free: () => x.hc_el_free(h),
      };
    }
    // 0.8 sizing sheets: {kind, values, p, q, settings} → {rows, …} (crates/hydra-physics/src/props/sizing.rs); null on an older engine
    const sizing = req => x.hc_sizing ? JSON.parse(withStr(JSON.stringify(req), (p, n) => call(x.hc_sizing(p, n)))) : null;
    return { version, create, plcCheck, vm, elec, sizing };
  }
  const api = { load };
  root.HydraCore = api; if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
