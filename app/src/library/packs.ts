// Part libraries (hydra.library/1): zips of ready-to-use parts that work like HYDRA's own standard parts.
// A library brings symbols (Sketcher entities), ports, specs, per-instance parameter fields, extra data and a
// declarative simulation mapping: `simAs` names the built-in HYDRA part whose model it uses, valves carry a
// hydra.valve/1 definition. Nothing in a library is ever run as code.
// The hydraulic library (276 parts) ships built in; imported libraries are kept in the browser (IndexedDB).
import { signal, computed } from '@preact/signals';
import JSZip from 'jszip';
import { STD, STD_VALVES, type Ent, type Port, type StdItem } from '../symbols';
import { kvGet, kvSet } from '../db';
import { addGlyphs, glyphs, mountOps, parseOpsKey, opsKey, allOpCodes, opOfCode, type Op, type Glyph } from './ops';
import HYD from './packs/hydraulic.json';

export const PACK_SCHEMA = 'hydra.library/1';
const KV = 'hydra.libraryPacks.v1';
export type PackManifest = { schema: string; id: string; name: string; version: string; domains?: string[]; description?: string; author?: string; license?: string; source?: string; notes?: string; categories?: string[] };
export type Pack = { manifest: PackManifest; items: any[]; operators?: Record<string, Glyph>; builtin?: boolean; imported?: string };
export type PackItem = StdItem & { pack: string; simAs?: string; letter?: string; fields?: any[]; data?: Record<string, any>; libValve?: { def: any; body: Ent[]; bodyPorts: Port[]; vparts: { stat: Ent[]; move: Ent[]; boxes: number; rest: number; cx: number }; opsAllowed: string[] }; opsAllowed?: string[]; animLayer?: string; variantOf?: string; ops?: { left: Op[]; right: Op[] } };
export type ImportReport = { ok: boolean; pack?: PackManifest; added: number; replaced?: boolean; skipped: { id: string; why: string }[]; warnings: string[]; errors: string[] };

export const DOMAINS = ['hydraulic', 'pneumatic', 'electrical'];
export const ROLES = ['work', 'supply', 'return', 'pilot', 'drain', 'signal', 'suction', 'exhaust', 'power', 'coolant', 'vacuum'];
export const ENT_TYPES = ['line', 'circle', 'arc', 'rect', 'poly', 'spline', 'text'];
// classes the simulation knows (anything else is drawn and documented; two working ports act as a plain connection)
export const SIM_CLS = ['pump', 'pumpmotor', 'source', 'valve', 'pressure', 'check', 'flow', 'shutoff', 'cylinder', 'rotary', 'motor', 'accumulator', 'receiver', 'gauge', 'switch', 'sensor', 'filter', 'cooler', 'heater', 'dryer', 'lubricator', 'connection', 'frl', 'silencer', 'exhaust', 'logic', 'vacuum', 'intensifier', 'cartridge', 'nozzle', 'charging', 'compensator', 'drive', 'tank'];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/, PACK_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const MAX_ITEMS = 5000, MAX_ZIP = 50 * 1024 * 1024;

let k = 0;
const base = (o: any): Ent => ({ id: 'pk' + (k++), layer: 'L0', group: null, stroke: null, line_type: null, color: null, hidden: false, locked: false, ...o });
const fin = (n: any) => typeof n === 'number' && isFinite(n);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

export const packs = signal<Pack[]>([]);
const byId = new Map<string, PackItem>();
const variants = new Map<string, PackItem>(); // operator variants, made on first use
export const packItems = computed(() => { packs.value; return [...byId.values()]; });
export const packVersion = computed(() => packs.value.map(p => p.manifest.id + '@' + p.manifest.version).join(','));

