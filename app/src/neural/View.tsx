// HYDRA 0.8 live neural-network view (Simulate › Neural Networks (Live View), and the Neural networks tab under a sheet).
// Dec 28 ("very hard to see neurons working … too technical names … i dont think they learning"): one card per network
// in plain words — what it does, on or off, whether it is learning, how many examples it learned from, its score on its
// check set now against the shipped network, when it last changed — and what it is deciding right now. The drawing of
// the layers is still there behind "Show how it is built". Display only: nothing here changes a solver value.
import { h, Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import * as S from '../store';
import { Btn } from '../ui/common';
import { LIVE } from './mlp';
import { nnOf } from './setup';
import { LINE_LIVE } from './lines';
import { NET_IDS, PLAIN, NN, netFor, scores, learnTick, learnOn, learningOn, setLearning, resetToShipped, recent, ensureLearned, pdfCheckSheets, type NetId } from './learning';
import { Seg } from '../ui/common';
import { pdfNet } from '../pdfimport/partnet';
import * as Sim from '../designer/sim';

const pct = (v: number, d = 1) => Number.isFinite(v) ? v.toFixed(d) + ' %' : '—';
/** the score of a network as people read it: share right, or the readout error (lower is better) */
export function scoreText(id: NetId, v: number) { return id === 'smooth' ? pct(-v, 2) : pct(v, 1); }
export function scoreLine(id: NetId): string {
  const sc = scores(id); if (!sc) return netFor(id) ? t('working out its score …') : ''; const a = scoreText(id, sc.base.total), b = scoreText(id, sc.now.total);
  return `${a} → ${b} ${t(PLAIN[id].unit)}`;
}
const when = (ms: number) => ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : t('never');

/** a line's name as the sheet shows it: "1P1.P – 1V1.P" */
function lineName(key: string): string {
  const p: any = S.project.value; const id = key.split('|').pop(); if (!p || !id) return key;
  for (const sh of Object.values(p.circuits || {}) as any[]) { const q = (sh.pipes || []).find((x: any) => x.id === id); if (!q) continue;
    const end = (e: any) => e?.j ? t('junction') : (() => { const c = (sh.components || []).find((x: any) => x.id === e?.c); return c ? `${c.tag}.${e.p}` : '?'; })();
    return `${end(q.a)} – ${end(q.b)}`; }
  return key;
}
const flowText = (q: number, hyd: boolean) => (hyd ? (q * 60000).toFixed(2) + ' L/min' : (q / 1.185 * 60000).toFixed(1) + ' NL/min');

function Card({ id, sel, onPick }: { id: NetId; sel: boolean; onPick: () => void }) {
  const P = PLAIN[id]; const set = nnOf(S.settings.value.solver); const on = (set as any)[P.set] !== false && !!netFor(id); const learning = on && learnOn(id);
  const st = NN[id]; const m = netFor(id);
  return <div class={'nncard' + (sel ? ' sel' : '')} role="button" tabIndex={0} onClick={onPick} onKeyDown={(e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(); } }} aria-pressed={sel}>
    <div class="nnhead"><b>{t(P.name)}</b><span class={'badge ' + (on ? 'ok' : '')}>{on ? t('on') : t('off')}</span>{learning ? <span class="badge info">{t('learning')}</span> : <span class="badge">{t('not learning')}</span>}</div>
    <p class="small">{t(P.does)}</p>
    <dl class="nnfacts small">
      <dt>{t('Score on its check set')}</dt><dd>{m ? scoreLine(id) : '—'} <span class="muted">({t('shipped → now')})</span></dd>
      <dt>{t('Learned from')}</dt><dd>{st.learnedFrom.toLocaleString()} {t('examples')}{st.adopted + st.rejected ? <span class="muted"> · {st.adopted} {t('updates kept')}, {st.rejected} {t('dropped by the check')}</span> : null}{st.train.length ? <span class="muted"> · {st.train.length} {t('waiting')}</span> : null}</dd>
      <dt>{t('Last update')}</dt><dd>{when(st.lastAt)}{m?.learned ? '' : <span class="muted"> · {t('shipped weights')}</span>}</dd>
    </dl>
    {!on ? <p class="small muted">{t('Off in Settings › Solver & fluid › Neural networks.')}</p> : !learningOn() ? <p class="small muted">{t('Neural network learning is off (the switch above): it works with what it knows and does not learn.')}</p> : !learning ? <p class="small muted">{t('"Learn while I work" is off for it in Settings › Solver & fluid.')}</p> : null}
  </div>;
}

