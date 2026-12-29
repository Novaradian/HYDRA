// Checks the built spike HTML without a browser: takes its inlined worker source, wasm and circuit, runs the worker
// code in a Node worker thread (with a self/postMessage shim), extends the cylinder, and reads the result.
const fs = require('fs'); const { Worker } = require('worker_threads');
const html = fs.readFileSync(process.argv[2], 'utf8');
const grab = name => { const i = html.indexOf('const ' + name + ' = ') + name.length + 9; const j = html.indexOf(';\n', i); return JSON.parse(html.slice(i, j)); };
const src = grab('WORKER_SRC'), b64 = grab('WASM_B64'), circuit = grab('CIRCUIT');
const shim = "const { parentPort } = require('worker_threads'); const self = globalThis; self.postMessage = m => parentPort.postMessage(m); parentPort.on('message', d => self.onmessage({ data: d }));\n";
const w = new Worker(shim + src, { eval: true });
const bin = Buffer.from(b64, 'base64'); const ab = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length);
const valve = circuit.els.find(e => e.valve); let step = 0; const t0 = Date.now(); let wall = 0;
w.on('message', m => {
  if (m.op === 'error') { console.log('FAIL', m.message); process.exit(1); }
  if (m.op === 'ready') { console.log('ready', m.version); w.postMessage({ op: 'create', circuit, id: 'c' }); return; }
  if (m.op === 'state') { wall += m.ms || 0; step++;
    if (step === 1) { w.postMessage({ op: 'command', key: valve.key, pos: 0 }); return; }
    if (m.state.t < 3.0 - 1e-9) { w.postMessage({ op: 'run', dt: 1 / 60, id: 'r' }); return; }
    const cyl = m.state.els.find(e => e.kind === 'actuator');
    console.log('t', m.state.t.toFixed(3), 'cylinder', (cyl.state.x * 1000).toFixed(1), 'mm', cyl.state.mode, 'engine ms per sim s', (wall / m.state.t).toFixed(1), 'frames', step);
    const ok = cyl.state.x > 0.29 && /seated|end/.test(cyl.state.mode);
    console.log(ok ? 'PASS cylinder reached the end of stroke' : 'FAIL'); process.exit(ok ? 0 : 1);
  }
});
w.postMessage({ op: 'init', wasm: ab }, [ab]);
