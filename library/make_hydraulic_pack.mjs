// Builds HYDRA's built-in hydraulic library (hydra.library/1) from the symbol-library export
// (hydra_hyd_library.json). Usage: node library/make_hydraulic_pack.mjs <hydra_hyd_library.json> [out.zip]
// Writes app/src/library/packs/hydraulic.json (bundled into HYDRA) and, if given, the same library as a zip.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
const here = path.dirname(fileURLToPath(import.meta.url)); const require = createRequire(path.join(here, '../app/package.json'));
const src = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const DEF = { id: undefined, layer: 'L0', group: null, stroke: null, line_type: null, color: null, hidden: false, locked: false };
const r4 = n => typeof n === 'number' ? Math.round(n * 1e4) / 1e4 : n;
const cEnt = e => { const o = {}; for (const [k, v] of Object.entries(e)) { if (k === 'id' || (k in DEF && DEF[k] === v)) continue; o[k] = k === 'pts' ? v.map(p => p.map(r4)) : r4(v); } return o; };
const key = e => JSON.stringify(cEnt(e));
const cPort = p => ({ name: p.name, x: r4(p.x), y: r4(p.y), or: p.or ?? p.or_ ?? 0, role: p.role, domain: p.domain, dir: p.dir });
const common = it => { const o = { id: it.id, name: it.name, domain: it.domain, category: it.category, cls: it.cls, standard: it.standard, tags: it.tags, template: it.template };
  if (it.note) o.note = it.note; o.ents = it.ents.map(cEnt); o.ports = it.ports.map(cPort); o.specs = it.specs; return o; };
const idx = (ents, list, what, id) => { const m = new Map(); ents.forEach((e, i) => { const k = key(e); if (!m.has(k)) m.set(k, i); }); return list.map(e => { const i = m.get(key(e)); if (i == null) throw new Error(`${id}: ${what} entity not in ents`); return i; }); };
const items = [];
for (const v of src.valves) {
  const it = common(v.item); it.category = 'Directional valves (library)';
  // 0.8.2: neutral ids (hyv_<symbol no.>) and tags (only the way / position code such as 2/2); saved projects with the
  // old ids are mapped when they open (app/src/project.ts, valveIdMap)
  it.valve = { ...v.valve, id: 'hyv_' + String(v.valve.id).replace(/^[A-Za-z]+_(?=V\d)/, '') }; it.tags = (it.tags || []).filter(t => /^\d+\/\d+$/.test(t));
  it.valveBody = idx(v.item.ents, v.body.ents, 'body', v.id);
  it.valveBodyPorts = v.body.ports.map(p => p.name);
  it.vparts = { stat: idx(v.item.ents, v.vparts.stat, 'stat', v.id), move: idx(v.item.ents, v.vparts.move, 'move', v.id), boxes: v.vparts.boxes, rest: v.vparts.rest, cx: v.vparts.cx };
  it.opsAllowed = 'all'; it.data = { source: v.src, group: v.group };
  items.push(it);
}
for (const p of [...src.parts, ...src.checkFlow]) { const it = common(p); if (p.simAs) it.simAs = p.simAs; if (p.src) it.data = { source: p.src }; items.push(it); }
const manifest = { schema: 'hydra.library/1', id: 'hydra.hydraulic', name: 'HYDRA hydraulic library', version: src.version.replace(/^hyd-library-/, ''), domains: ['hydraulic'],
  description: `${src.valves.length} directional valves (operators chosen when placed) and ${src.parts.length + src.checkFlow.length} other hydraulic parts, drawn to ISO 1219-1 in HYDRA's symbol style.`,
  author: 'Novaradian', license: 'See notes', source: 'HYDRA symbol set (symbol zip).',
  notes: 'Drawn to ISO 1219-1 in HYDRA\'s symbol style.', categories: [...new Set(items.map(i => i.category))] };
const out = path.join(here, '../app/src/library/packs/hydraulic.json');
fs.writeFileSync(out, JSON.stringify({ manifest, items }));
console.log('items', items.length, 'bytes', fs.statSync(out).size);
if (process.argv[3]) { const JSZip = require('jszip'); const z = new JSZip();
  z.file('manifest.json', JSON.stringify({ ...manifest, items: 'library.json', operators: 'operators.json' }, null, 1));
  z.file('library.json', JSON.stringify({ items }));
  z.file('operators.json', fs.readFileSync(path.join(here, '../app/src/library/glyphs.json')));
  fs.writeFileSync(process.argv[3], await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })); console.log('zip', process.argv[3]); }
