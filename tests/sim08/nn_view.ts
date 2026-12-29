// 0.8 live neural-network view (Simulate › Neural Networks (Live View)…, and the "Neural networks" tab under a sheet).
// Dec 28: plain words ("very hard to see neorons working and reading as it conteins some too technical names"):
//  - the menu command, the dock tab and the large view exist and render
//  - one card per network with its plain name, on / off, learning or not, examples learned from, its score on its
//    check set shipped → now, and the last update; no layer / neuron / activation words on the main view
//  - "right now": during a real run (the app's own simStart, hydra-core) the arrow and smoothing decisions of named lines
//  - "Show how it is built" opens the layer drawing (one circle per neuron) and only then
//  - Settings › Solver & fluid shows the four networks with "Learn while I work" and no early warning / step guide
//  - Dec 28 (evening): "Neural network learning: On / Off" at the top of the box (Off greys out each "Learn while I work",
//    Apply saves it) and on the live map (switches at once, saved)
//  - with the view open and learning on, pressures, positions and speeds are bit-for-bit the same as with no view
// node tests/node/run.mjs app tests/sim08/nn_view.ts out.json
import * as S from '@app/store';
import * as SimMod from '@app/designer/sim';
import { useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { h, render } from 'preact';
import * as st from '@app/designer/state';
import { HydDesigner } from '@app/designer/Designer';
import { ModalHost } from '@app/ui/dialogs';
import { COMMANDS } from '@app/commands';
import { NeuralView } from '@app/neural/View';
import { ValueHint } from '@app/neural/ValueHint';
import { LIVE } from '@app/neural/mlp';
import { NET_IDS, PLAIN, netFor, learningOn } from '@app/neural/learning';
import { primeValves } from '../node/compare';
const tick = () => new Promise(r => setTimeout(r, 20));
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
const JARGON = /\b(layer|layers|neuron|neurons|activation|softmax|tanh|sigmoid|weights?|logit|epoch|loss|gradient|inputs?)\b/i;

async function runOnce(withView: boolean, root: any, frames = 150) {
  const base = S.settings.value; S.settings.value = { ...base, elecSolver: false, solver: { ...base.solver, nn: { flow: true, smooth: true, specs: true, pdf: true } } } as any;
  const p: any = sampleProject('s_basic_cyl'); S.project.value = p; const sh: any = Object.values(p.circuits).find((s: any) => s.type === 'hydraulic');
  if (withView) { render(h(NeuralView, {}), root); await tick(); }
  const ok = SimMod.simStart(sh.id, { local: true }); if (!ok) throw new Error('simStart refused');
  const sim: any = SimMod.SIM; const v = sim.els.find((e: any) => e.kind === 'valve' && typeof e.command === 'function' && (e.n || 0) >= 2); const sig: number[] = []; let html = '';
  for (let k = 0; k < frames; k++) {
    if (v && k === 30) { try { v.command(0, sim); } catch { } } if (v && k === 110) { try { v.command(v.n - 1, sim); } catch { } }
    SimMod.simStepOnce(); if (withView && k % 10 === 9) await tick();
    for (const x of sim.p) sig.push(x); for (const e of sim.els) if (e.kind === 'actuator' && e.state) sig.push(e.state.x, e.state.v);
    if (withView && k === 40) { await tick(); html = root.innerHTML; }
  }
  const out = { sig, html, nnOn: !!sim.nnLines, learning: !!sim.nnLines?.learn };
  SimMod.simStop(); await tick(); if (withView) { render(null, root); await tick(); }
  S.settings.value = base; return out;
}

export async function run(api: any, ctx: { appDir: string }) {
  primeValves(api);
  const g: any = globalThis; g.requestAnimationFrame = () => 0; g.cancelAnimationFrame = () => { };
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(ctx.appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  useCore(await holder.HydraCore.load(fs.readFileSync(ctx.appDir + '/assets/engine/hydra_core.wasm')));
  const R: any[] = []; const check = (name: string, ok: boolean, info: any = '') => R.push({ name, ok: !!ok, info: typeof info === 'string' ? info : JSON.stringify(info).slice(0, 600) });
  const root = document.createElement('div'); document.body.appendChild(root);
  const oe = console.error; const errs: string[] = []; console.error = (...a: any[]) => { errs.push(a.map(String).join(' ').slice(0, 300)); };
  const text = (el: any) => (el.textContent || '').replace(/\s+/g, ' ');

  // 1. where to open it
  const cmd = COMMANDS.find(c => c.id === 'sim.neural'); check('menu command Simulate › Neural Networks (Live View)… exists', !!cmd, cmd?.label);
  cmd?.run(); render(h(ModalHost, {}), root); await tick(); check('the command opens the large view', /nnview/.test(root.innerHTML), root.innerHTML.slice(0, 200)); S.closeModal(); await tick(); render(null, root); await tick();
  { const p: any = sampleProject('s_basic_cyl'); S.project.value = p; S.readOnly.value = false; const n: any = Object.values(p.nodes).find((x: any) => x.type === 'sheet' && x.sheetType === 'hydraulic');
    st.dock.value = { open: true, tab: 'neural' } as any; const droot = document.createElement('div'); document.body.appendChild(droot);
    let err = ''; try { render(h(HydDesigner, { tab: { id: 'tn', title: 'x', kind: 'designer', designer: 'hydraulic', nodeId: n.id } as any }), droot); await tick(); await tick(); } catch (e: any) { err = String(e?.stack || e).slice(0, 300); }
    const tabBtn = [...droot.querySelectorAll('[role=tab]')].find((b: any) => /Neural networks/.test(b.textContent)); check('sheet dock has a "Neural networks" tab', !!tabBtn, err || [...droot.querySelectorAll('[role=tab]')].map((b: any) => b.textContent));
    check('the dock tab shows the network cards', /nncard/.test(droot.innerHTML), err);
    st.dock.value = { open: false, tab: 'rules' } as any; await tick(); await tick(); check('closing the tab closes the view', !/nncard/.test(droot.innerHTML) && LIVE.watch === false, LIVE.watch); }

  // 2. the cards: plain names and facts, no jargon on the main view
  render(h(NeuralView, {}), root); await tick();
  // scores are worked out in the background (the Value check's check set is large): wait for them, at most 20 s
  { const t0 = Date.now(); while (/working out its score/.test(root.textContent || '') && Date.now() - t0 < 20000) await tick(); check('scores of all four networks shown within 20 s of opening', !/working out its score/.test(root.textContent || ''), (Date.now() - t0) + ' ms'); }
  const cards = [...root.querySelectorAll('.nncard')]; const names = cards.map((c: any) => c.querySelector('b')?.textContent);
  check('four cards with plain names: Arrow direction, Number smoothing, Value check, PDF part finder', JSON.stringify(names) === JSON.stringify(NET_IDS.map(id => PLAIN[id].name)), names);
  const ct = cards.map(text);
  check('each card says what it does, on / off, learning or not, examples learned from, score shipped → now, last update', ct.every(s => /\b(on|off)\b/.test(s) && /learning/.test(s) && /Learned from/.test(s) && /→/.test(s) && /shipped → now/.test(s) && /Last update/.test(s)), ct[0]);
  check('Arrow direction card shows its score as correct arrows', /% → [\d.]+ % correct arrows/.test(ct[0]), ct[0]);
  check('Number smoothing card shows its score as readout error', /% → [\d.]+ % readout error/.test(ct[1]), ct[1]);
  const main = text(root); check('no layer / neuron / activation words on the main view', !JARGON.test(main), (main.match(JARGON) || [])[0]);
  check('the layer drawing is hidden until "Show how it is built"', !root.querySelector('svg.nnmap'), '');
  const btn = [...root.querySelectorAll('button')].find((b: any) => /Show how it is built/.test(b.textContent)) as any; btn?.click(); await tick();
  const m = netFor('flowdir')!; const circles = root.querySelectorAll('svg.nnmap circle').length; const want = m.sizes().reduce((a, b) => a + b, 0);
  check(`"Show how it is built" draws the network: ${want} circles (${m.sizes().join('-')})`, circles === want, { circles, want });
  render(null, root); await tick();

  // 3. live run with the view open; physics against a run with no view
  const plain = await runOnce(false, root); LIVE.last.clear();
  const live = await runOnce(true, root);
  check('networks attached to the run and learning from it', live.nnOn && live.learning, live);
  const same = plain.sig.length === live.sig.length && plain.sig.every((x, i) => x === live.sig[i]);
  check(`physics unchanged with the view open and learning on (${plain.sig.length} values)`, same, { la: plain.sig.length, lb: live.sig.length });
  const tmp = document.createElement('div'); tmp.innerHTML = live.html; const now = text(tmp);
  check('right now: named lines with the arrow decision (e.g. "1P1.P – junction … arrow")', /1P1\.P/.test(now) && /(arrow (kept|held back)|steady flow: arrow shown)/.test(now), now.slice(0, 300));

  // 4. the Value check note under a value, with its two answers
  { const r = { qty: 'pressure', cls: 'pump', domain: 'hydraulic', def: 2e7, min: null, max: null } as any; const v = 2e10;
    render(h(ValueHint, { r, v }), root); await tick(); const t0 = text(root);
    const bs = [...root.querySelectorAll('button')].map((b: any) => b.textContent);
    check('Value check note with "Correct value" and "Was a slip" under a ×1000 value', /1,000 times/.test(t0) && bs.includes('Correct value') && bs.includes('Was a slip'), { t0, bs });
    ([...root.querySelectorAll('button')].find((b: any) => b.textContent === 'Correct value') as any)?.click(); await tick(); await tick(); const t1 = text(root);
    check('after "Correct value" the note is gone and says it learns from it', !/1,000 times/.test(t1) && /will not be flagged again/.test(t1), t1);
    render(null, root); await tick(); }
  // 4. Settings › Solver & fluid
  { const p: any = sampleProject('s_basic_cyl'); S.project.value = p; S.openModal('settings'); render(h(ModalHost, {}), root); await tick();
    const tabB = [...root.querySelectorAll('button,[role=tab]')].find((b: any) => /Solver/.test(b.textContent)) as any; tabB?.click(); await tick();
    const box = root.querySelector('.nnbox'); const bt = box ? text(box) : '';
    check('Settings › Solver & fluid lists the four networks with "Learn while I work"', !!box && NET_IDS.every(id => bt.includes(PLAIN[id].name)) && (bt.match(/Learn while I work/g) || []).length === 4, bt.slice(0, 400));
    check('Settings has no early warning or step guide', !!box && !/early warning|step guide/i.test(bt), bt.slice(0, 200));
    const lr = box?.querySelector('.nnlearn'); const segB = lr ? [...lr.querySelectorAll('button')] as any[] : [];
    check('Settings › Solver & fluid: "Neural network learning" On / Off at the top of the box, On by default', !!lr && box!.firstElementChild?.nextElementSibling === lr && /Neural network learning/.test(text(lr)) && segB.map(b => b.textContent).join('|') === 'On|Off' && segB[0].getAttribute('aria-checked') === 'true', lr ? text(lr) : 'none');
    segB[1]?.click(); await tick(); const cbs = [...root.querySelectorAll('.nnbox .nnrow .row input[type=checkbox]')] as any[];
    check('Settings: Off greys out every "Learn while I work"', cbs.length === 4 && cbs.every(c => c.disabled), cbs.map(c => c.disabled));
    const apply = [...root.querySelectorAll('button')].find((b: any) => b.textContent === 'Apply') as any; apply?.click(); await tick();
    check('Settings: Apply saves learning Off', learningOn() === false && (S.settings.value.solver as any).nn?.learning === false, (S.settings.value.solver as any).nn);
    S.closeModal(); await tick(); render(null, root); await tick();
    render(h(NeuralView, {}), root); await tick(); const mb = [...root.querySelectorAll('.nnview .nnlearn button')] as any[];
    check('live map: the same switch at the top, showing Off', mb.length === 2 && mb[1].getAttribute('aria-checked') === 'true' && /does not learn|none collects/.test(text(root)), mb.map(b => b.getAttribute('aria-checked')));
    mb[0]?.click(); await tick();
    check('live map: On switches learning on at once and saves it', learningOn() === true && (S.settings.value.solver as any).nn?.learning === true, (S.settings.value.solver as any).nn);
    render(null, root); await tick(); }

  console.error = oe;
  check('no errors printed while rendering', errs.length === 0, errs.slice(0, 3));
  return { pass: R.filter(r => r.ok).length, fail: R.filter(r => !r.ok).length, failed: R.some(r => !r.ok), checks: R };
}
