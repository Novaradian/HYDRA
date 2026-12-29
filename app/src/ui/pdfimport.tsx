// Circuit PDF import: read one page of a vector PDF, show what was recognised, let the user fix the doubtful parts,
// then place it as a new sheet. The same dialog takes a picture (a screenshot pasted with Ctrl+V, a PNG or JPG): the
// picture is turned into lines first (pdfimport/raster.ts). Everything runs on this PC; nothing is sent anywhere.
import { h, Fragment } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import * as S from '../store';
import * as Pj from '../project';
import { STD } from '../symbols';
import { packItems } from '../library/packs';
import { geomOf } from '../designer/geom';
import { t } from '../i18n';
import { Icon, Seg } from './common';
import { Modal } from './dialogs';
import { openPdf, pageVec } from '../pdfimport/pdfread';
import { analyse, analyseAuto, buildSheet, chosen, type Analysis, type Choice, type Domain } from '../pdfimport/build';
import { wanted } from '../pdfimport/templates';
import { rasterToVec } from '../pdfimport/raster';
import { decodePicture, isPicture } from '../pdfimport/picture';
import { pdfNet, pdfNetOf } from '../pdfimport/partnet';
import { apply as applyM } from '../pdfimport/match';
import { pdfReview, pdfCheckSheets, ensureLearned } from '../neural/learning';
import { nnOf } from '../neural/setup';
import type { Vec } from '../pdfimport/vec';

type Kind = 'auto' | Domain;
const allRefs = () => [...STD, ...S.stdValveItems.value, ...packItems.value].map((x: any) => 'std:' + x.id);
const pct = (f: number) => Math.round(Math.max(0, Math.min(1, f)) * 100) + '%';
const nameOf = (ref: string) => { try { return geomOf(ref).name || ref; } catch { return ref; } };
const wait = () => new Promise(r => setTimeout(r, 30));   // let the dialog paint "Reading…" before the heavy work