// ---------- validation (one item) ----------
function checkEnt(e: any): string {
  if (!e || typeof e !== 'object' || !ENT_TYPES.includes(e.type)) return 'unknown drawing element ' + JSON.stringify(e?.type);
  const nums: Record<string, string[]> = { line: ['x1', 'y1', 'x2', 'y2'], circle: ['cx', 'cy', 'r'], arc: ['cx', 'cy', 'r', 'a0', 'a1'], rect: ['x', 'y', 'w', 'h'], text: ['x', 'y', 'h'], poly: [], spline: [] };
  for (const f of nums[e.type]) if (!fin(e[f])) return `${e.type}: ${f} is not a number`;
  if ((e.type === 'poly' || e.type === 'spline') && (!Array.isArray(e.pts) || e.pts.length < 2 || e.pts.some((p: any) => !Array.isArray(p) || !fin(p[0]) || !fin(p[1])))) return `${e.type}: points are not valid`;
  if (e.type === 'text' && (typeof e.s !== 'string' || e.s.length > 200)) return 'text: s must be a string (max 200 characters)';
  if (e.stroke != null && !fin(e.stroke)) return 'stroke is not a number';
  return '';
}
function checkPorts(ps: any, dom: string): string {
  if (!Array.isArray(ps)) return 'ports must be a list';
  for (const p of ps) { if (!p || typeof p.name !== 'string' || !p.name || p.name.length > 12) return 'a port has no valid name'; if (!fin(p.x) || !fin(p.y)) return `port ${p.name}: x / y are not numbers`;
    if (p.role && !ROLES.includes(p.role)) return `port ${p.name}: unknown role ${p.role}`; if (p.domain && !DOMAINS.includes(p.domain)) return `port ${p.name}: unknown domain ${p.domain}`; void dom; }
  return '';
}
export function checkValveDef(d: any): string {
  if (!d || typeof d !== 'object') return 'valve definition missing';
  const m = /^(\d)\/(\d)$/.exec(String(d.matrix || '')); if (!m) return 'valve matrix must look like 4/3';
  const np = +m[1], npos = +m[2]; if (np < 2 || np > 6 || npos < 2 || npos > 6) return 'valve matrix out of range (2–6 ports, 2–6 positions)';
  if (!Array.isArray(d.boxes) || d.boxes.length !== npos) return `valve needs ${npos} boxes`;
  if (!d.ops || !Array.isArray(d.ops.left) || !Array.isArray(d.ops.right)) return 'valve ops.left / ops.right missing';
  const names: Record<number, string[]> = { 2: ['A', 'P'], 3: ['A', 'P', 'T'], 4: ['A', 'B', 'P', 'T'], 5: ['A', 'B', 'R', 'P', 'S'], 6: ['A', 'C', 'B', 'P', 'D', 'T'] };
  for (const b of d.boxes) for (const p of (b?.paths || [])) if (!names[np].includes(p.a) || !names[np].includes(p.b) || p.a === p.b) return `valve path ${p.a}→${p.b} uses a port the ${d.matrix} layout does not have`;
  for (const o of [...d.ops.left, ...d.ops.right]) { const ok = ['spring', 'detent', 'pilot', 'solenoid', 'proportional', 'servo', 'manual'].includes(o?.type); if (!ok) return 'unknown operator type ' + JSON.stringify(o?.type); if (o.glyph && !glyphs[o.glyph]) return 'unknown operator glyph ' + o.glyph; }
  return '';
}
const npos = (d: any) => +String(d.matrix).split('/')[1];
function restOf(d: any) { const n = npos(d); if (n === 3) return 1; const ls = d.ops.left.some((o: any) => o.type === 'spring'), rs = d.ops.right.some((o: any) => o.type === 'spring'); if (n === 2) { if (rs && !ls) return 1; if (ls && !rs) return 0; } const r = d.restManual; return (r != null && r < n) ? r : 1; }
// a valve drawing without a given split: port leads (vertical lines ending on a port) stay, everything else slides
function autoVparts(ents: Ent[], ports: Port[], d: any) {
  const onPort = (x: number, y: number) => ports.some(p => Math.abs(p.x - x) < .01 && Math.abs(p.y - y) < .01);
  const stat = ents.filter(e => e.type === 'line' && Math.abs(e.x1 - e.x2) < .01 && (onPort(e.x1, e.y1) || onPort(e.x2, e.y2)) && e.line_type !== 'dashed');
  const rest = restOf(d); return { stat, move: ents.filter(e => !stat.includes(e)), boxes: npos(d), rest, cx: rest * 4 + 2 };
}
function opsAllowedOf(x: any): string[] { if (x === 'all' || x == null) return allOpCodes(); if (!Array.isArray(x)) return []; return x.map((c: string) => opOfCode(c) ? c : glyphs[c] ? 'g:' + c : '').filter(Boolean); }

