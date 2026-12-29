// HYDRA phone bridge (Android / iOS). Loaded before the app as lib/hydra-native.js. It gives the web app the same
// command API that HYDRA.exe answers from Rust (window.__TAURI__.core.invoke), as window.HYDRA_NATIVE.invoke:
// · hydra_* — the project folder: projects, autosave, backups (newest 10 per project), samples, kept in app storage
//   (iOS: visible in the Files app under On My iPhone › HYDRA; Android: inside the app, copy out with Share)
// · ai_* — the own API key: the key lives in the phone's secure storage (Android Keystore / iOS Keychain) and is added
//   to the request here; requests go through the native HTTP stack, so the AI servers' browser (CORS) rules don't apply.
// Only plain file names inside those folders are accepted, like on the desktop.
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { StatusBar, Style } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { App } from '@capacitor/app';
import { compatEndpoint } from './ai_url';

const platform = Capacitor.getPlatform(); // 'android' | 'ios' | 'web'
const IOS = platform === 'ios';
const DIR = IOS ? Directory.Documents : Directory.Data;
const ROOT = IOS ? '' : 'HYDRA'; // iOS: Documents is the app's own folder in Files (On My iPhone › HYDRA)
const AREAS = ['projects', 'autosave', 'backups', 'samples'];
const KEEP_BACKUPS = 10;
const label = IOS ? 'On My iPhone › HYDRA' : 'HYDRA (app storage)';

export function safeName(n: string): boolean {
  const lower = String(n || '').toLowerCase();
  return !!n && n.length <= 140 && !n.includes('..') && (lower.endsWith('.hydra') || lower.endsWith('.json'))
    && /^[\p{L}\p{N}_]/u.test(n) && /^[\p{L}\p{N} _\-.()+]+$/u.test(n);
}
const areaPath = (area: string) => { if (!AREAS.includes(area)) throw 'area'; return (ROOT ? ROOT + '/' : '') + area; };
const filePath = (area: string, name: string) => { if (!safeName(name)) throw 'name'; return areaPath(area) + '/' + name; };
async function ensure(area: string) { try { await Filesystem.mkdir({ path: areaPath(area), directory: DIR, recursive: true }); } catch { /* exists */ } }
async function exists(path: string) { try { await Filesystem.stat({ path, directory: DIR }); return true; } catch { return false; } }

