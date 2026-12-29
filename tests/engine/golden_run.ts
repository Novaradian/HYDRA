// Runs the golden circuits on hydra-core, applies each circuit's hand check, and compares every probe curve with the
// curves recorded in golden/core_expected.json (the regression lock: hydra-core's own results, recorded when the classic
// solver was removed in 0.8). Writes the report (JSON + a self-contained HTML page with recorded / new plots).
// node tests/node/run.mjs app tests/engine/golden_run.ts <out.json>   (env WASM = path of hydra_wasm.wasm, ONLY = "1,5,7", HTML = report path,
//   RECORD=1 writes this run's curves as the new reference; EXPECTED=<file> reads / writes another reference file)
import { GOLDEN } from './golden_cases';
import { loadCore, runCore, Series, Golden } from './golden_lib';

const env = (globalThis as any).process.env;
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
// tolerance per probe kind: absolute floor and share of the probe's range
const TOL: Record<string, [number, number]> = { p: [0.5, 0.02], x: [1.0, 0.02], v: [0.005, 0.03], st: [0, 0.03], T: [0.1, 0.02] };
const WIN = 0.02; // a difference that disappears when the curves may shift by up to 20 ms counts as a timing difference

// fast transients: a valve command (plus its response time) and any sample where a curve jumps by more than 30 % of
// its range in one sample (end-stop contact, cushion entry, valve shift seen in the pressures); ±60 ms around each
function transients(g: Golden, o: Series, n: Series) {
  const ts: number[] = []; for (const e of [...o.events, ...n.events]) { const m = /^([\d.]+) (?:cmd|live|plc) /.exec(e); if (m) ts.push(+m[1] + 0.03); }
  for (const s of [o, n]) for (const [nm] of g.probes) { const v = s.v[nm]; const fin = v.filter(Number.isFinite); if (!fin.length) continue; const r = Math.max(...fin) - Math.min(...fin); if (!(r > 0)) continue;
    for (let i = 1; i < v.length; i++) if (Math.abs(v[i] - v[i - 1]) > 0.3 * r) ts.push(s.t[i]); }
  return ts;
}
function compare(g: Golden, o: Series, n: Series) {
  const tr = transients(g, o, n); const inTr = (t: number) => tr.some(x => t >= x - 0.06 && t <= x + 0.06);
  return g.probes.map(([nm, kind]) => {
    const A = o.v[nm], B = n.v[nm]; const len = Math.min(A.length, B.length); let pt = 0, tpt = 0, win = 0, twin = 0, calm = 0, tcalm = 0;
    const all = [...A, ...B].filter(Number.isFinite); const range = all.length ? Math.max(...all) - Math.min(...all) : 0; const [abs, rel] = TOL[kind] || [0, 0.02]; const tol = Math.max(abs, rel * range);
    for (let i = 0; i < len; i++) { const d = Math.abs(A[i] - B[i]); if (!(d <= pt)) { pt = d; tpt = n.t[i]; }
      // distance from the new value to the band the old curve (linear between samples) covers within ±WIN: the
      // smallest difference any time shift up to WIN can give
      const lo = n.t[i] - WIN, hi = n.t[i] + WIN; let mn = Infinity, mx = -Infinity; const take = (v: number) => { if (v < mn) mn = v; if (v > mx) mx = v; };
      const interp = (tt: number) => { let k = 0; while (k < o.t.length - 1 && o.t[k + 1] < tt) k++; if (k >= o.t.length - 1) return A[o.t.length - 1]; const u = Math.max(0, Math.min(1, (tt - o.t[k]) / ((o.t[k + 1] - o.t[k]) || 1))); return A[k] + u * (A[k + 1] - A[k]); };
      take(interp(Math.max(lo, o.t[0]))); take(interp(Math.min(hi, o.t[o.t.length - 1]))); for (let j = 0; j < A.length; j++) if (o.t[j] >= lo && o.t[j] <= hi) take(A[j]);
      const m = B[i] < mn ? mn - B[i] : B[i] > mx ? B[i] - mx : 0;
      if (!(m <= win)) { win = m; twin = n.t[i]; } if (!inTr(n.t[i]) && !(m <= calm)) { calm = m; tcalm = n.t[i]; } }
    return { probe: nm, kind, maxDiff: pt, atT: tpt, maxDiffShifted: win, atTShifted: twin, maxDiffSteady: calm, atTSteady: tcalm, tol, range, lenOld: A.length, lenNew: B.length };
  });
}

