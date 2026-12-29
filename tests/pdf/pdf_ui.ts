// Circuit PDF import screen (no browser, jsdom): Import lists the new entry; the dialog reads a PDF made from a sample,
// shows the parts and lines, lets a row be skipped or changed, and "Place on new sheet" adds one sheet in one undo step.
// A scanned page and a file that is not a PDF give a plain message. node tests/node/run.mjs app tests/pdf/pdf_ui.ts out.json
import '@app/pdfimport/pdfentry';
import * as S from '@app/store';
import { sampleProject } from '@app/project';
import { sheetSvg } from '@app/designer/render';
import { needsNormalise, normalise, netsOf, type Sheet } from '@app/designer/model';
import { svgToVec } from '@app/pdfimport/svgvec';
import { initPacks } from '@app/library/packs';
import { primeValves } from '../node/compare';
import { writePdf } from './pdfwrite';
import { h, render } from 'preact';
import { ModalHost } from '@app/ui/dialogs';

const fails: string[] = []; const check = (ok: any, m: string) => { if (!ok) fails.push(m); return !!ok; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const fmt = (_q: string, v: number) => String(v);
const fileOf = (bytes: Uint8Array, name: string) => { const f: any = { name, size: bytes.length, type: 'application/pdf', arrayBuffer: async () => bytes.slice().buffer }; return f as File; };
async function until(fn: () => any, ms = 60000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const r = fn(); if (r) return r; await sleep(100); } return null; }
const btn = (root: Element, text: string) => [...root.querySelectorAll('button')].find(b => b.textContent!.trim() === text) as HTMLButtonElement | undefined;