// normalise one library item into a standard part; returns the reason when it cannot be used
export function normItem(raw: any, packId: string, warn: (s: string) => void): PackItem | string {
  if (!raw || typeof raw !== 'object') return 'not an object';
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return 'id must be letters, digits, _ . - (max 80)';
  if (typeof raw.name !== 'string' || !raw.name.trim()) return 'name missing';
  if (!DOMAINS.includes(raw.domain)) return 'domain must be hydraulic, pneumatic or electrical';
  if (typeof raw.cls !== 'string' || !raw.cls) return 'cls (part class) missing';
  const ents = raw.ents == null ? [] : raw.ents; if (!Array.isArray(ents)) return 'ents must be a list';
  for (const e of ents) { const w = checkEnt(e); if (w) return w; }
  const pw = checkPorts(raw.ports || [], raw.domain); if (pw) return pw;
  if (raw.specs != null && !Array.isArray(raw.specs)) return 'specs must be a list';
  const it: PackItem = { id: raw.id, name: String(raw.name).slice(0, 160), domain: raw.domain, category: String(raw.category || 'Library parts').slice(0, 80), cls: raw.cls, standard: String(raw.standard || (raw.domain === 'electrical' ? 'IEC 60617' : 'ISO 1219-1')).slice(0, 80),
    tags: Array.isArray(raw.tags) ? raw.tags.map(String).slice(0, 30) : [], template: String(raw.template || 'passive'), note: raw.note ? String(raw.note).slice(0, 1000) : undefined, pack: packId,
    ents: ents.map((e: any) => base(e)), ports: (raw.ports || []).map((p: any) => ({ name: p.name, x: p.x, y: p.y, or: fin(p.or) ? p.or : fin(p.or_) ? p.or_ : 0, role: p.role || 'work', domain: p.domain || raw.domain, dir: p.dir || 'bi' })),
    specs: (raw.specs || []).filter((s: any) => s && typeof s.key === 'string').map((s: any) => ({ key: s.key, label: String(s.label || s.key), qty: s.qty || 'none', value: typeof s.value === 'number' ? s.value : String(s.value ?? ''), ...(s.unit ? { unit: String(s.unit) } : {}) })) };
  if (raw.letter && /^[A-Z]$/.test(raw.letter)) it.letter = raw.letter;
  if (raw.data && typeof raw.data === 'object') it.data = clone(raw.data);
  if (Array.isArray(raw.fields)) it.fields = raw.fields.filter((f: any) => f && typeof f.key === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(f.key)).map((f: any) => ({ key: f.key, label: String(f.label || f.key).slice(0, 80), qty: f.qty || 'none', def: f.def, unit: f.unit, min: f.min, max: f.max, options: Array.isArray(f.options) ? f.options.map(String) : undefined, sim: !!f.sim, hint: f.hint ? String(f.hint) : undefined }));
  if (raw.simAs != null) { if (STD.some(x => x.id === raw.simAs)) it.simAs = raw.simAs; else warn(`${raw.id}: simAs ${raw.simAs} is not a HYDRA part — simulated by its class only`); }
  if (raw.cls === 'cylinder' && raw.anim !== false && ents.some((e: any) => e.layer === 'L1')) it.animLayer = 'L1';
  if (!SIM_CLS.includes(raw.cls) && raw.domain !== 'electrical' && !it.simAs) warn(`${raw.id}: class ${raw.cls} has no simulation model (drawn and listed only)`);
  if (raw.valve) {
    const vw = checkValveDef(raw.valve); if (vw) return vw;
    const def = clone(raw.valve); def.schema = def.schema || 'hydra.valve/1'; def.domain = raw.domain === 'pneumatic' ? 'pneumatic' : 'hydraulic'; def.aux = def.aux || { X: false, Y: false, L: false, LS: false };
    it.cls = 'valve';
    if (!ents.length) { (it as any).valve = def; it.opsAllowed = raw.opsAllowed === false ? [] : opsAllowedOf(raw.opsAllowed); } // drawn by HYDRA's valve renderer, like the stock valves
    else {
      const ref = (e: any) => typeof e === 'number' ? ents[e] : e; // vparts / valveBody may point at ents by index
      if ([...(raw.valveBody || []), ...(raw.vparts?.stat || []), ...(raw.vparts?.move || [])].some((e: any) => typeof e === 'number' && !ents[e])) return 'vparts / valveBody index out of range';
      const body: Ent[] = Array.isArray(raw.valveBody) ? raw.valveBody.map((e: any) => base(ref(e))) : [];
      for (const e of body) { const w = checkEnt(e); if (w) return 'valveBody ' + w; }
      let vp: any = raw.vparts;
      if (vp && Array.isArray(vp.stat) && Array.isArray(vp.move)) { for (const e of [...vp.stat, ...vp.move]) { const w = checkEnt(ref(e)); if (w) return 'vparts ' + w; } vp = { stat: vp.stat.map((e: any) => base(ref(e))), move: vp.move.map((e: any) => base(ref(e))), boxes: fin(vp.boxes) ? vp.boxes : npos(def), rest: fin(vp.rest) ? vp.rest : restOf(def), cx: fin(vp.cx) ? vp.cx : restOf(def) * 4 + 2 }; }
      else vp = autoVparts(it.ents!, it.ports, def);
      const bodyNames = new Set((Array.isArray(raw.valveBodyPorts) ? raw.valveBodyPorts : body.length ? it.ports.filter(p => p.role !== 'pilot' || !['X', 'Y'].includes(p.name)) : it.ports).map((p: any) => typeof p === 'string' ? p : p?.name));
      it.libValve = { def, body, bodyPorts: it.ports.filter(p => bodyNames.has(p.name)), vparts: vp, opsAllowed: body.length && raw.opsAllowed !== false ? opsAllowedOf(raw.opsAllowed) : [] };
    }
  }
  return it;
}