// base64 <-> bytes (the Filesystem plugin moves binary data as base64)
export function toB64(u8: Uint8Array): string { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + 0x8000))); return btoa(s); }
export function fromB64(b64: string): Uint8Array { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
const stamp = (d = new Date()) => { const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
const errText = (e: any) => typeof e === 'string' ? e : String(e?.message || e);

// ---------- project folder ----------
async function hydraInfo() {
  for (const a of ['projects', 'autosave', 'backups']) await ensure(a);
  const s = (a: string) => `${label} › ${a}`;
  return { ok: true, launcher: 3, phone: platform, port: 0, root: '', home: label, projects: s('projects'), autosave: s('autosave'), backups: s('backups'), samples: s('samples'), keep: KEEP_BACKUPS };
}
async function hydraList({ area }: any) {
  await ensure(area);
  const r = await Filesystem.readdir({ path: areaPath(area), directory: DIR });
  return r.files.filter(f => f.type === 'file' && safeName(f.name) && f.name !== 'index.json')
    .sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
    .map(f => ({ name: f.name, size: f.size || 0, mtime: new Date(f.mtime || 0).toISOString() }));
}
async function readBytes(path: string): Promise<Uint8Array> { const r = await Filesystem.readFile({ path, directory: DIR }); const d: any = r.data; return typeof d === 'string' ? fromB64(d) : new Uint8Array(await (d as Blob).arrayBuffer()); }
async function hydraRead({ area, name }: any) { const u = await readBytes(filePath(area, name)); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); }
async function hydraWrite(bytes: any, opts: any) {
  const area = opts?.headers?.area, name = opts?.headers?.name;
  if (area !== 'projects' && area !== 'autosave') throw 'read-only area';
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const file = filePath(area, name); await ensure(area);
  let backup: string | null = null;
  if (area === 'projects' && await exists(file)) {
    const dot = name.lastIndexOf('.'); const base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    backup = `${base}_${stamp()}${ext}`; await ensure('backups');
    await Filesystem.copy({ from: file, to: areaPath('backups') + '/' + backup, directory: DIR, toDirectory: DIR });
    const old = (await Filesystem.readdir({ path: areaPath('backups'), directory: DIR })).files.map(f => f.name)
      .filter(n => n.startsWith(base + '_') && n.endsWith(ext) && n.length === base.length + 16 + ext.length).sort().reverse();
    for (const n of old.slice(KEEP_BACKUPS)) await Filesystem.deleteFile({ path: areaPath('backups') + '/' + n, directory: DIR }).catch(() => { });
  }
  const tmp = file.replace(/\.[^.]+$/, '') + '.part';
  await Filesystem.writeFile({ path: tmp, directory: DIR, data: toB64(u8) });
  if (await exists(file)) await Filesystem.deleteFile({ path: file, directory: DIR });
  await Filesystem.rename({ from: tmp, to: file, directory: DIR, toDirectory: DIR });
  return { ok: true, path: `${label} › ${area} › ${name}`, size: u8.length, backup };
}
async function hydraDelete({ area, name }: any) { if (area !== 'projects' && area !== 'autosave') throw 'read-only area'; const f = filePath(area, name); if (await exists(f)) await Filesystem.deleteFile({ path: f, directory: DIR }); }

// ---------- AI: own API key ----------
const PROVIDERS = ['anthropic', 'openai', 'compatible'];
const keyName = (p: string) => { if (!PROVIDERS.includes(p)) throw 'Unknown provider'; return 'hydra-ai-key-' + p; };
async function keyGet(p: string): Promise<string | null> { try { const v = await SecureStorage.get(keyName(p)); return typeof v === 'string' && v ? v : null; } catch { return null; } }
async function keySet({ provider, key }: any) { const k = String(key ?? '').trim(); if (!k || k.length > 400 || /\s/.test(k)) throw 'That does not look like an API key'; await SecureStorage.set(keyName(provider), k); }
async function keyHas({ provider }: any) { return !!(await keyGet(provider)); }
async function keyDelete({ provider }: any) { keyName(provider); try { await SecureStorage.remove(keyName(provider)); } catch { /* none saved */ } }
const vendorName = (p: string) => p === 'anthropic' ? 'Anthropic' : p === 'openai' ? 'OpenAI' : 'Your AI server';
function parse(d: any) { if (typeof d !== 'string') return d; try { return JSON.parse(d); } catch { return d; } }
function httpErr(p: string, status: number, data: any): string {
  const v = parse(data); const msg = (v && typeof v === 'object' ? (v.error?.message || (typeof v.error === 'string' ? v.error : '') || JSON.stringify(v)) : String(v ?? '')) as string;
  return `${vendorName(p)} answered with error ${status}: ${msg.slice(0, 400)}`;
}
async function post(url: string, headers: Record<string, string>, body: any, provider: string) {
  let r;
  try { r = await CapacitorHttp.request({ url, method: 'POST', headers: { 'content-type': 'application/json', ...headers }, data: body, connectTimeout: 30000, readTimeout: 600000, responseType: 'json' }); }
  catch (e) { throw 'Network error: ' + errText(e); }
  if (r.status >= 400 || r.status === 0) throw httpErr(provider, r.status, r.data);
  const v = parse(r.data); if (!v || typeof v !== 'object') throw `${vendorName(provider)} sent an answer HYDRA could not read`;
  return v;
}
async function aiChat({ provider, body, baseUrl }: any) {
  const compat = provider === 'compatible'; keyName(provider);
  const key = await keyGet(provider);
  if (!key && !compat) throw 'No API key saved for this provider — add it in Connect an AI';
  if (provider === 'anthropic') return post('https://api.anthropic.com/v1/messages', { 'x-api-key': key!, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' }, body, provider);
  if (compat) return post(compatEndpoint(baseUrl || '', 'chat/completions'), key ? { Authorization: 'Bearer ' + key } : {}, body, provider);
  return post('https://api.openai.com/v1/chat/completions', { Authorization: 'Bearer ' + key }, body, provider);
}
async function aiModels({ baseUrl }: any) {
  const url = compatEndpoint(baseUrl, 'models'); const key = await keyGet('compatible');
  let r; try { r = await CapacitorHttp.request({ url, method: 'GET', headers: key ? { Authorization: 'Bearer ' + key } : {}, connectTimeout: 20000, readTimeout: 20000, responseType: 'json' }); }
  catch (e) { throw 'Network error: ' + errText(e); }
  if (r.status >= 400 || r.status === 0) throw httpErr('compatible', r.status, r.data);
  const v = parse(r.data); const list: any[] = Array.isArray(v?.data) ? v.data : Array.isArray(v?.models) ? v.models : [];
  return list.map(m => m?.id ?? m?.name).filter((x: any) => typeof x === 'string').slice(0, 300);
}

// ---------- .hydra files opened from other apps (WhatsApp, Gmail, Drive, Files) ----------
// 0.8.2: the Android VIEW intent (AndroidManifest.xml) hands a content:// address. App closed: App.getLaunchUrl() gives it
// at startup and the app asks for it through hydra_startup_name / hydra_startup_read (like HYDRA.exe opened with a file).
// App already open: the 'appUrlOpen' event; the file is read here and passed on as a 'hydra:open-file' event.
const isFileUrl = (u: any) => typeof u === 'string' && /^(content|file):\/\//i.test(u);
export function nameFromUrl(u: string): string {
  let last = ''; try { last = decodeURIComponent(String(u).split(/[?#]/)[0].split('/').pop() || ''); } catch { last = ''; }
  last = last.split(/[\\/:]/).pop() || ''; // some providers put a whole path in the last part
  const clean = last.replace(/[^\p{L}\p{N} _\-.()+]+/gu, '_').slice(0, 120);
  return /\.(hydra|json)$/i.test(clean) ? clean : 'Shared project.hydra'; // content:// addresses rarely carry a name
}
async function readUrl(url: string): Promise<ArrayBuffer> {
  const r = await Filesystem.readFile({ path: url }); const d: any = r.data;
  const u = typeof d === 'string' ? fromB64(d) : new Uint8Array(await (d as Blob).arrayBuffer());
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}
const launchUrl: Promise<string | null> = Capacitor.isNativePlatform()
  ? App.getLaunchUrl().then(r => isFileUrl(r?.url) ? r!.url : null).catch(() => null) : Promise.resolve(null);
let launchTaken = false; // the launch file opens once, not again on every hydra_startup_name
async function startupName() { const u = await launchUrl; return u && !launchTaken ? nameFromUrl(u) : null; }
async function startupRead() { const u = await launchUrl; if (!u || launchTaken) throw 'no file'; launchTaken = true; return readUrl(u); }
async function openUrlInApp(url: string) {
  if (url === (await launchUrl) && !launchTaken) return; // the app is still starting and will open the launch file itself
  const name = nameFromUrl(url);
  try { const bytes = await readUrl(url); window.dispatchEvent(new CustomEvent('hydra:open-file', { detail: { name, bytes } })); }
  catch (e) { window.dispatchEvent(new CustomEvent('hydra:open-file', { detail: { name, error: errText(e) } })); }
}

// ---------- command table ----------
const COMMANDS: Record<string, (a: any, o?: any) => Promise<any>> = {
  hydra_info: hydraInfo, hydra_list: hydraList, hydra_read: hydraRead, hydra_write: hydraWrite, hydra_delete: hydraDelete,
  hydra_reveal: async () => { /* no file manager to open on a phone: the folder dialog offers Share instead */ },
  hydra_startup_name: startupName, hydra_startup_read: startupRead,
  ai_key_set: keySet, ai_key_has: keyHas, ai_key_delete: keyDelete, ai_api_chat: aiChat, ai_api_models: aiModels,
  ai_mcp_listen: async () => ({ listening: false }),
};
async function invoke(cmd: string, args?: any, opts?: any) {
  const f = COMMANDS[cmd]; if (!f) throw `${cmd} is not available in the phone app`;
  try { return await f(args ?? {}, opts); } catch (e) { throw errText(e); }
}
/** a file to the system share sheet: Save to Files / Drive, mail, chat … */
async function share(name: string, blob: Blob, title?: string) {
  const clean = String(name || 'file').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'file';
  const u8 = new Uint8Array(await blob.arrayBuffer());
  const w = await Filesystem.writeFile({ path: 'share/' + clean, directory: Directory.Cache, data: toB64(u8), recursive: true });
  await Share.share({ title: title || clean, files: [w.uri], dialogTitle: title || clean });
}
async function haptic(kind: 'light' | 'medium' | 'heavy' = 'light') { try { await Haptics.impact({ style: kind === 'heavy' ? ImpactStyle.Heavy : kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light }); } catch { } }

/** full screen: hide or show the system status bar (the app hides its own bars) */
async function fullscreen(on: boolean) { try { if (on) await StatusBar.hide(); else await StatusBar.show(); } catch { } }

const bridge = { platform, invoke, share, haptic, fullscreen, version: '0.8.2' };
(window as any).HYDRA_NATIVE = bridge;

// system integration: status bar, splash, Android back button
if (Capacitor.isNativePlatform()) {
  StatusBar.setStyle({ style: Style.Dark }).catch(() => { });
  if (platform === 'android') StatusBar.setBackgroundColor({ color: '#0E1A2B' }).catch(() => { });
  const hide = () => SplashScreen.hide().catch(() => { });
  window.addEventListener('load', () => setTimeout(hide, 400)); setTimeout(hide, 6000);
  App.addListener('backButton', () => {
    const ev = new CustomEvent('hydra:back', { cancelable: true }); window.dispatchEvent(ev);
    if (!ev.defaultPrevented) App.minimizeApp().catch(() => { });
  });
  // 0.8.2: Android may close an app in the background; the app writes its recovery copy at once (see also visibilitychange)
  App.addListener('pause', () => window.dispatchEvent(new Event('hydra:pause')));
  App.addListener('appUrlOpen', (e: any) => { if (isFileUrl(e?.url)) openUrlInApp(e.url); });
}