// a page that is only a picture, like a scan: one grey image over the whole A4 page
function scannedPdf() {
  const img = new Uint8Array(64 * 64).fill(200); const objs: string[] = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>'); objs.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>');
  const cs = 'q 595 0 0 842 0 0 cm /Im1 Do Q'; objs.push(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
  const head = '%PDF-1.4\n'; let body = ''; const offs: number[] = [];
  const enc = new TextEncoder(); const parts: Uint8Array[] = []; let len = 0; const add = (b: Uint8Array) => { parts.push(b); len += b.length; };
  add(enc.encode(head)); objs.forEach((o, i) => { offs.push(len); add(enc.encode(`${i + 1} 0 obj\n${o}\nendobj\n`)); });
  offs.push(len); add(enc.encode(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${img.length} >>\nstream\n`)); add(img); add(enc.encode('\nendstream\nendobj\n'));
  const xref = len; add(enc.encode(`xref\n0 6\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  void body; const out = new Uint8Array(len); let o = 0; parts.forEach(p => { out.set(p, o); o += p.length; }); return out;
}

export async function run(api: any) {
  primeValves(api); await initPacks(); const out: any = {};
  const host = document.createElement('div'); document.body.appendChild(host); render(h(ModalHost, {}), host);
  // ---- Import dialog lists the PDF entry ----
  S.openModal('import'); await sleep(50);
  const entry = [...host.querySelectorAll('button.launch')].find(b => /Circuit PDF/.test(b.textContent || ''));
  check(entry && !(entry as HTMLButtonElement).disabled, 'Import must list an enabled "Circuit PDF (.pdf)" entry');
  S.closeModal(); await sleep(20);
  // ---- a sample drawn as a PDF ----
  const src: any = sampleProject('s_basic_cyl'); const orig = Object.values(src.circuits).find((c: any) => c.type === 'hydraulic') as Sheet; if (needsNormalise(orig)) normalise(orig);
  const bytes = writePdf(svgToVec(sheetSvg(orig, { sheetNo: 1, sheets: 1, fmt, pdf: true }), { texts: true }), { k: 0.8 });
  const target: any = sampleProject('s_basic_cyl'); S.project.value = target; S.readOnly.value = false;
  const before = Object.keys(target.circuits).length;
  const elecBefore = JSON.stringify(Object.values(target.circuits).filter((c: any) => c.type === 'electric'));
  check(JSON.parse(elecBefore).length > 0, 'the target project must have an electric sheet for this check');
  S.openModal('pdfImport', { file: fileOf(bytes, 'supplier circuit.pdf') });
  const list = await until(() => host.querySelector('.pdfi-list'));
  check(list, 'the dialog must show the list of found parts'); if (!list) return { failed: true, fails, html: host.innerHTML.slice(0, 2000) };
  const rows = host.querySelectorAll('.pdfi-row'); out.rows = rows.length; out.summary = host.querySelector('.pdfi-sum')?.textContent;
  check(rows.length === orig.components.length, `found ${rows.length} parts, the sample has ${orig.components.length}`);
  check(host.querySelectorAll('.pdfi-prev svg .pdfi-box').length >= rows.length, 'every found part must be outlined in the preview');
  // skip one row, change another to an alternative or another part
  const sel0 = rows[0].querySelector('select') as HTMLSelectElement; sel0.value = 'skip'; sel0.dispatchEvent(new window.Event('change', { bubbles: true })); await sleep(30);
  check(host.querySelectorAll('.pdfi-row.skip').length === 1, 'Skip must mark the row');
  const sel1 = host.querySelectorAll('.pdfi-row')[1].querySelector('select') as HTMLSelectElement; sel1.value = 'other'; sel1.dispatchEvent(new window.Event('change', { bubbles: true })); await sleep(30);
  const search = host.querySelector('.pdfi-other input') as HTMLInputElement; check(search, '"Another part…" must open a part search');
  if (search) { search.value = 'relief'; search.dispatchEvent(new window.Event('input', { bubbles: true })); await sleep(30);
    const pick = host.querySelector('.pdfi-olist button') as HTMLButtonElement; check(pick, 'the part search must list parts'); out.otherPick = pick?.textContent; pick?.click(); await sleep(30); }
  // place
  const place = btn(host, 'Place on new sheet'); check(place && !place.disabled, 'Place on new sheet must be enabled'); place?.click(); await sleep(100);
  check(!host.querySelector('.pdfi'), 'the dialog must close after placing');
  const p = S.project.value!; const ids = Object.keys(p.circuits); check(ids.length === before + 1, 'exactly one new sheet must be added');
  const nid = ids.find(id => !target.circuits[id] || id === ids[ids.length - 1])!; const sh = p.circuits[nid] as Sheet; const node = p.nodes[nid];
  check(node && node.type === 'sheet' && node.sheetType === 'hydraulic', 'the new sheet must be a hydraulic sheet in the project tree');
  check(node && p.nodes[node.parent!]?.children.includes(nid), 'the new sheet must sit under an assembly');
  check(sh.components.length === orig.components.length - 1, `placed ${sh.components.length} parts, expected ${orig.components.length - 1} (one skipped)`);
  check(sh.pipes.length > 0 && netsOf(sh).length > 0, 'lines must be placed as connections');
  const tags = new Set(sh.components.map(c => c.tag)); check(tags.size === sh.components.length, 'tags must be unique');
  out.placed = { parts: sh.components.length, pipes: sh.pipes.length, nets: netsOf(sh).length, size: sh.size, tags: [...tags] };
  check(S.tabs.value.some(t => t.nodeId === nid), 'the new sheet must open in a tab');
  check(JSON.stringify(Object.values(p.circuits).filter((c: any) => c.type === 'electric')) === elecBefore, 'the project\'s electric sheets must stay exactly as they were');
  out.electricSheetsUnchanged = JSON.stringify(Object.values(p.circuits).filter((c: any) => c.type === 'electric')) === elecBefore;
  check(S.canUndo.value, 'placing must be one undo step');
  // ---- no project open: a new project is made ----
  S.project.value = null as any;
  S.openModal('pdfImport', { file: fileOf(bytes, 'loose.pdf') });
  await until(() => host.querySelector('.pdfi-list')); btn(host, 'Place on new sheet')?.click(); await until(() => S.project.value && Object.keys(S.project.value.circuits).length, 5000);
  check(S.project.value && Object.keys(S.project.value.circuits).length === 1, 'with no project open, a new project with the imported sheet must be made');
  out.newProject = S.project.value?.manifest.name;
  // ---- an electric circuit page: HYDRA does not import electric symbols, so it must not turn them into fluid parts ----
  const dol: any = sampleProject('s_dol'); const esh = Object.values(dol.circuits)[0] as Sheet;
  const ebytes = writePdf(svgToVec(sheetSvg(esh, { sheetNo: 1, sheets: 1, fmt, pdf: true }), { texts: true }), {});
  S.openModal('pdfImport', { file: fileOf(ebytes, 'starter.pdf') }); await until(() => host.querySelector('.pdfi-list') || (host.querySelector('.pdfi-msg') && !host.querySelector('.pdfi-msg .spin')), 60000); await sleep(200);
  out.electricPage = { rows: host.querySelectorAll('.pdfi-row').length, parts: esh.components.length, msg: host.querySelector('.pdfi-msg')?.textContent?.slice(0, 120) || null, rowNames: [...host.querySelectorAll('.pdfi-row select')].map((x: any) => x.options[x.selectedIndex]?.textContent) };
  check(/electric circuit/.test(out.electricPage.msg || ''), 'an electric page must say plainly that electric circuits are not imported');
  check(btn(host, 'Place on new sheet')?.disabled, 'Place must be disabled on an electric page');
  S.closeModal(); await sleep(20);
  // ---- a scanned page ----
  const scan = scannedPdf();
  S.openModal('pdfImport', { file: fileOf(scan, 'scan.pdf') }); await until(() => host.querySelector('.pdfi-msg:not(:has(.spin))') || host.querySelector('.pdfi-list'), 20000); await sleep(200);
  out.scanMsg = host.querySelector('.mbody')?.textContent?.slice(0, 300);
  check(/scanned picture/.test(out.scanMsg || ''), 'a scanned page must say plainly that scans are not supported');
  check(btn(host, 'Place on new sheet')?.disabled, 'Place must be disabled on a page with nothing to place');
  S.closeModal(); await sleep(20);
  // ---- not a PDF ----
  S.openModal('pdfImport', { file: fileOf(new TextEncoder().encode('hello, not a pdf'), 'notes.pdf') }); await until(() => host.querySelector('.pdfi-msg.err'), 20000);
  out.badMsg = host.querySelector('.pdfi-msg.err')?.textContent; check(out.badMsg, 'a file that is not a PDF must give a plain error');
  S.closeModal();
  out.summary2 = { failed: fails.length }; return { failed: fails.length > 0, fails, ...out, summary: { failed: fails.length, fails: fails.slice(0, 10), rows: out.rows, placed: out.placed, otherPick: out.otherPick } };
}
