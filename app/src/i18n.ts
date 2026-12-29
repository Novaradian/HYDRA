// All UI text goes through t(). Keys are the English strings; a language file (lang/<code>.js) supplies translations
// as window.HYDRA_LANGS['gu'] = { "New Project…": "…" } without code changes.
import i18next from 'i18next';
const langs: Record<string, any> = (window as any).HYDRA_LANGS || {};
const resources: any = { en: { translation: {} } };
Object.keys(langs).forEach(k => { resources[k] = { translation: langs[k] }; });
i18next.init({ lng: 'en', fallbackLng: 'en', resources, keySeparator: false, nsSeparator: false, interpolation: { escapeValue: false }, returnNull: false, initImmediate: false } as any);
// 0.8.2: on the phone layout the English UI says tap / double-tap / long-press where the desktop says click / double-click /
// right-click (main.tsx turns this on before the first render, with the same test as the phone layout: wantPhone()).
let touchWords = false;
export const setTouchWords = (on: boolean) => { touchWords = on; };
const sfx = (s: string | undefined, ing: string, ed: string, es: string) => s === 'ing' ? ing : s === 'ed' ? ed : s === 's' ? es : '';
export function touchText(s: string): string {
  if (!s || !/click/i.test(s)) return s;
  return s
    .replace(/\b([Rr])ight-click(ing|ed|s)?\b/g, (_m, r, x) => (r === 'R' ? 'L' : 'l') + 'ong-press' + sfx(x, 'ing', 'ed', 'es'))
    .replace(/\b([Dd])ouble-click(ing|ed|s)?\b/g, (_m, d, x) => d + 'ouble-tap' + sfx(x, 'ping', 'ped', 's'))
    .replace(/(?<![Ss]hift-)\b([Cc])lick(ing|ed|s)?\b/g, (_m, c, x) => (c === 'C' ? 'T' : 't') + 'ap' + sfx(x, 'ping', 'ped', 's'));
}
/** text that does not go through t() (toasts made from plain strings): tap wording on the phone, unchanged on the desktop */
export const phoneWords = (s: string) => touchWords ? touchText(s) : s;
export const t = (k: string, o?: any) => { const r = i18next.t(k, o) as string; return touchWords ? touchText(r) : r; };
export const languages = () => ['en', ...Object.keys(langs).filter(k => k !== 'en')];
export const setLanguage = (l: string) => i18next.changeLanguage(l);