/** what the chosen network is deciding now, in plain words */
function Now({ id }: { id: NetId }) {
  const sv = Sim.simView.value; const st = NN[id];
  if (id === 'flowdir' || id === 'smooth') {
    if (!sv) return <p class="muted small">{t('Press Simulate (F5): you see here what it decides on each line, frame by frame.')}</p>;
    const rows = [...LINE_LIVE.entries()].filter(([, r]) => ((Sim.SIM as any)?.t ?? r.t) - r.t < 0.5).sort((a, b) => Math.abs(b[1].sm) - Math.abs(a[1].sm)).slice(0, 8);
    if (!rows.length) return <p class="muted small">{t('Waiting for lines that carry flow …')}</p>;
    return <table class="nntable small"><thead><tr><th>{t('Line')}</th>{id === 'flowdir' ? <><th>{t('Flow')}</th><th>{t('Decision')}</th></> : <><th>{t('Solver now')}</th><th>{t('50 ms average')}</th><th>{t('Shown')}</th></>}</tr></thead>
      <tbody>{rows.map(([k, r]) => <tr><td>{lineName(k)}</td>{id === 'flowdir'
        ? <><td class="mono">{flowText(r.sm, r.hyd)}</td><td>{!r.asked ? t('steady flow: arrow shown as the physics says') : r.hid ? `${t('arrow held back: flow is stopping')} (${Math.round(r.hideP * 100)} %)` : `${t('arrow kept: flow goes on')} (${t('stop chance')} ${Math.round(r.hideP * 100)} %)`}</td></>
        : <><td class="mono">{flowText(r.raw, r.hyd)}</td><td class="mono">{flowText(r.sm, r.hyd)}</td><td class="mono">{r.smoothed ? <b>{flowText(r.shown, r.hyd)}</b> : flowText(r.shown, r.hyd)}{r.smoothed ? '' : <span class="muted"> ({t('steady: no smoothing needed')})</span>}</td></>}</tr>)}</tbody></table>;
  }
  if (id === 'specs') { const a = recent.specs; return a.length ? <ul class="nnlist small">{a.map(r => <li><b>{r.what}</b>: {t(r.verdict)}{r.p != null ? <span class="muted"> ({t('looks right')} {Math.round(r.p * 100)} %)</span> : null}</li>)}</ul>
    : <p class="muted small">{t('Select a part and look at its values in Properties: each value it checks shows up here. Under a note, "Correct value" or "Was a slip" teaches it.')}</p>; }
  const L = pdfNet.last; return <p class="small">{L ? <>{t('Last page')} ({when(L.at)}): {t('judged')} {L.candidates} {t('possible parts')}, {t('left out')} {L.dropped}{L.kept != null ? <>, {L.kept} {t('parts found')}</> : null}.</> : t('Import a circuit PDF or paste a screenshot (File › Import): what it keeps and leaves out shows up here.')}
    {' '}<span class="muted">{t('It learns from the review (skipped parts, other parts picked) and from the imported sheet: parts you delete, turn or add.')}</span>{st.check.length ? <span class="muted"> {st.check.length} {t('of your own corrections are in its check set.')}</span> : null}</p>;
}
function Log({ id }: { id: NetId }) {
  const L = NN[id].log.slice(-6).reverse(); if (!L.length) return <p class="muted small">{t('No learning step yet.')}</p>;
  return <ul class="nnlist small">{L.map(r => <li>{when(r.at)} · {r.n} {t('examples')} · {r.adopted ? <span class="ok">{t('kept')}</span> : <span class="warn">{t('dropped')}: {t(r.why || 'worse on the check set')}</span>} <span class="muted">({t('check set')} {scoreText(id, r.cur)} → {scoreText(id, r.cand)})</span></li>)}</ul>;
}

