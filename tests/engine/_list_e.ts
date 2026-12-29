import { geomOf } from '@app/designer/geom';
import { STD } from '@app/stdlib';
export async function run() { const out: string[] = [];
  for (const it of (STD as any[]).filter((x: any) => x.domain === 'electrical' || /^e_/.test(x.id))) { let g: any; try { g = geomOf('std:' + it.id); } catch (e) { out.push(it.id + ' ERR'); continue; }
    out.push(`${it.id} cls=${g.cls} simAs=${it.simAs || ''} ports=${g.ports.map((q: any) => q.key + ':' + q.name).join(',')} sp=${JSON.stringify((it.params || it.sp || []).map ? (it.params || it.sp || []).map((s: any) => s.k || s.key || s.id) : '')}`); }
  return out; }
