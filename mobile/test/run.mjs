// Phone-shell tests that need no phone: the AI server address rules (the same cases as HYDRA.exe's Rust tests in
// desktop/src-tauri/src/ai_url.rs), file-name checks and base64 helpers of the native bridge. Run: npm test
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// the native plugins only exist inside the app; the tested functions do not call them
const stubNative = { name: 'stub-native', setup(b) {
  b.onResolve({ filter: /^@(capacitor|aparajita)\// }, a => ({ path: a.path, namespace: 'stub' }));
  b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'const p = new Proxy(function () {}, { get: (t, k) => k === "then" ? undefined : p, apply: () => p, construct: () => p }); export default p; export const Capacitor = { getPlatform: () => "web", isNativePlatform: () => false }; export const registerPlugin = () => p; export const CapacitorHttp = p; export const Filesystem = p; export const Directory = { Documents: "DOCUMENTS", Data: "DATA", Cache: "CACHE" }; export const Encoding = { UTF8: "utf8" }; export const Share = p; export const App = p; export const StatusBar = p; export const Style = {}; export const SplashScreen = p; export const Haptics = p; export const ImpactStyle = {}; export const NotificationType = {}; export const SecureStorage = p;', loader: 'js' }));
} };
const dir = mkdtempSync(join(tmpdir(), 'hydra-mobile-test-'));
const entry = join(dir, 'entry.ts');
writeFileSync(entry, `export * from ${JSON.stringify(join(here, '../src/ai_url.ts'))};\nexport { safeName, toB64, fromB64 } from ${JSON.stringify(join(here, '../src/native.ts'))};\n`);
globalThis.window ??= globalThis;
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'out.mjs'), plugins: [stubNative], logLevel: 'error' });
const M = await import(pathToFileURL(join(dir, 'out.mjs')).href);
rmSync(dir, { recursive: true, force: true });

let pass = 0; const fails = [];
const ok = (cond, msg) => { if (cond) pass++; else fails.push(msg); };
const ep = (b, p) => { try { return M.compatEndpoint(b, p); } catch (e) { return { err: String(e) }; } };
const eq = (b, p, want) => { const got = ep(b, p); ok(got === want, `${b} -> ${JSON.stringify(got)}, want ${want}`); };
const refused = (b) => { const got = ep(b, 'models'); ok(typeof got === 'object' && got.err, `should refuse ${JSON.stringify(b)}, got ${JSON.stringify(got)}`); };
const allowed = (b) => { const got = ep(b, 'models'); ok(typeof got === 'string', `should allow ${b}: ${JSON.stringify(got)}`); };

// local_servers
eq('http://localhost:11434/v1', 'chat/completions', 'http://localhost:11434/v1/chat/completions');
eq('http://127.0.0.1:1234/v1/', 'models', 'http://127.0.0.1:1234/v1/models');
eq('http://192.168.1.20:8080/v1', 'chat/completions', 'http://192.168.1.20:8080/v1/chat/completions');
eq('http://[::1]:8000/v1', 'models', 'http://[::1]:8000/v1/models');
eq('http://gpu-box.local:8000', 'models', 'http://gpu-box.local:8000/models');
allowed('http://10.0.0.5/v1'); allowed('http://172.20.1.1/v1');
// internet_needs_https
eq('https://openrouter.ai/api/v1', 'chat/completions', 'https://openrouter.ai/api/v1/chat/completions');
for (const b of ['http://openrouter.ai/api/v1', 'http://8.8.8.8/v1', 'http://172.32.0.1/v1', 'http://localhost.evil.com/v1']) refused(b);
// pasted_full_address_is_trimmed
eq('https://api.example.com/v1/chat/completions', 'chat/completions', 'https://api.example.com/v1/chat/completions');
eq('HTTPS://Api.Example.com/v1/models/', 'models', 'HTTPS://Api.Example.com/v1/models');
// bad_addresses
for (const b of ['', '   ', 'localhost:11434', 'ftp://x/v1', 'file:///etc/passwd', 'https://user:pw@api.example.com/v1', 'https://api.example.com/v1?key=1', 'https://api.example.com/v1#x', 'https://exa mple.com', 'https:///v1', 'http://']) refused(b);

// file names the bridge accepts in its own folders
for (const n of ['Press line 2.hydra', 'cyl_test.json', 'Ölpumpe (neu).hydra', 'a+b-c.hydra']) ok(M.safeName(n), 'should accept ' + n);
for (const n of ['', '../x.hydra', 'x/y.hydra', 'x\\y.hydra', '.hidden.hydra', 'x.exe', 'x.hydra\u0000', 'a'.repeat(141) + '.hydra']) ok(!M.safeName(n), 'should refuse ' + JSON.stringify(n));

// base64 round trip, including a buffer bigger than one chunk
const big = new Uint8Array(200000); for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 255;
const back = M.fromB64(M.toB64(big)); ok(back.length === big.length && back.every((v, i) => v === big[i]), 'base64 round trip');
ok(M.toB64(new TextEncoder().encode('HYDRA')) === 'SFlEUkE=', 'base64 of HYDRA');

console.log(`mobile tests: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log('  FAIL ' + f);
process.exit(fails.length ? 1 : 0);
