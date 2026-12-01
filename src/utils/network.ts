export function resolveBackendOrigin(rawEnv?: string): string {
  const val = String(rawEnv ?? (typeof import.meta !== 'undefined' ? (import.meta as any).env?.VITE_BACKEND_URL : '') ?? '').trim();
  if (!val) return '';
  if (!/^https?:\/\//i.test(val)) return '';
  try {
    const parsed = new URL(val);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    const validHost = host === 'localhost' || host.includes('.') || /^\[.*\]$/.test(host);
    if (!validHost) return '';
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function buildApiUrl(path: string, backendOrigin?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const origin = resolveBackendOrigin(backendOrigin);
  return origin ? `${origin}${normalizedPath}` : normalizedPath;
}

export function buildWsUrl(
  loc: { protocol: string; host: string },
  backendOrigin?: string,
): string {
  const origin = resolveBackendOrigin(backendOrigin);
  if (origin) {
    const wsOrigin = origin.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return `${wsOrigin}/ws`;
  }
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${loc.host}/ws`;
}

export function apiUrl(path: string): string {
  return buildApiUrl(path);
}

export function wsUrl(): string {
  return buildWsUrl(window.location);
}