const col = (v: number) => v >= 0 ? 'var(--acc)' : 'var(--warn)';
/** how a network is built: inputs on the left, its answer on the right, the strongest links between them */
export function NetMap({ id, height = 260, maxEdges = 200 }: { id: NetId; height?: number; maxEdges?: number }) {
  const m = netFor(id); if (!m) return null; const sizes = m.sizes(); const width = 760; const L = sizes.length;
  const run = [...LIVE.last.values()].filter(r => r.net === m.name).sort((a, b) => b.t - a.t)[0]; const acts = run ? [run.x, ...run.acts] : null;
  const xs = sizes.map((_, l) => 40 + (width - 140) * (L > 1 ? l / (L - 1) : 0)); const ys = (n: number, i: number) => { const sp = Math.min(22, (height - 16) / Math.max(1, n)); return (height - sp * (n - 1)) / 2 + sp * i; };
  const rad = (n: number) => Math.max(1.4, Math.min(6, (height - 16) / Math.max(1, n) / 2.6)); const edges: any[] = [], nodes: any[] = [], labels: any[] = [];
  for (let l = 0; l < L - 1; l++) { const R = sizes[l + 1], C = sizes[l], w = m.weightsOf(l); const idx = Array.from({ length: R * C }, (_, i) => i).sort((a, b) => Math.abs(w[b]) - Math.abs(w[a])).slice(0, maxEdges); const wm = Math.abs(w[idx[0]] || 1) || 1;
    for (const i of idx) { const r = Math.floor(i / C), c = i % C, a = Math.abs(w[i]) / wm; edges.push(<line x1={xs[l]} y1={ys(C, c)} x2={xs[l + 1]} y2={ys(R, r)} stroke={col(w[i])} stroke-width={0.3 + 1.6 * a} stroke-opacity={0.12 + 0.5 * a} />); } }
  sizes.forEach((n, l) => { const a = acts?.[l]; const r = rad(n); for (let i = 0; i < n; i++) { const v = a ? Number(a[i]) : 0; const mag = Math.min(1, Math.abs(v) / (l === 0 ? 3 : 1));
    nodes.push(<circle cx={xs[l]} cy={ys(n, i)} r={r} fill={a ? col(v) : 'var(--panel)'} fill-opacity={a ? 0.15 + 0.85 * mag : 1} stroke="var(--line2)" stroke-width="0.6" />); } });
  sizes.forEach((n, l) => labels.push(<text x={xs[l]} y={height - 2} text-anchor="middle" font-size="9" fill="var(--mute)">{l === 0 ? t('what it reads') : l === L - 1 ? t('its answer') : t('step') + ' ' + l} · {n}</text>));
  return <svg class="nnmap" viewBox={`0 0 ${width} ${height + 10}`} width="100%" role="img" aria-label={t('How the network is built')}>{edges}{nodes}{labels}</svg>;
}

/** the whole view; `compact` = the dock tab under a sheet */
export function NeuralView({ compact }: { compact?: boolean }) {
  const [id, setId] = useState<NetId>('flowdir'); const [details, setDetails] = useState(false);
  Sim.simFrame.value; learnTick.value; S.settings.value;
  useEffect(() => { LIVE.watch = true; void ensureLearned().then(() => { try { pdfCheckSheets(S.project.value); } catch { /* advice only */ } }); return () => { LIVE.watch = false; LINE_LIVE.clear(); }; }, []);
  const m = netFor(id);
  return <div class={'nnview' + (compact ? ' compact' : '')}>
    <div class="nnbar nnlearn"><b>{t('Neural network learning')}</b><Seg label={t('Neural network learning')} value={learningOn() ? 'on' : 'off'} options={[['on', t('On')], ['off', t('Off')]]} onChange={v => setLearning(v === 'on')} />
      <span class="muted small">{learningOn() ? t('On: the networks learn while you work (each one can be left out in Settings › Solver & fluid).') : t('Off: the networks keep working with what they know; none collects examples or changes.')}</span></div>
    <div class="nncards">{NET_IDS.map(k => <Card id={k} sel={k === id} onPick={() => setId(k)} />)}</div>
    <div class="nnnow"><h4>{t(PLAIN[id].name)}: {t('right now')}</h4><Now id={id} /></div>
    <div class="nnnow"><h4>{t('Learning steps')}</h4><Log id={id} />
      <p class="muted small">{t('A step is kept only if the network does at least as well as before on its check set (examples it never learns from), so it cannot get worse by learning. It never changes a pressure, flow, position or PLC value.')}</p></div>
    <div class="nnbar"><Btn kind="tb" icon={details ? 'chevron-up' : 'chevron-down'} label={details ? t('Hide how it is built') : t('Show how it is built')} pressed={details} onClick={() => setDetails(!details)} />
      <div class="grow" />{m?.learned || NN[id].learnedFrom ? <Btn kind="tb" icon="rotate-ccw" label={t('Reset to shipped')} title={t('Forget what this network learned and use the weights HYDRA shipped with')} onClick={() => resetToShipped(id)} /> : null}</div>
    {details && m && <><NetMap id={id} height={compact ? 200 : 280} maxEdges={compact ? 140 : 220} /><p class="muted small">{m.sizes().slice(1).reduce((a, b) => a + b, 0)} {t('neurons')} · {t('layers')} {m.sizes().join(' → ')} · {t('blue: pushes the answer up, orange: down; a lit circle is what it worked out on its latest run')}</p></>}
  </div>;
}
