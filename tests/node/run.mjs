// Node test runner for HYDRA's model code (no browser): node tests/node/run.mjs <app dir> <entry.ts> [out.json]
// Needs jsdom (npm i --no-save jsdom, or JSDOM_PATH=/path/to/node_modules/jsdom). The Valve Creator of <app dir>
// is loaded in jsdom so valves are drawn exactly as in the app.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { createRequire } from 'node:module'; import { pathToFileURL } from 'node:url';
const [appDir, entry, out] = process.argv.slice(2).map((x, i) => i < 2 ? path.resolve(x) : x);
const req = createRequire(path.join(appDir, 'package.json'));
const esbuild = req('esbuild');
const jsdomPath = process.env.JSDOM_PATH || (() => { try { return createRequire(import.meta.url).resolve('jsdom'); } catch { return req.resolve('jsdom'); } })();
const { JSDOM, VirtualConsole } = await import(pathToFileURL(jsdomPath.endsWith('.js') ? jsdomPath : path.join(jsdomPath, 'lib/api.js')).href);
const stub = w => { w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } }; w.HTMLCanvasElement.prototype.getContext = () => null; w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } }); w.scrollTo = () => { }; };
// the app's globals
const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true, beforeParse: stub });
for (const k of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer', 'HTMLElement', 'Element', 'Node', 'getComputedStyle', 'matchMedia', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'CustomEvent', 'Event', 'KeyboardEvent', 'MouseEvent', 'DOMPoint', 'Blob', 'FileReader', 'SVGElement', 'HTMLCanvasElement', 'HTMLIFrameElement', 'screen', 'location', 'history', 'File'])
  if (dom.window[k] !== undefined) try { Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true }); } catch { }
// the Valve Creator (hidden renderer)
const vc = new VirtualConsole(); const vce = []; vc.on('jsdomError', e => vce.push(String(e.message || e)));
const vdom = new JSDOM(fs.readFileSync(path.join(appDir, 'assets/tools/HYDRA_Valve_Creator.html'), 'utf8'), { runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc, beforeParse: stub });
await new Promise(r => setTimeout(r, 300));
const api = vdom.window.HydraValveCreator; if (!api) { console.error('Valve Creator did not start', vce.slice(0, 3)); process.exit(2); }
// bundle the entry against <app dir>/src (imports written as @app/...)
const tmp = path.join(os.tmpdir(), 'hydra-node-' + process.pid + '.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', target: 'es2022', outfile: tmp, external: ['node:*'], nodePaths: [path.join(appDir, 'node_modules')], jsxFactory: 'h', jsxFragment: 'Fragment', loader: { '.html': 'text', '.css': 'text' }, logLevel: 'error',
  plugins: [{ name: 'app', setup(b) { b.onResolve({ filter: /^@app\// }, a => { const p = path.join(appDir, 'src', a.path.slice(5)); for (const ext of ['.ts', '.tsx', '/index.ts', '']) if (fs.existsSync(p + ext) && fs.statSync(p + ext).isFile()) return { path: p + ext }; return { path: p + '.ts' }; }); } }] });
const mod = await import(pathToFileURL(tmp).href); fs.rmSync(tmp, { force: true });
const res = await mod.run(api, { appDir });
if (out) fs.writeFileSync(out, JSON.stringify(res, null, 1));
if (res.summary) console.log(JSON.stringify(res.summary, null, 1));
process.exit(res.failed ? 1 : 0);