// ---------- registry ----------
function rebuild(list: Pack[]) {
  byId.clear(); list.forEach(p => p.items.forEach((it: PackItem) => { if (!byId.has(it.id)) byId.set(it.id, it); }));
  variants.clear(); packs.value = list;
}
const stockIds = () => new Set([...STD.map(x => x.id), ...STD_VALVES.map(x => x.id)]);
// raw pack JSON → registered pack (items validated, clashes skipped)
export function loadPack(raw: { manifest: any; items: any[]; operators?: any }, others: Pack[], builtin = false): { pack: Pack | null; report: ImportReport } {
  const rep: ImportReport = { ok: false, added: 0, skipped: [], warnings: [], errors: [] }; const m = raw?.manifest;
  if (!m || m.schema !== PACK_SCHEMA) { rep.errors.push(`manifest.json: schema must be "${PACK_SCHEMA}"`); return { pack: null, report: rep }; }
  if (typeof m.id !== 'string' || !PACK_RE.test(m.id)) rep.errors.push('manifest.json: id must be 3–64 lower-case letters, digits, . _ -');
  if (typeof m.name !== 'string' || !m.name.trim()) rep.errors.push('manifest.json: name missing');
  if (typeof m.version !== 'string' || !/^\d+(\.\d+){0,3}([-+][\w.]+)?$/.test(m.version)) rep.errors.push('manifest.json: version must look like 1.0.0');
  if (!Array.isArray(raw.items)) rep.errors.push('library.json: items list missing'); else if (raw.items.length > MAX_ITEMS) rep.errors.push(`library.json: more than ${MAX_ITEMS} items`);
  if (rep.errors.length) return { pack: null, report: rep };
  if (raw.operators && typeof raw.operators === 'object') { const good: Record<string, Glyph> = {}; Object.entries(raw.operators).forEach(([gk, g]: [string, any]) => { if (/^[a-z0-9_]{1,40}$/.test(gk) && g && Array.isArray(g.g) && fin(g.len) && fin(g.vmin) && fin(g.vmax) && ['spring', 'pilot', 'solenoid', 'proportional', 'manual'].includes(g.type) && g.g.every((p: any) => Array.isArray(p) && ['L', 'P', 'C'].includes(p[0]))) good[gk] = { src: String(g.src || ''), type: g.type, label: String(g.label || gk), cat: String(g.cat || 'Other'), g: g.g, len: g.len, vmin: g.vmin, vmax: g.vmax, cps: g.cps }; else rep.warnings.push(`operators.json: ${gk} skipped (not a valid operator glyph)`); }); addGlyphs(good); }
  const stock = stockIds(); const taken = new Map<string, string>(); others.filter(p => p.manifest.id !== m.id).forEach(p => p.items.forEach((x: any) => taken.set(x.id, p.manifest.name)));
  const items: PackItem[] = []; const seen = new Set<string>();
  raw.items.forEach((r: any, i: number) => {
    const id = typeof r?.id === 'string' ? r.id : '#' + (i + 1);
    if (stock.has(id)) { rep.skipped.push({ id, why: 'same id as a HYDRA standard part' }); return; }
    if (taken.has(id)) { rep.skipped.push({ id, why: 'same id as a part of the library “' + taken.get(id) + '”' }); return; }
    if (seen.has(id)) { rep.skipped.push({ id, why: 'id used twice in this library' }); return; }
    const it = normItem(r, m.id, w => rep.warnings.push(w)); if (typeof it === 'string') { rep.skipped.push({ id, why: it }); return; }
    seen.add(id); items.push(it);
  });
  rep.added = items.length; rep.ok = true; rep.pack = { schema: m.schema, id: m.id, name: String(m.name).slice(0, 120), version: m.version, domains: Array.isArray(m.domains) ? m.domains.filter((d: string) => DOMAINS.includes(d)) : [...new Set(items.map(x => x.domain))], description: m.description ? String(m.description).slice(0, 2000) : '', author: m.author ? String(m.author).slice(0, 200) : '', license: m.license ? String(m.license).slice(0, 200) : '', source: m.source ? String(m.source).slice(0, 300) : '', notes: m.notes ? String(m.notes).slice(0, 4000) : '' };
  return { pack: { manifest: rep.pack, items, operators: raw.operators, builtin }, report: rep };
}

