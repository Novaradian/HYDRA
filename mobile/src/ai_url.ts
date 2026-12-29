// Address of an OpenAI-compatible AI server: the same rules as HYDRA.exe (desktop/src-tauri/src/ai_url.rs).
// Plain http:// only for this device or the user's own network, so a key never crosses the internet unencrypted.

/** full address for `path` ("chat/completions" or "models") under the user's base address; throws a plain message */
export function compatEndpoint(base: string, path: string): string {
  const b = String(base ?? '').trim();
  if (!b) throw 'Enter the server address, e.g. http://192.168.1.20:11434/v1';
  if (b.length > 300 || /[\s\u0000-\u001f\u007f]/.test(b)) throw 'That does not look like a server address';
  const lower = b.toLowerCase();
  let secure: boolean, rest: string;
  if (lower.startsWith('https://')) { secure = true; rest = b.slice(8); } else if (lower.startsWith('http://')) { secure = false; rest = b.slice(7); }
  else throw 'The address must start with http:// or https://';
  if (rest.includes('?') || rest.includes('#')) throw 'Leave out anything after ? or # in the address';
  const hostPort = rest.split('/')[0] || '';
  if (!hostPort) throw 'The address has no server name';
  if (hostPort.includes('@')) throw 'Put the key in the key field, not in the address';
  const host = hostOf(hostPort);
  if (!host) throw 'The address has no server name';
  if (!secure && !isLocal(host)) throw 'Use https:// for a server on the internet. http:// is only for this device or your own network.';
  let root = b.replace(/\/+$/, '');
  for (const tail of ['/chat/completions', '/models']) if (root.toLowerCase().endsWith(tail)) root = root.slice(0, root.length - tail.length);
  root = root.replace(/\/+$/, '');
  return `${root}/${path.replace(/^\/+/, '')}`;
}

function hostOf(hostPort: string): string {
  const h = hostPort.toLowerCase();
  if (h.startsWith('[')) return h.slice(1).split(']')[0] || ''; // [::1]:8080
  const i = h.lastIndexOf(':');
  if (i < 0) return h;
  const port = h.slice(i + 1);
  return /^\d*$/.test(port) ? h.slice(0, i) : h;
}

/** this device or a private network address (RFC 1918, loopback, link-local, .local / .lan names) */
export function isLocal(host: string): boolean {
  const h = host.replace(/\.+$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const o = v4.slice(1).map(Number); if (o.some(x => x > 255)) return false;
    return o[0] === 127 || o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168) || (o[0] === 169 && o[1] === 254);
  }
  if (h.includes(':') && /^[0-9a-f:.]+$/.test(h)) {
    const seg = v6Segments(h); if (!seg) return false;
    const loop = seg.slice(0, 7).every(x => x === 0) && seg[7] === 1;
    return loop || (seg[0] & 0xfe00) === 0xfc00 || (seg[0] & 0xffc0) === 0xfe80;
  }
  return false;
}
function v6Segments(h: string): number[] | null {
  if (h.includes('.')) return null; // embedded IPv4 forms: not treated as local (same as refusing an unknown host)
  const parts = h.split('::'); if (parts.length > 2) return null;
  const a = parts[0] ? parts[0].split(':') : [], b = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  if (parts.length === 1 && a.length !== 8) return null;
  const fill = 8 - a.length - b.length; if (fill < 0 || (parts.length === 2 && fill < 1)) return null;
  const all = [...a, ...Array(parts.length === 2 ? fill : 0).fill('0'), ...b];
  if (all.some(x => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return all.map(x => parseInt(x, 16));
}
