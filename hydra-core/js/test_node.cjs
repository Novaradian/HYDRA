// Runs the exported samples through the WebAssembly build in Node, same 3 phases as the native runner.
const fs = require('fs'); const HC = require('./core.js');
(async () => {
  const [wasm, casesPath, outPath] = process.argv.slice(2);
  const core = await HC.load(fs.readFileSync(wasm)); console.error(core.version);
  const cases = JSON.parse(fs.readFileSync(casesPath, 'utf8')).cases; const runs = [];
  for (const c of cases) {
    const name = `${c.sample}/${c.sheet}`; const t0 = Date.now(); const r = { case: name, phases: [] };
    try {
      const sim = core.create(c.circuit); const keys = c.circuit.els.filter(e => e.valve).map(e => [e.key, e.valve.n]);
      for (let k = 0; k < 3; k++) { if (k === 1) keys.forEach(([key]) => sim.command(key, 0)); if (k === 2) keys.forEach(([key, n]) => sim.command(key, n - 1));
        const t1 = Date.now(); const st = sim.run(1.0); r.phases.push({ t: st.t, p: st.p, els: st.els, warns: st.warns, T: st.T, ms: Date.now() - t1, stats: st.stats }); }
      sim.destroy();
    } catch (e) { r.error = String(e.message || e); }
    r.ms = Date.now() - t0; console.error(name, r.ms, 'ms', r.error || ''); runs.push(r);
  }
  fs.writeFileSync(outPath, JSON.stringify({ runs }));
})();