export async function run(_api?: any, ctx?: { appDir: string }) {
  const expFile = env.EXPECTED || (ctx?.appDir ? ctx.appDir + '/../golden/core_expected.json' : 'golden/core_expected.json');
  let EXP: any = null; try { EXP = JSON.parse(fs.readFileSync(expFile, 'utf8')); } catch { EXP = null; }
  const core = await loadCore(env.WASM || (ctx?.appDir ? ctx.appDir + '/assets/engine/hydra_core.wasm' : 'app/assets/engine/hydra_core.wasm'));
  const only = env.ONLY ? new Set(String(env.ONLY).split(',').map(Number)) : null;
  const rows: any[] = []; const rec: any[] = [];
  for (const g of GOLDEN) {
    if (only && !only.has(g.id)) continue;
    let res: any; try { res = runCore(g, core); } catch (e: any) { rows.push({ id: g.id, name: g.name, error: 'harness: ' + (e.message || e), cls: 'error' }); continue; }
    const { neu, info } = res; if (env.DUMP) fs.writeFileSync(`${env.DUMP}/g${g.id}.json`, JSON.stringify(res.json));
    rec.push({ id: g.id, name: g.name, t: neu.t, v: neu.v, events: neu.events, ...(neu.error ? { error: neu.error } : {}) });
    const hNew = (() => { if (neu.error) return { ok: false, msg: 'run error: ' + neu.error }; try { return g.check(neu, g, info); } catch (e: any) { return { ok: false, msg: 'check error: ' + (e.message || e) }; } })();
    const ref = EXP?.rows?.find((r: any) => r.id === g.id);
    const old: Series | null = ref ? { t: ref.t, v: ref.v, events: ref.events || [], ms: 0 } : null;
    const identical = !!old && JSON.stringify(old.t) === JSON.stringify(neu.t) && g.probes.every(([nm]) => JSON.stringify(old.v[nm]) === JSON.stringify(neu.v[nm]));
    const diffs = old && !neu.error ? compare(g, old, neu) : [];
    const within = diffs.length > 0 && diffs.every(d => d.maxDiff <= d.tol || d.maxDiffShifted <= d.tol);
    let cls = 'identical', why = 'bit-identical to the recorded curves';
    if (neu.error || !hNew.ok) { cls = 'fails'; why = neu.error ? 'hydra-core stopped with an error' : 'hydra-core fails the hand check'; }
    else if (!old) { cls = 'not recorded'; why = 'no recorded curves for this circuit yet (RECORD=1 records them)'; }
    else if (!identical && within) { cls = 'within tolerance'; why = 'differs from the recorded curves, within tolerance'; }
    else if (!identical) { cls = 'changed'; why = 'curves differ from the recorded ones beyond tolerance'; }
    rows.push({ id: g.id, name: g.name, cls, why, explain: g.explain || '', handNew: hNew, diffs, eventsOld: old?.events || [], eventsNew: neu.events, msNew: neu.ms, simT: neu.t[neu.t.length - 1],
      stats: (neu as any).stats, warnsNew: (neu as any).warns, errNew: neu.error,
      plot: Object.fromEntries(g.probes.map(([nm]) => [nm, { tOld: thin(old?.t || []), old: thin(old?.v[nm] || []), tNew: thin(neu.t), new: thin(neu.v[nm]) }])) });
    (globalThis as any).console.log(`#${g.id} ${cls.padEnd(17)} hand ${hNew.ok ? 'pass' : 'FAIL'} | ${hNew.msg} | ${diffs.map(d => `${d.probe} ${d.maxDiff.toExponential(2)} tol ${d.tol.toFixed(3)}`).join(', ')}`);
  }
  if (env.RECORD && !only) fs.writeFileSync(expFile, JSON.stringify({ note: 'hydra-core golden curves (tests/engine/golden_run.ts compares every run with these). Recorded ' + new Date().toISOString().slice(0, 10) + (env.RECORD_NOTE ? ': ' + env.RECORD_NOTE : '') + '. Re-record with RECORD=1 only after checking a change on purpose.', engine: 'hydra-core', rows: rec }));
  const summary = { circuits: rows.length, identical: rows.filter(r => r.cls === 'identical').length, within: rows.filter(r => r.cls === 'within tolerance').length, changed: rows.filter(r => r.cls === 'changed').map(r => r.id),
    notRecorded: rows.filter(r => r.cls === 'not recorded').map(r => r.id), fails: rows.filter(r => r.cls === 'fails' || r.cls === 'error').map(r => r.id), handNewFail: rows.filter(r => !r.handNew?.ok).map(r => r.id), recorded: !!(env.RECORD && !only) };
  if (env.HTML) fs.writeFileSync(env.HTML, html(rows, summary));
  const failed = summary.changed.length + summary.fails.length + (env.RECORD ? 0 : summary.notRecorded.length);
  return { summary, rows, failed };
}
function thin(a: number[]) { const step = Math.max(1, Math.floor(a.length / 400)); const out: number[] = []; for (let i = 0; i < a.length; i += step) out.push(+(+a[i]).toPrecision(6)); if ((a.length - 1) % step) out.push(+(+a[a.length - 1]).toPrecision(6)); return out; }

