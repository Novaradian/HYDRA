// Builds the two small sample part libraries (hydra.library/1) that show the format for pneumatic and electrical parts.
// Usage: node library/samples/make_samples.mjs [outDir]  → writes <outDir>/hydra-pneumatic-sample.zip and hydra-electric-sample.zip
// The same JSON is kept next to this script (pneumatic/, electric/) so the format can be read without unzipping.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
const here = path.dirname(fileURLToPath(import.meta.url)); const require = createRequire(path.join(here, '../../app/package.json'));
const out = process.argv[2] || here;
const L = (x1, y1, x2, y2, o = {}) => ({ type: 'line', x1, y1, x2, y2, ...o });
const R = (x, y, w, h, o = {}) => ({ type: 'rect', x, y, w, h, ...o });
const C = (cx, cy, r, o = {}) => ({ type: 'circle', cx, cy, r, ...o });
const T = (x, y, s, h = 3, o = {}) => ({ type: 'text', x, y, s, h, ...o });
const P = (pts, closed = true, o = {}) => ({ type: 'poly', pts, closed, ...o });
const port = (name, x, y, or, role, domain, dir = 'bi') => ({ name, x, y, or, role, domain, dir });

// ---------- pneumatic ----------
const p52 = (id, name, left, right, extra = {}) => ({ id, name, domain: 'pneumatic', category: 'Sample pneumatic valves', cls: 'valve', standard: 'ISO 1219-1', tags: ['5/2', 'pneumatic', 'sample'], template: 'valve',
  valve: { schema: 'hydra.valve/1', id, name, domain: 'pneumatic', classification: 'directional', matrix: '5/2',
    boxes: [{ paths: [{ a: 'P', b: 'A', d: 'ab' }, { a: 'B', b: 'S', d: 'ab' }], blocked: ['R'] }, { paths: [{ a: 'P', b: 'B', d: 'ab' }, { a: 'A', b: 'R', d: 'ab' }], blocked: ['S'] }],
    ops: { left, right }, aux: { X: false, Y: false, L: false, LS: false } }, ...extra });