export function PdfImportDlg({ file }: { file: File }) {
  const pic = isPicture(file); const [picV, setPicV] = useState<Vec | null>(null); const [nn, setNn] = useState(pdfNet.on && nnOf(S.settings.value.solver).pdf);
  // Dec 28: the PDF part finder learns from what was done to earlier imported sheets (deleted, turned, added parts)
  useEffect(() => { void ensureLearned().then(() => { try { pdfCheckSheets(S.project.value); } catch { /* advice only */ } }); }, []);
  const [doc, setDoc] = useState<any>(null); const [pages, setPages] = useState(0); const [page, setPage] = useState(1);
  const [kind, setKind] = useState<Kind>('auto'); const [busy, setBusy] = useState(pic ? t('Reading the picture…') : t('Opening the PDF…'));
  const [an, setAn] = useState<Analysis | null>(null); const [err, setErr] = useState('');
  const [ch, setCh] = useState<Choice[]>([]); const [sel, setSel] = useState(-1); const [keep, setKeep] = useState(true);
  const [onlyCheck, setOnlyCheck] = useState(false); const [other, setOther] = useState(-1); const [q, setQ] = useState('');
  const close = () => S.closeModal();

  useEffect(() => { (async () => { try {
    if (pic) { await wait(); const img = await decodePicture(file); await wait(); setPicV(rasterToVec(img).v); setDoc({ picture: true }); setPages(1); return; }
    const d = await openPdf(new Uint8Array(await file.arrayBuffer())); setDoc(d); setPages(d.numPages); } catch (e: any) { setErr(String(e?.message || e)); setBusy(''); } })(); }, []);
  useEffect(() => { if (!doc) return; let live = true; (async () => {
    setBusy(pic ? t('Finding parts in the picture…') : t('Reading page') + ' ' + page + '…'); setAn(null); setErr(''); setSel(-1); setOther(-1); await wait();
    pdfNet.on = nn;
    try { const v = pic ? picV! : await pageVec(doc, page); await wait(); const refs = allRefs();
      const a = kind === 'auto' ? analyseAuto(v, refs) : analyse(v, refs, kind);
      if (!live) return; setAn(a); setCh(a.mo.found.map(() => ({ pick: -1 }))); }
    catch (e: any) { if (live) setErr(String(e?.message || e)); }
    if (live) setBusy(''); })(); return () => { live = false; }; }, [doc, page, kind, nn]);

  const fluid = useMemo(() => allRefs().filter(r => { try { return wanted(geomOf(r)); } catch { return false; } }).map(r => ({ ref: r, name: nameOf(r) })), []);
  const rows = useMemo(() => an ? an.mo.found.map((f, i) => ({ f, i })).sort((a, b) => (+b.f.check - +a.f.check) || (a.f.box[1] - b.f.box[1]) || (a.f.box[0] - b.f.box[0])) : [], [an]);
  const shown = rows.filter(r => !onlyCheck || r.f.check);
  const nCheck = rows.filter(r => r.f.check).length;
  const setChoice = (i: number, c: Choice) => setCh(ch.map((x, k) => k === i ? c : x));

  const place = async () => {
    if (!an) return; const base = file.name.replace(/\.(pdf|png|jpe?g|bmp|gif|webp)$/i, '') + (pages > 1 ? ' p' + page : '');
    const out = buildSheet(an, ch, { name: base, keepTexts: keep });
    if (!S.project.value) await Pj.createProject({ name: file.name.replace(/\.(pdf|png|jpe?g|bmp|gif|webp)$/i, ''), template: 'blank', unitSystem: S.prefs.value.unitSystem });
    const p = S.project.value; if (!p) return;
    if (S.readOnly.value) { S.toast(t('The project is read-only'), 'warn'); return; }
    const parent = Object.values(p.nodes).find(n => n.type === 'assembly')?.id || p.rootId;
    const n = S.mkNode('sheet', base, parent, { sheetType: an.domain, size: out.sheet.size } as any);
    S.mutate(pic ? t('Import circuit from picture') : t('Import circuit PDF'), d => { d.nodes[n.id] = n; d.nodes[parent].children.push(n.id); d.circuits[n.id] = { ...(out.sheet as any), id: n.id, name: base }; });
    // Dec 28: the review's answers teach the PDF part finder (skipped = not a part, another part picked = wrong guess)
    if (nn) { try { pdfReview(an, ch, out, n.id, applyM); } catch { /* advice only */ } }
    close(); S.openSheetTab(n.id);
    S.notify(`${t('Circuit imported')}: ${out.placed} ${t('parts')}, ${out.pipes} ${t('lines')}${out.skipped ? `, ${out.skipped} ${t('skipped')}` : ''}${out.open ? `, ${out.open} ${t('open line ends to check')}` : ''}`, out.open ? 'warn' : 'ok');
  };

  const pv = an?.v; const s = an?.mo.s || 1;
  const preview = useMemo(() => {
    if (!an || !pv) return null; const W = pv.page[0], H = pv.page[1];
    const d = pv.paths.filter(p => p.stroke || !p.fill).map(p => 'M' + p.pts.map(q => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('L') + (p.closed ? 'Z' : '')).join('');
    const pipes = an.lines.pipes.map(lp => 'M' + lp.pts.map(q => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('L')).join('');
    return { W, H, d, pipes };
  }, [an]);

  const body = () => {
    if (err) return <div class="pdfi-msg err"><Icon name="circle-alert" size={16} /><span>{err}</span></div>;
    if (busy || !an) return <div class="pdfi-msg"><span class="spin" />{busy}</div>;
    if (an.scanned) return <div class="pdfi-msg"><Icon name="image-off" size={16} /><span>{t('This page is a scanned picture, not drawn lines. Scanned PDFs cannot be imported yet. Ask the supplier for a drawn (vector) PDF, or redraw the circuit.')}</span></div>;
    if (an.electric) return <div class="pdfi-msg"><Icon name="zap" size={16} /><span>{pic ? t('This picture looks like an electric circuit. Import reads hydraulic and pneumatic circuits; electric circuits cannot be imported yet.') : t('This page looks like an electric circuit. PDF import reads hydraulic and pneumatic circuits; electric circuits cannot be imported from PDF yet. Try another page.')}</span></div>;
    if (an.empty) return <div class="pdfi-msg"><Icon name="search-x" size={16} /><span>{pic ? t('No hydraulic or pneumatic symbols were found in this picture. A sharper or larger screenshot of just the circuit works best.') : t('No hydraulic or pneumatic symbols were found on this page. Try another page.')}</span></div>;
    return <div class="pdfi">
      <div class="pdfi-prev">{preview && <svg viewBox={`0 0 ${preview.W} ${preview.H}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={t('Page preview')}>
        <rect width={preview.W} height={preview.H} fill="#fff" />
        <path d={preview.d} fill="none" stroke="#9AA6B4" stroke-width={0.25} />
        <path d={preview.pipes} fill="none" stroke="var(--acc)" stroke-width={0.45} opacity={0.75} />
        {an.mo.unknown.map(u => <rect class="pdfi-box unk" x={u.box[0]} y={u.box[1]} width={u.box[2] - u.box[0]} height={u.box[3] - u.box[1]} />)}
        {an.lines.open.map(q => <circle cx={q[0]} cy={q[1]} r={1.6 * s} fill="none" stroke="#D04A02" stroke-width={0.4} />)}
        {an.mo.found.map((f, i) => { const c = ch[i]; const b = f.box; const cls = c?.skip ? 'skip' : f.check && c?.pick === -1 && !c?.ref ? 'chk' : 'ok';
          return <rect class={'pdfi-box ' + cls + (sel === i ? ' sel' : '')} x={b[0]} y={b[1]} width={b[2] - b[0]} height={b[3] - b[1]} onClick={() => setSel(i)}><title>{nameOf(c?.ref || chosen(f, c)!.t.ref)}</title></rect>; })}
      </svg>}</div>
      <div class="pdfi-side">
        <div class="pdfi-sum">{an.mo.found.length} {t('parts')} · {an.lines.pipes.length} {t('lines')}{nCheck ? <> · <b class="warn">{nCheck} {t('to check')}</b></> : ''}{an.lines.open.length ? <> · {an.lines.open.length} {t('open line ends')}</> : ''}</div>
        <label class="chk"><input type="checkbox" checked={onlyCheck} onChange={(e: any) => setOnlyCheck(e.target.checked)} /> {t('Show only parts to check')}</label>
        <div class="pdfi-list" role="list">{shown.map(({ f, i }) => { const c = ch[i]; const L = an.labels.get(i);
          const val = c?.skip ? 'skip' : c?.ref ? 'other' : String(c?.pick ?? -1);
          return <div role="listitem" class={'pdfi-row' + (sel === i ? ' sel' : '') + (f.check ? ' chk' : '') + (c?.skip ? ' skip' : '')} onClick={() => setSel(i)}>
            <span class="tag">{L?.tag || '—'}</span>
            <select class="in" aria-label={t('Part')} value={val} onChange={(e: any) => { const v = e.target.value; if (v === 'skip') setChoice(i, { pick: -1, skip: true }); else if (v === 'other') { setOther(i); setQ(''); } else setChoice(i, { pick: +v }); }}>
              <option value="-1">{f.t.name} ({pct(f.F)})</option>
              {f.alts.map((a, ai) => <option value={String(ai)}>{a.t.name} ({pct(a.F)})</option>)}
              {c?.ref && <option value="other">{nameOf(c.ref)}</option>}
              <option value="other">{t('Another part…')}</option>
              <option value="skip">{t('Skip (do not place)')}</option>
            </select>
            {f.check && !c?.ref && !c?.skip && c?.pick === -1 ? <span class="badge warn" title={t('Low confidence — please check')}>?</span> : <span />}
            {L?.desc.length ? <small class="desc" title={L.desc.join(' ')}>{L.desc.join(' ')}</small> : null}
            {other === i && <div class="pdfi-other" onClick={(e: any) => e.stopPropagation()}>
              <input class="in" autofocus placeholder={t('Search parts…')} value={q} onInput={(e: any) => setQ(e.target.value)} aria-label={t('Search parts')} />
              <div class="pdfi-olist">{fluid.filter(x => !q || (x.name + ' ' + x.ref).toLowerCase().includes(q.toLowerCase())).slice(0, 40).map(x =>
                <button class="btn" onClick={() => { setChoice(i, { pick: -1, ref: x.ref }); setOther(-1); }}>{x.name}</button>)}</div>
              <button class="btn" onClick={() => setOther(-1)}>{t('Cancel')}</button></div>}
          </div>; })}</div>
        {an.mo.unknown.length > 0 && <p class="muted">{an.mo.unknown.length} {t('shapes were not recognised (dashed orange in the preview). They are not placed; draw them by hand after import.')}</p>}
      </div></div>;
  };

  return <Modal title={(pic ? t('Import circuit from picture') : t('Import circuit PDF')) + ' — ' + file.name} icon={pic ? 'file-image' : 'file-input'} wide="xl" onClose={close}
    footer={<>
      {pages > 1 && <label class="pdfi-pg">{t('Page')} <select class="in" value={page} onChange={(e: any) => setPage(+e.target.value)}>{Array.from({ length: pages }, (_, k) => <option value={k + 1}>{k + 1}</option>)}</select> / {pages}</label>}
      <Seg value={kind} options={[['auto', t('Auto')], ['hydraulic', t('Hydraulic')], ['pneumatic', t('Pneumatic')]]} onChange={(v: any) => setKind(v)} label={t('Circuit kind')} />
      {!pic && <label class="chk"><input type="checkbox" checked={keep} onChange={(e: any) => setKeep(e.target.checked)} /> {t('Keep other texts')}</label>}
      {pdfNetOf() !== null || !nn ? <label class="chk" title={t('A small neural network trained on drawings scores every possible part and drops shapes that are title blocks, tables, notes, logos or dimensions. Turn it off to see every match, for example when a part of a clean drawing is missing or read as a look-alike.')}><input type="checkbox" checked={nn} onChange={(e: any) => setNn(e.target.checked)} /> {t('Neural part filter')}</label> : null}
      <div class="grow" />
      <button class="btn" onClick={close}>{t('Cancel')}</button>
      <button class="primary" disabled={!an || !!busy || an.scanned || an.empty || an.electric} onClick={place}>{t('Place on new sheet')}</button></>}>
    <p class="muted">{pic ? t('The picture was turned into lines and matched to HYDRA parts. A picture has no readable text, so tags and values are not taken over. Check every row, pick another part or skip any wrong one, then place. The picture stays on this PC.') : t('Symbols and lines are matched to HYDRA parts. Check the rows marked ?, pick another part or skip any wrong one, then place. The PDF stays on this PC.')}</p>
    {body()}
  </Modal>;
}
