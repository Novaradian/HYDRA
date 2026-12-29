// Screenshot / picture import screens (no browser, jsdom): File › Circuit from Screenshot or Picture exists, the Import
// dialog lists the picture entry, Ctrl+V with a screenshot on the clipboard opens the import dialog (a paste without a
// picture does not), HYDRA's own Copy marks the system clipboard, and the dialog reads a picture of a sample circuit,
// lists the parts and places one new sheet. The browser's picture decoding (createImageBitmap + canvas) is stubbed with
// the test picture's pixels, because jsdom has no canvas.   node tests/node/run.mjs app tests/pdf/picture_ui.ts out.json
import '@app/pdfimport/pdfentry';
import * as S from '@app/store';
import { sampleProject } from '@app/project';
import { sheetSvg } from '@app/designer/render';
import { needsNormalise, normalise, type Sheet } from '@app/designer/model';
import { svgToVec } from '@app/pdfimport/svgvec';
import { initPacks } from '@app/library/packs';
import { COMMANDS, bindKeys, markClip } from '@app/commands';
import { primeValves } from '../node/compare';
import { drawVec } from './rasterdraw';
import { h, render } from 'preact';
import { ModalHost } from '@app/ui/dialogs';

const fails: string[] = []; const check = (ok: any, m: string) => { if (!ok) fails.push(m); return !!ok; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const fmt = (_q: string, v: number) => String(v);
async function until(fn: () => any, ms = 90000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const r = fn(); if (r) return r; await sleep(100); } return null; }
const btn = (root: Element, text: string) => [...root.querySelectorAll('button')].find(b => b.textContent!.trim() === text) as HTMLButtonElement | undefined;

