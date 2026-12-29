// Builds the phone app's web content into mobile/www (Capacitor's webDir):
//   1. the normal HYDRA web build (../app/build.mjs) with HYDRA_OUT=mobile/www
//   2. lib/hydra-native.js — the phone bridge (src/native.ts + Capacitor plugins), loaded before the app
//   3. index.html — HYDRA.html with the bridge, a phone viewport and no desktop-only files
// Then `npx cap sync` copies www into the Android and iOS projects. Run from mobile/: node build.mjs
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process';
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const APP = path.join(HERE, '..', 'app'), WWW = path.join(HERE, 'www');
// The build tools (esbuild, TypeScript, Capacitor CLI) are devDependencies. With NODE_ENV=production set on the PC,
// a plain `npm ci` skips them and the build fails with a confusing "Cannot find package 'esbuild'". Say what to do instead.
const missing = [['app', APP], ['mobile', HERE]].filter(([, d]) => !fs.existsSync(path.join(d, 'node_modules', 'esbuild', 'package.json'))).map(([n]) => n);
if (missing.length) {
  console.error(`\nThe build tools are not installed in: ${missing.join(' and ')}.\n` +
    `Run in each of those folders:  npm ci --include=dev\n` +
    `(NODE_ENV is "${process.env.NODE_ENV || ''}". When it is "production", plain "npm ci" leaves out esbuild and the other build tools.\n` +
    ` In cmd you can also clear it for this window with:  set NODE_ENV=)\n`);
  process.exit(1);
}
const esbuild = await import('esbuild');

execFileSync(process.execPath, ['build.mjs'], { cwd: APP, stdio: 'inherit', env: { ...process.env, HYDRA_OUT: WWW } });
await esbuild.build({ entryPoints: [path.join(HERE, 'src/native.ts')], bundle: true, format: 'iife', target: 'es2020', minify: true, outfile: path.join(WWW, 'lib/hydra-native.js'), legalComments: 'none' });

let html = fs.readFileSync(path.join(WWW, 'HYDRA.html'), 'utf8');
const vp = '<meta name="viewport" content="width=device-width, initial-scale=1">';
if (!html.includes(vp)) throw new Error('HYDRA.html viewport tag not found');
html = html.replace(vp, '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"><meta name="hydra-shell" content="phone"><meta name="theme-color" content="#0E1A2B">');
const first = '<script src="lang/en.js"></script>';
if (!html.includes(first)) throw new Error('HYDRA.html script tags not found');
html = html.replace(first, '<script src="lib/hydra-native.js"></script>' + first);
fs.writeFileSync(path.join(WWW, 'index.html'), html);
// desktop / browser-only files are not needed inside the app
for (const f of ['HYDRA.html', 'HYDRA.bat', 'README.txt', 'sw.js', 'manifest.webmanifest', 'launcher']) fs.rmSync(path.join(WWW, f), { recursive: true, force: true });
const size = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
console.log(`phone web content: www/index.html + lib/hydra-native.js · ${(size(WWW) / 1048576).toFixed(1)} MB`);