function esc(s: string) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[c]); }
function svg(p: any, nm: string) {
  const W = 300, H = 120; const xs = [...p.tOld, ...p.tNew], ys = [...p.old, ...p.new].filter(Number.isFinite); if (!ys.length) return '';
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys) + 1e-9; const X = (t: number) => 30 + (t - x0) / (x1 - x0 || 1) * (W - 35), Y = (v: number) => H - 15 - (v - y0) / (y1 - y0) * (H - 25);
  const path = (t: number[], v: number[]) => t.map((tt, i) => Number.isFinite(v[i]) ? `${i ? 'L' : 'M'}${X(tt).toFixed(1)},${Y(v[i]).toFixed(1)}` : '').join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><text x="2" y="10" font-size="9">${esc(nm)}</text><text x="2" y="${H - 15}" font-size="8">${y0.toPrecision(3)}</text><text x="2" y="18" font-size="8">${y1.toPrecision(3)}</text><text x="${W - 40}" y="${H - 3}" font-size="8">${x1.toFixed(2)} s</text>
<path d="${path(p.tOld, p.old)}" fill="none" stroke="#888" stroke-width="2.5"/><path d="${path(p.tNew, p.new)}" fill="none" stroke="#1565c0" stroke-width="1"/></svg>`;
}
function html(rows: any[], sum: any) {
  const col: any = { identical: '#2e7d32', 'within tolerance': '#1565c0', changed: '#c62828', fails: '#c62828', error: '#c62828', 'not recorded': '#ef6c00' };
  return `<!doctype html><meta charset="utf-8"><title>hydra-core golden circuits</title><style>body{font:14px system-ui,sans-serif;margin:24px;max-width:1200px}td,th{border-bottom:1px solid #ddd;padding:6px;vertical-align:top;text-align:left}table{border-collapse:collapse}.c{font-weight:600}small{color:#555}</style>
<h1>hydra-core golden circuits against their recorded curves</h1><p>${sum.circuits} circuits: <b style="color:${col.identical}">${sum.identical} bit-identical</b>, <b style="color:${col['within tolerance']}">${sum.within} within tolerance</b>, <b style="color:${col.changed}">${sum.changed.length} changed</b>, <b style="color:${col.fails}">${sum.fails.length} failing</b>${sum.notRecorded.length ? `, ${sum.notRecorded.length} not recorded` : ''}.
Grey thick line = recorded (golden/core_expected.json), thin blue line = this run. Tolerance per curve: pressure 0.5 bar or 2 % of its range, position 1 mm or 2 %, speed 5 mm/s or 3 %, temperature 0.1 K or 2 %. "Shifted" allows the curves to move up to 20 ms in time.</p>
<table><tr><th>#</th><th>Circuit</th><th>Result</th><th>Hand check</th><th>Largest difference</th><th>Run time</th></tr>
${rows.map(r => `<tr><td>${r.id}</td><td>${esc(r.name)}</td><td class="c" style="color:${col[r.cls]}">${r.cls}<br><small>${esc(r.why || '')}</small></td>
<td>${r.error ? esc(r.error) : `${r.handNew.ok ? 'pass' : '<b>fail</b>'} <small>${esc(r.handNew.msg)}</small>${r.explain ? `<br><small>${esc(r.explain)}</small>` : ''}`}</td>
<td>${(r.diffs || []).map((d: any) => `${d.probe}: ${d.maxDiff.toPrecision(3)} at ${d.atT.toFixed(3)} s, shifted ${d.maxDiffShifted.toPrecision(3)} (tol ${d.tol.toPrecision(2)})`).join('<br>')}<br><small>events recorded: ${esc((r.eventsOld || []).join(', '))}<br>events now: ${esc((r.eventsNew || []).join(', '))}</small></td>
<td>${r.msNew ?? ''} ms<br><small>${r.simT ? r.simT.toFixed(2) + ' s simulated' : ''}</small></td></tr>
<tr><td></td><td colspan="5">${r.plot ? Object.entries(r.plot).map(([k, p]) => svg(p, k)).join('') : ''}</td></tr>`).join('')}</table>`;
}