// built-in hydraulic library, then the imported ones from the browser store
const builtinPack = loadPack(HYD as any, [], true).pack!;
rebuild([builtinPack]);
let stored: any[] = [];
export async function initPacks() {
  try { const v = await kvGet<any[]>(KV, []); stored = Array.isArray(v) ? v : []; } catch { stored = []; }
  const list = [builtinPack];
  for (const raw of stored) { try { const r = loadPack(raw, list); if (r.pack) list.push({ ...r.pack, imported: raw.imported }); } catch (e) { console.warn('part library skipped', e); } }
  rebuild(list);
}
async function persist() { await kvSet(KV, stored); }

// ---------- import / remove / export ----------
export async function readLibraryZip(data: ArrayBuffer | Blob): Promise<{ raw: any; warnings: string[]; errors: string[] }> {
  const warnings: string[] = [], errors: string[] = []; const size = (data as any).byteLength ?? (data as any).size ?? 0;
  if (size > MAX_ZIP) return { raw: null, warnings, errors: ['The file is larger than 50 MB'] };
  let z: JSZip; try { z = await JSZip.loadAsync(data); } catch { return { raw: null, warnings, errors: ['Not a zip file'] }; }
  const names = Object.keys(z.files).filter(n => !z.files[n].dir);
  const man = names.filter(n => /(^|\/)manifest\.json$/.test(n)).sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (!man) return { raw: null, warnings, errors: ['manifest.json not found in the zip'] };
  const root = man.slice(0, man.length - 'manifest.json'.length);
  const read = async (p: string) => { const f = z.file(root + p); if (!f) return undefined; try { return JSON.parse(await f.async('string')); } catch { errors.push(p + ' is not valid JSON'); return undefined; } };
  const manifest = await read('manifest.json'); if (!manifest) return { raw: null, warnings, errors: errors.length ? errors : ['manifest.json is empty'] };
  const lib = await read(typeof manifest.items === 'string' ? manifest.items : 'library.json');
  const operators = await read(typeof manifest.operators === 'string' ? manifest.operators : 'operators.json');
  names.filter(n => /\.(js|mjs|html?|exe|dll|bat|cmd|ps1|sh|wasm)$/i.test(n)).forEach(n => warnings.push(`${n.slice(root.length)} ignored — a library cannot run code`));
  const items = Array.isArray(lib) ? lib : lib?.items;
  if (!items) errors.push('library.json with an items list not found');
  return { raw: errors.length ? null : { manifest, items, ...(operators ? { operators } : {}) }, warnings, errors };
}
export async function importLibrary(data: ArrayBuffer | Blob): Promise<ImportReport> {
  const z = await readLibraryZip(data);
  if (!z.raw) return { ok: false, added: 0, skipped: [], warnings: z.warnings, errors: z.errors };
  const cur = packs.value; if (z.raw.manifest?.id === builtinPack.manifest.id) return { ok: false, added: 0, skipped: [], warnings: z.warnings, errors: ['This library is built into HYDRA already'] };
  const { pack, report } = loadPack(z.raw, cur); report.warnings.unshift(...z.warnings);
  if (!pack) return report;
  if (!pack.items.length) { report.ok = false; report.errors.push('No usable parts in this library'); return report; }
  const now = new Date().toISOString(); const prev = stored.findIndex(r => r.manifest?.id === pack.manifest.id);
  const keep = { manifest: z.raw.manifest, items: z.raw.items.filter((r: any) => pack.items.some(x => x.id === r?.id)), ...(z.raw.operators ? { operators: z.raw.operators } : {}), imported: now };
  if (prev >= 0) { stored[prev] = keep; report.replaced = true; } else stored.push(keep);
  await persist(); rebuild([...cur.filter(p => p.manifest.id !== pack.manifest.id), { ...pack, imported: now }]);
  return report;
}
export async function removeLibrary(id: string) {
  const p = packs.value.find(x => x.manifest.id === id); if (!p || p.builtin) return false;
  stored = stored.filter(r => r.manifest?.id !== id); await persist(); rebuild(packs.value.filter(x => x.manifest.id !== id)); return true;
}
// a registered pack back to a library zip (the same format it was imported in)
export async function exportLibrary(id: string): Promise<Blob | null> {
  const p = packs.value.find(x => x.manifest.id === id); if (!p) return null;
  const raw = p.builtin ? HYD as any : stored.find(r => r.manifest?.id === id); if (!raw) return null;
  const z = new JSZip(); z.file('manifest.json', JSON.stringify({ ...raw.manifest, items: 'library.json', ...(raw.operators ? { operators: 'operators.json' } : {}) }, null, 1));
  z.file('library.json', JSON.stringify({ items: raw.items })); if (raw.operators) z.file('operators.json', JSON.stringify(raw.operators));
  return z.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

// ---------- lookup, incl. operator variants: <id>~<left ops>|<right ops> ----------
export const isVariant = (id: string) => id.includes('~');
export const baseId = (id: string) => id.split('~')[0];
export function packItem(id: string): PackItem | undefined {
  const it = byId.get(id); if (it) return it; const i = id.indexOf('~'); if (i < 0) return undefined;
  let v = variants.get(id); if (v) return v; const b = byId.get(id.slice(0, i)); if (!b) return undefined;
  const ops = parseOpsKey(id.slice(i + 1)); if (!ops || !canChooseOps(b)) return undefined;
  v = makeVariant(b, ops.left, ops.right, id); if (v) variants.set(id, v); return v;
}
export const canChooseOps = (it: any) => !!(it?.libValve?.opsAllowed?.length || it?.opsAllowed?.length);
export const opsOf = (it: any): { left: Op[]; right: Op[] } => it?.ops || (it?.libValve ? it.libValve.def.ops : it?.valve?.ops) || { left: [], right: [] };
export const allowedOps = (it: any): string[] => it?.libValve?.opsAllowed || it?.opsAllowed || [];
export const variantId = (it: any, left: Op[], right: Op[]) => { const b = it.variantOf || it.id; const dk = opsKey(opsOf(byId.get(b)).left, opsOf(byId.get(b)).right), nk = opsKey(left, right); return nk === dk ? b : b + '~' + nk; };
function makeVariant(b: PackItem, left: Op[], right: Op[], id: string): PackItem | undefined {
  const opName = (o: Op) => o.glyph ? glyphs[o.glyph]?.label.toLowerCase() : o.type === 'manual' ? (o.kind === 'general' ? 'manual' : o.kind) : o.type === 'solenoid' ? 'solenoid' + (o.stage === 'pilot' ? ' (pilot)' : '') + (o.override === 'push' ? ' + override' : '') : o.type;
  const act = [...new Set([...left, ...right].filter(o => o.type !== 'spring').map(opName))].join(', ') + ([...left, ...right].some(o => o.type === 'spring') ? ', spring' : '');
  const specs = b.specs.map(s => s.key === 'act' ? { ...s, value: act } : s);
  if ((b as any).valve) { const def = { ...clone((b as any).valve), ops: { left: clone(left), right: clone(right) } }; return { ...b, id, valve: def, specs, variantOf: b.id, ops: { left, right } } as any; }
  const lv = b.libValve!; const def = { ...clone(lv.def), ops: { left: clone(left), right: clone(right) } };
  const m = mountOps(lv.body, left, right, npos(def), def.domain);
  const bodyKeys = new Set(lv.body.map(ek)); const moveBody = lv.vparts.move.filter(e => bodyKeys.has(ek(e)));
  const used = new Set(lv.bodyPorts.map(p => p.name)); const extra = m.ports.map(p => { let nm = p.name, i = 2; while (used.has(nm)) nm = p.name + i++; used.add(nm); return { ...p, name: nm }; });
  const rest = restOf(def);
  return { ...b, id, ents: [...lv.body, ...m.ents], ports: [...lv.bodyPorts, ...extra], specs, variantOf: b.id, ops: { left, right }, libValve: { ...lv, def, vparts: { ...lv.vparts, move: [...moveBody, ...m.ents], rest, cx: rest * 4 + 2 } } };
}
const ek = (e: any) => JSON.stringify(Object.keys(e).filter(x => x !== 'id').sort().map(x => [x, e[x]]));