const pneu = [
  p52('smp.p52_sol', '5/2 valve, solenoid, spring return (sample)', [{ id: 'o1', type: 'solenoid', stage: 'pilot', override: 'push' }], [{ id: 'o2', type: 'spring' }],
    { specs: [{ key: 'qn', label: 'Nominal flow', qty: 'none', value: '700 l/min' }], fields: [{ key: 'coil', label: 'Coil voltage', qty: 'none', def: '24 V DC', options: ['24 V DC', '110 V AC', '230 V AC'] }],
      data: { series: 'Sample 5/2', note: 'Valve drawn by HYDRA from its hydra.valve/1 definition, like the built-in valves' } }),
  p52('smp.p52_dsol', '5/2 valve, double solenoid, detent (sample)', [{ id: 'o1', type: 'solenoid', stage: 'pilot', override: 'push' }], [{ id: 'o2', type: 'solenoid', stage: 'pilot', override: 'push' }]),
  { id: 'smp.p53_closed', name: '5/3 valve, closed centre, double solenoid (sample)', domain: 'pneumatic', category: 'Sample pneumatic valves', cls: 'valve', tags: ['5/3', 'closed centre', 'sample'], template: 'valve',
    valve: { schema: 'hydra.valve/1', id: 'smp.p53_closed', name: '5/3 closed centre', domain: 'pneumatic', classification: 'directional', matrix: '5/3',
      boxes: [{ paths: [{ a: 'P', b: 'A', d: 'ab' }, { a: 'B', b: 'S', d: 'ab' }], blocked: ['R'] }, { paths: [], blocked: ['P', 'A', 'B', 'R', 'S'] }, { paths: [{ a: 'P', b: 'B', d: 'ab' }, { a: 'A', b: 'R', d: 'ab' }], blocked: ['S'] }],
      ops: { left: [{ id: 'o1', type: 'spring' }, { id: 'o2', type: 'solenoid', stage: 'pilot', override: 'push' }], right: [{ id: 'o3', type: 'spring' }, { id: 'o4', type: 'solenoid', stage: 'pilot', override: 'push' }] }, aux: { X: false, Y: false, L: false, LS: false } } },
  { id: 'smp.p32_push', name: '3/2 valve, push button, spring return, normally closed (sample)', domain: 'pneumatic', category: 'Sample pneumatic valves', cls: 'valve', tags: ['3/2', 'push button', 'sample'], template: 'valve',
    valve: { schema: 'hydra.valve/1', id: 'smp.p32_push', name: '3/2 push button NC', domain: 'pneumatic', classification: 'directional', matrix: '3/2',
      boxes: [{ paths: [{ a: 'P', b: 'A', d: 'ab' }], blocked: ['T'] }, { paths: [{ a: 'A', b: 'T', d: 'ab' }], blocked: ['P'] }],
      ops: { left: [{ id: 'o1', type: 'manual', kind: 'pushbutton' }], right: [{ id: 'o2', type: 'spring' }] }, aux: { X: false, Y: false, L: false, LS: false } } },
  // a symbol drawn in the library itself, simulated with HYDRA's one-way flow control model
  { id: 'smp.p_flow_meterout', name: 'One-way flow control, meter-out, banjo type (sample)', domain: 'pneumatic', category: 'Sample pneumatic parts', cls: 'flow', simAs: 'p_oneway', letter: 'V', tags: ['flow control', 'meter-out', 'sample'], template: 'valve',
    ents: [L(0, -18, 0, -12), L(0, 12, 0, 18), L(-6, -12, 6, -12), L(-6, 12, 6, 12), L(-6, -12, -6, 12), P([[-9, -3], [-6, 3], [-3, -3]], false),
      L(4, -12, 4, -4), L(4, 4, 4, 12), C(4, -2, 2), L(2, -4, 6, -4), L(-10, -8, 0, 6), P([[0, 6], [-2.6, 4.4], [-0.6, 3.2]], true)],
    ports: [port('1', 0, -18, 270, 'work', 'pneumatic'), port('2', 0, 18, 90, 'work', 'pneumatic')],
    specs: [{ key: 'thread', label: 'Thread', qty: 'none', value: 'G1/8' }],
    fields: [{ key: 'open', label: 'Throttle opening', qty: 'percent', def: 50, unit: '%', min: 0, max: 100, sim: true, hint: 'Same key as HYDRA\'s one-way flow control, so it sets the simulated opening' }],
    data: { catalogue: 'Sample-FC-18', qn: '180 l/min free flow' } },
  // a cylinder drawn in the library; layer L1 marks what moves (piston and rod)
  { id: 'smp.p_cyl_32x100', name: 'Pneumatic cylinder, double acting, Ø32 × 100 (sample)', domain: 'pneumatic', category: 'Sample pneumatic parts', cls: 'cylinder', simAs: 'p_cyl_cush_adj', letter: 'A', tags: ['cylinder', 'double acting', 'sample'], template: 'cylinder',
    ents: [R(-30, -6, 60, 12), R(-22, -6, 3, 12, { layer: 'L1' }), L(-19, 0, 46, 0, { layer: 'L1' }), L(-24, -6, -24, -12), L(24, -6, 24, -12)],
    ports: [port('A', -24, -12, 270, 'work', 'pneumatic'), port('B', 24, -12, 270, 'work', 'pneumatic')],
    specs: [{ key: 'bore', label: 'Bore', qty: 'length', value: 32, unit: 'mm' }, { key: 'stroke', label: 'Stroke', qty: 'length', value: 100, unit: 'mm' }],
    fields: [{ key: 'bore', label: 'Bore', qty: 'length', def: 32, unit: 'mm', min: 8, max: 320, sim: true }, { key: 'stroke', label: 'Stroke', qty: 'length', def: 100, unit: 'mm', min: 5, max: 2000, sim: true }],
    data: { standard: 'ISO 15552 style', catalogue: 'Sample-CYL-32-100' } },
];

