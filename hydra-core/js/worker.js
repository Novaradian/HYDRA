// hydra-core Web Worker body (started from a Blob URL so it also works when the page is opened from file://).
// messages in:  {op:'init', wasm:ArrayBuffer} {op:'create', circuit, id} {op:'run', dt, id} {op:'command', key, pos, id}
//               {op:'toggle', key, id} {op:'live', key, name, v, id} {op:'sol', key, on, a, b, id} {op:'state', id} {op:'destroy'}
// messages out: {op:'ready', version} {op:'state', id, state, flows, ms} {op:'error', id, message}  (flows = sim.flows(): what the screen draws)
// A run that fails sends {op:'error'}; the page then stops the simulation with that message.
let core = null, sim = null;
self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.op === 'init') { core = await HydraCore.load(m.wasm); self.postMessage({ op: 'ready', version: core.version }); return; }
    if (m.op === 'destroy') { if (sim) sim.destroy(); sim = null; return; }
    if (m.op === 'create') { if (sim) sim.destroy(); sim = core.create(m.circuit); self.postMessage({ op: 'state', id: m.id, state: sim.state(), flows: sim.flows(), layout: sim.layout(), ms: 0 }); return; }
    if (!sim) throw new Error('no circuit loaded');
    if (m.op === 'run') { const t0 = performance.now(); const st = sim.run(m.dt); self.postMessage({ op: 'state', id: m.id, state: st, flows: sim.flows(), ms: performance.now() - t0 }); return; }
    if (m.op === 'command') sim.command(m.key, m.pos);
    else if (m.op === 'toggle') sim.toggle(m.key);
    else if (m.op === 'live') sim.setLive(m.key, m.name, m.v);
    else if (m.op === 'sol') sim.setSol(m.key, m.on, m.a, m.b);
    self.postMessage({ op: 'state', id: m.id, state: sim.state(), flows: sim.flows(), ms: 0 });
  } catch (e) { self.postMessage({ op: 'error', id: m.id, message: String(e && e.message || e) }); }
};