export async function run(api: any) {
  primeValves(api); await initPacks(); const out: any = {}; const w: any = window, g: any = globalThis;
  // the test picture: sample "Power unit + actuator" drawn as a light screenshot, 4 pixels per mm
  const orig = Object.values((sampleProject('s_basic_cyl') as any).circuits).find((c: any) => c.type === 'hydraulic') as Sheet; if (needsNormalise(orig)) normalise(orig);
  const img = drawVec(svgToVec(sheetSvg(orig, { sheetNo: 1, sheets: 1, fmt, pdf: true }), { texts: true }), { ppm: 4 });
  // stub the browser's picture decoding with these pixels
  let decoded = 0; g.createImageBitmap = w.createImageBitmap = async (_b: Blob) => { decoded++; return { width: img.width, height: img.height, close() {} }; };
  w.HTMLCanvasElement.prototype.getContext = function () { return { drawImage() {}, getImageData: () => ({ data: img.data, width: img.width, height: img.height }) }; };
  const shot = () => new w.File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' });
  const host = document.createElement('div'); document.body.appendChild(host); render(h(ModalHost, {}), host);

  // ---- the File menu command and the Import dialog entry ----
  const cmd = COMMANDS.find(c => c.id === 'file.importPicture'); check(cmd && /Screenshot or Picture/.test(cmd.label), 'File must have "Circuit from Screenshot or Picture…"');
  S.openModal('import'); await sleep(50);
  const entry = [...host.querySelectorAll('button.launch')].find(b => /screenshot or picture/i.test(b.textContent || ''));
  check(entry && !(entry as HTMLButtonElement).disabled, 'Import must list an enabled "Circuit from screenshot or picture" entry');
  S.closeModal(); await sleep(20);
  // the menu command takes a picture from the clipboard when there is one
  Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { read: async () => [{ types: ['image/png'], getType: async () => new w.Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) }], writeText: async (t: string) => { out.clipText = t; } } });
  await cmd?.run(); await sleep(20);
  check(S.modal.value?.name === 'pdfImport' && S.modal.value?.props?.file?.name === 'Screenshot.png', 'the menu command must open the import dialog with the clipboard picture');
  S.closeModal(); await sleep(20);

  // ---- Copy in HYDRA marks the system clipboard, so an older screenshot there is not pasted over copied parts ----
  markClip(); await sleep(10); check(out.clipText === 'HYDRA parts', 'HYDRA\'s Copy must put a short text on the system clipboard');

  // ---- Ctrl+V: a paste event holding a screenshot opens the dialog; one without a picture does not ----
  S.project.value = sampleProject('s_basic_cyl') as any; S.readOnly.value = false; bindKeys();
  const paste = (items: any[]) => { const e: any = new w.Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(e, 'clipboardData', { value: { items } }); document.body.dispatchEvent(e); return e; };
  const e0 = paste([{ kind: 'string', type: 'text/plain', getAsFile: () => null }]); await sleep(20);
  check(!S.modal.value && !e0.defaultPrevented, 'a paste with no picture must not open the import dialog');
  const e1 = paste([{ kind: 'file', type: 'image/png', getAsFile: () => shot() }]); await sleep(20);
  check(e1.defaultPrevented, 'a pasted screenshot must be taken by HYDRA');
  check(S.modal.value?.name === 'pdfImport', 'a pasted screenshot must open the import dialog');
  out.pastedName = S.modal.value?.props?.file?.name; check(out.pastedName === 'Screenshot.png', 'a pasted screenshot is named Screenshot.png');
  // a second paste while the dialog is open is left alone
  const e2 = paste([{ kind: 'file', type: 'image/png', getAsFile: () => shot() }]); check(!e2.defaultPrevented, 'a paste while a dialog is open must be left alone');

  // ---- the dialog reads the picture ----
  const before = Object.keys(S.project.value!.circuits).length;
  const list = await until(() => host.querySelector('.pdfi-list') || host.querySelector('.pdfi-msg.err'));
  check(host.querySelector('.pdfi-list'), 'the dialog must list the parts found in the picture: ' + (host.querySelector('.pdfi-msg')?.textContent || ''));
  if (!list || !host.querySelector('.pdfi-list')) return { failed: true, fails, html: host.innerHTML.slice(0, 2000) };
  check(decoded > 0, 'the picture must be decoded');
  out.title = host.querySelector('.mhead, .modal h2, h2')?.textContent; check(/from picture/.test(host.textContent || ''), 'the dialog must say it imports from a picture');
  check(!/Keep other texts/.test(host.textContent || ''), '"Keep other texts" must be hidden for a picture');
  const rows = host.querySelectorAll('.pdfi-row'); out.rows = rows.length; out.names = [...host.querySelectorAll('.pdfi-row select')].map((x: any) => x.options[x.selectedIndex]?.textContent);
  check(rows.length >= orig.components.length - 2 && rows.length <= orig.components.length + 1, `found ${rows.length} parts, the sample has ${orig.components.length}`);
  // the Neural part filter switch is there and can be turned off and on
  const nn = [...host.querySelectorAll('label.chk')].find(l => /Neural part filter/.test(l.textContent || ''))?.querySelector('input') as HTMLInputElement | undefined;
  out.nnSwitch = !!nn;
  // the switch reads the picture again: wait until that is finished (the Place button is enabled again), not just for the old list
  const ready = () => { const p = btn(host, 'Place on new sheet'); return p && !p.disabled && host.querySelector('.pdfi-list'); };
  if (nn) { nn.click(); await sleep(300); const l2 = await until(ready); out.rowsNnOff = host.querySelectorAll('.pdfi-row').length; check(l2, 'the list must come back with the filter off'); nn.click(); await sleep(300); await until(ready); await sleep(50); }
  const place = btn(host, 'Place on new sheet'); check(place && !place.disabled, 'Place on new sheet must be enabled'); place?.click(); await sleep(150);
  const p = S.project.value!; const ids = Object.keys(p.circuits); check(ids.length === before + 1, 'exactly one new sheet must be added');
  const sh = p.circuits[ids[ids.length - 1]] as Sheet; out.sheet = { name: sh.name, parts: sh.components.length, pipes: sh.pipes.length };
  check(sh.name === 'Screenshot', 'the new sheet is named after the picture');
  check(sh.components.length >= orig.components.length - 2, 'the parts must be placed');
  check(sh.pipes.length > 0, 'lines must be placed as connections');
  check(S.canUndo.value, 'placing must be one undo step');
  return { failed: fails.length > 0, fails, ...out, summary: { failed: fails.length, fails: fails.slice(0, 10), rows: out.rows, sheet: out.sheet, nnSwitch: out.nnSwitch } };
}