// ---------- electrical ----------
const elec = [
  { id: 'smp.e_prox_m12', name: 'Inductive sensor M12, PNP NO, 4 mm (sample)', domain: 'electrical', category: 'Sample electrical parts', cls: 'sensor', simAs: 'e_prox', letter: 'B', standard: 'IEC 60617', tags: ['proximity', 'M12', 'PNP', 'sample'], template: 'sensor',
    ents: [R(-7, -7, 14, 14), P([[0, 4], [4, 0], [0, -4], [-4, 0]]), T(-4.5, -6.2, 'M12', 2.4), L(-4, 7, -4, 12), L(0, 7, 0, 12), L(4, 7, 4, 12)],
    ports: [port('BN', -4, 12, 90, 'power', 'electrical'), port('BK', 0, 12, 90, 'signal', 'electrical', 'out'), port('BU', 4, 12, 90, 'power', 'electrical')],
    specs: [{ key: 'sn', label: 'Sensing distance', qty: 'length', value: 4, unit: 'mm' }, { key: 'u', label: 'Supply', qty: 'voltage', value: 24, unit: 'V' }],
    fields: [{ key: 'conn', label: 'Connection', qty: 'none', def: 'M12 plug, 4 pin', options: ['M12 plug, 4 pin', '2 m cable'] }],
    data: { catalogue: 'Sample-IND-M12', wires: { BN: 'brown +24 V', BK: 'black output', BU: 'blue 0 V' } } },
  { id: 'smp.e_lamp_green', name: 'Indicator lamp, green, 24 V LED (sample)', domain: 'electrical', category: 'Sample electrical parts', cls: 'lamp', simAs: 'e_lamp', letter: 'P', standard: 'IEC 60617', tags: ['lamp', 'green', 'sample'], template: 'load',
    ents: [C(0, 0, 5), L(-3.5, -3.5, 3.5, 3.5), L(-3.5, 3.5, 3.5, -3.5), L(0, 5, 0, 10), L(0, -5, 0, -10), T(6, 1, 'GN', 2.4)],
    ports: [port('X1', 0, 10, 90, 'power', 'electrical'), port('X2', 0, -10, 270, 'power', 'electrical')],
    specs: [{ key: 'u', label: 'Voltage', qty: 'voltage', value: 24, unit: 'V' }, { key: 'col', label: 'Colour', qty: 'none', value: 'Green' }] },
  { id: 'smp.e_valve_coil', name: 'Valve solenoid coil, 24 V DC, 2.5 W (sample)', domain: 'electrical', category: 'Sample electrical parts', cls: 'coil', simAs: 'e_sol', letter: 'Y', standard: 'IEC 60617', tags: ['coil', 'solenoid', 'sample'], template: 'load',
    ents: [R(-5, -4, 10, 8), L(-5, -4, 5, 4), L(0, 4, 0, 10), L(0, -4, 0, -10)],
    ports: [port('1', 0, 10, 90, 'power', 'electrical'), port('2', 0, -10, 270, 'power', 'electrical')],
    specs: [{ key: 'u', label: 'Coil voltage', qty: 'voltage', value: 24, unit: 'V' }, { key: 'p', label: 'Power', qty: 'power', value: 2.5, unit: 'W' }],
    fields: [{ key: 'led', label: 'LED in plug', qty: 'none', def: 'Yes', options: ['Yes', 'No'] }] },
  { id: 'smp.e_limit_roller', name: 'Limit switch, roller lever, 1 NO (sample)', domain: 'electrical', category: 'Sample electrical parts', cls: 'sensor', simAs: 'e_limit', letter: 'S', standard: 'IEC 60617', tags: ['limit switch', 'roller', 'sample'], template: 'sensor',
    ents: [L(0, 10, 0, 4), L(0, 4, -5, -4), L(0, -10, 0, -4), C(-7, -2, 1.6), L(-5.6, -1, -3, 1)],
    ports: [port('13', 0, 10, 90, 'signal', 'electrical'), port('14', 0, -10, 270, 'signal', 'electrical')], specs: [] },
  // drawn and listed only: an electrical class the simulation has no model for (no simAs)
  { id: 'smp.e_terminal_box', name: 'Junction box, 4 terminals (sample)', domain: 'electrical', category: 'Sample electrical parts', cls: 'junction', letter: 'X', standard: 'IEC 60617', tags: ['junction box', 'sample'], template: 'passive',
    ents: [R(-12, -6, 24, 12), C(-6, 0, 1.2), C(-2, 0, 1.2), C(2, 0, 1.2), C(6, 0, 1.2)],
    ports: [port('1', -6, 6, 90, 'power', 'electrical'), port('2', -2, 6, 90, 'power', 'electrical'), port('3', 2, 6, 90, 'power', 'electrical'), port('4', 6, 6, 90, 'power', 'electrical')], specs: [] },
];

const libs = [
  { dir: 'pneumatic', zip: 'hydra-pneumatic-sample.zip', manifest: { schema: 'hydra.library/1', id: 'sample.pneumatic', name: 'Sample pneumatic library', version: '1.0.0', domains: ['pneumatic'], author: 'HYDRA', license: 'MIT', description: 'Shows the library format for pneumatic parts: valves drawn by HYDRA from a valve definition, a drawn flow control and a drawn cylinder that use HYDRA\'s simulation models.', items: 'library.json' }, items: pneu },
  { dir: 'electric', zip: 'hydra-electric-sample.zip', manifest: { schema: 'hydra.library/1', id: 'sample.electric', name: 'Sample electrical library', version: '1.0.0', domains: ['electrical'], author: 'HYDRA', license: 'MIT', description: 'Shows the library format for electrical parts: sensor, lamp, coil and limit switch that use HYDRA\'s electrical logic, and one part that is drawn only.', items: 'library.json' }, items: elec },
];
const JSZip = require('jszip');
for (const l of libs) {
  l.manifest.categories = [...new Set(l.items.map(i => i.category))];
  const d = path.join(here, l.dir); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(l.manifest, null, 1)); fs.writeFileSync(path.join(d, 'library.json'), JSON.stringify({ items: l.items }, null, 1));
  const z = new JSZip(); z.file('manifest.json', JSON.stringify(l.manifest, null, 1)); z.file('library.json', JSON.stringify({ items: l.items }, null, 1));
  fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, l.zip), await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  console.log(l.zip, l.items.length, 'items');
}
