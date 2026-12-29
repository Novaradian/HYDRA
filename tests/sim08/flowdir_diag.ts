// diagnostic: per-port flow signs and line arrows on every fluid sample sheet (both ends of every line), on hydra-core
import * as S from '@app/store';
import { CoreSim, useCore } from '@app/engine/coresim';
import { sampleProject } from '@app/project';
import { SAMPLES } from '@app/symbols';
import { livePts, endPos } from '@app/designer/model';
const fs = (globalThis as any).process.getBuiltinModule('node:fs');
export function audit(s: any, sh: any, out: string[]) {
  s.measure(); s.measure(); /* second call at the same time: no display smoothing, so it compares like for like */ const f = s.f;
  const pipesAt = new Map<string, number>(); f.pipeEnds.forEach(([a, b]: [string, string]) => { pipesAt.set(a, (pipesAt.get(a) || 0) + 1); pipesAt.set(b, (pipesAt.get(b) || 0) + 1); });   const byEN = new Map<string, number>();
  // the flow each part sends at its ports, as hydra-core reports it (the same numbers measure() walks the lines with)
  for (const e of s.els) { if (!e.el) continue; const qa: number[] | null = s.qOf(e.key); if (!qa) continue; e.nodes.forEach((x: number, a: number) => { if (x < 0) return; const k = e.el!.key + '|' + x; byEN.set(k, (byEN.get(k) || 0) + (qa[a] || 0)); }); }
  const portOf = new Map<string, [any, string]>(); f.els.forEach((e: any) => Object.keys(e.ports).forEach(k => portOf.set(f.portRaw.get(e.key + ':' + k), [e, k])));
  let n = 0;
  f.pipeEnds.forEach(([a, b]: [string, string], key: string) => { const pq = s.pipeQ.get(key); if (pq == null || pq === 0) return;
    for (const [raw, isA] of [[a, true], [b, false]] as [string, boolean][]) { const pe = portOf.get(raw); if (!pe) continue; if ((pipesAt.get(raw) || 0) > 1) continue; /* several lines on one port: oil can pass through it */ const [e, k] = pe; const nn = e.ports[k];
      const cnt = Object.values(e.ports).filter(x => x === nn).length; const q = (byEN.get(e.key + '|' + nn) || 0) / cnt; const H = s.hyd[nn];
      if (Math.abs(q) < (H ? 2e-6 : 4e-5) || Math.abs(pq) < (H ? 2e-6 : 4e-5)) continue; n++;
      const arrowOut = isA ? pq > 0 : pq < 0; if (arrowOut !== (q > 0)) out.push(`${e.tag}.${k}: part ${q > 0 ? 'sends' : 'takes'} ${(Math.abs(q) * 6e4).toFixed(2)}, arrow ${arrowOut ? 'leaves' : 'enters'} (${key}, line ${(pq * 6e4).toFixed(2)})`); } });
  // drawing order: every line is drawn from its a end
  if (sh) for (const p of sh.pipes) { if (!p.a) continue; const pts = livePts(sh, p); const ea: any = endPos(sh, p.a); if (ea && Math.hypot(pts[0][0] - ea.x, pts[0][1] - ea.y) > 1e-3) out.push(`line ${p.id} drawn from its b end`); }
  return n;
}
export async function run(_api: any, { appDir }: any) {
  const holder: any = {}; new Function('self', 'module', fs.readFileSync(appDir + '/assets/engine/core.js', 'utf8'))(holder, undefined);
  const core = await holder.HydraCore.load(fs.readFileSync(appDir + '/assets/engine/hydra_core.wasm')); useCore(core);
  const rows: any[] = [];
  for (const smp of SAMPLES as any[]) {
    const p: any = sampleProject(smp.id);
    for (const sh of Object.values(p.circuits) as any[]) {
      if (sh.type !== 'hydraulic' && sh.type !== 'pneumatic') continue;
      for (const eng of ['core']) {
        let s: any; try { s = new CoreSim(p, sh.id, { beta: 1.4e9, rho: 870, pilotAuto: true }, S.settings.value.solver as any); } catch (e: any) { rows.push({ sheet: smp.id, eng, err: e.message }); continue; }
        const valves = s.els.filter((e: any) => e.kind === 'valve') as any[]; const bad: string[] = []; let n = 0;
        const steps = [0.3, 0.4, 0.8, 1.5]; let tt = 0;
        for (const box of [-1, 0, 1]) { valves.forEach(v => { try { const np = v.el?.g?.valve?.boxes?.length || 2; v.command(box < 0 ? (v.state.pos) : Math.min(np - 1, box === 0 ? 0 : np - 1), s); } catch { } });
          for (const st of steps) { s.run(st, 1e9); tt += st; n += audit(s, sh, bad); } }
        rows.push({ sheet: smp.id + '/' + sh.name, eng, checked: n, bad: bad.length, ex: [...new Set(bad)].slice(0, 12) });
        s.destroy?.();
      }
    }
  }
  return { rows, failed: 0 };
}
