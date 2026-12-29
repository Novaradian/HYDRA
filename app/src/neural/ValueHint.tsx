// HYDRA 0.8 Value check note under a part value (Properties), Dec 28: with two answers that teach the network.
//  "Correct value": the value is right; the note does not come back for it, and the network learns from it.
//  "Was a slip": the value was a mistake (fix it above); the network learns that too.
// Every answer goes through the learning gate (neural/learning.ts): the network changes only if it still catches the
// slips and leaves the right values of its check set alone.
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { specHint, specScore, type SpecField } from './specs';
import { isConfirmed, specFeedback, ensureLearned, learnTick, decided } from './learning';
import { fmtQ } from '../designer/state';

export function ValueHint({ r, v }: { r: SpecField; v: number }) {
  learnTick.value; useEffect(() => { void ensureLearned(); }, []);
  const [done, setDone] = useState<{ v: number; msg: string } | null>(null);
  let hh = ''; try { hh = specHint(r, v); } catch { hh = ''; }
  try { const p = specScore(r, v); if (p != null) decided('specs', `${r.cls || 'part'} · ${r.qty} = ${(() => { try { return fmtQ(r.qty, v); } catch { return String(v); } })()}`, hh && !isConfirmed(r, v) ? 'looks like a slip: note shown' : 'looks right', p); } catch { /* display only */ }
  const msg = done && done.v === v ? done.msg : '';
  if (!hh || isConfirmed(r, v)) return msg ? <small class="muted nnhint-ok" role="status">{t(msg)}</small> : null;
  const answer = (right: boolean) => { try { specFeedback(r, v, right); } catch { /* advice only */ }
    setDone({ v, msg: right ? 'Thanks: this value will not be flagged again, and the value check learns from it.' : 'Noted: the value check learns from this slip. Fix the value above.' }); };
  return <small class="dwarn nnhint" role="note">{t(hh)}
    <span class="nnfb"> <button type="button" class="link" onClick={() => answer(true)} title={t('The value is right: the value check learns from it and does not flag it again')}>{t('Correct value')}</button>
      {' · '}<button type="button" class="link" onClick={() => answer(false)} title={t('It was a mistake: the value check learns from it')}>{t('Was a slip')}</button></span>
    {msg ? <span class="muted"> {t(msg)}</span> : null}</small>;
}
