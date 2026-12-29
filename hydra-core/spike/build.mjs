// Builds the M0 spike: one self-contained HTML file (wasm inlined as base64, Worker from a Blob URL) that
// runs the "Power unit + actuator" sample with hydra-core. usage: node build.mjs <wasm> <cases.json> <out.html>
import fs from 'node:fs'; import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const [wasm, casesPath, out] = process.argv.slice(2);
const b64 = fs.readFileSync(wasm).toString('base64');
const core = fs.readFileSync(path.join(here, '../js/core.js'), 'utf8');
const worker = fs.readFileSync(path.join(here, '../js/worker.js'), 'utf8');
const c = JSON.parse(fs.readFileSync(casesPath, 'utf8')).cases.find(x => x.sample === 's_basic_cyl');
const tpl = fs.readFileSync(path.join(here, 'spike.html'), 'utf8');
const html = tpl.replace('/*CIRCUIT*/null', JSON.stringify(c.circuit))
  .replace('/*WORKER*/""', JSON.stringify(core + '\n' + worker))
  .replace('/*WASM*/""', JSON.stringify(b64));
fs.writeFileSync(out, html); console.log(out, (html.length / 1024).toFixed(0) + ' KB');
