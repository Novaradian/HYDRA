// Compare two snapshots from compare.ts: node tests/node/compare.mjs before.json after.json
import fs from 'node:fs';
const [a, b] = process.argv.slice(2).map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
const diffs = []; const walk = (x, y, p) => { if (typeof x !== typeof y || Array.isArray(x) !== Array.isArray(y)) { diffs.push(p); return; }
  if (x && typeof x === 'object') { const ks = new Set([...Object.keys(x), ...Object.keys(y)]); ks.forEach(k => walk(x[k], y?.[k], p + '/' + k)); return; } if (x !== y) diffs.push(p + ': ' + JSON.stringify(x) + ' → ' + JSON.stringify(y)); };
walk(a.parts, b.parts, 'parts'); walk(a.samples, b.samples, 'samples');
const sims = Object.values(b.samples).flatMap(s => Object.values(s.sheets)).filter(x => x.sim);
console.log(JSON.stringify({ parts: Object.keys(a.parts).length, samples: Object.keys(a.samples).length, simulatedSheets: sims.length, finite: sims.every(x => x.sim.finite), differences: diffs.length, first: diffs.slice(0, 20) }, null, 1));
process.exit(diffs.length ? 1 : 0);
