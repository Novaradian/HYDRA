// Where HYDRA runs. Desktop app (HYDRA.exe, Tauri) exposes window.__TAURI__.core; the phone app (Android / iOS,
// Capacitor, see mobile/) exposes window.HYDRA_NATIVE with the same invoke(cmd, args) commands for the project
// folder and the own-API-key AI. In a browser neither is there and everything works as before.
export const desktopCore = (): any => (window as any).__TAURI__?.core || null;
export const phoneCore = (): any => (window as any).HYDRA_NATIVE || null;
/** the native command bridge of the desktop or the phone app, or null in a browser */
export const nativeCore = (): any => desktopCore() || phoneCore();
export const isDesktopApp = () => !!desktopCore();
export const isPhoneApp = () => !!phoneCore();
/** phone: hand a file to the system share sheet (save to Files / Drive, send by mail …); false when not possible */
export async function phoneShare(name: string, blob: Blob, title?: string): Promise<boolean> {
  const n = phoneCore(); if (!n?.share) return false;
  try { await n.share(name, blob, title); return true; } catch (e: any) { if (/cancel/i.test(String(e?.message || e))) return true; throw e; }
}
