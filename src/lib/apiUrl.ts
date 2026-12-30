/**
 * Pure URL helper for connecting all frontend API calls to the configured API_URL.
 * Rejects database URLs or non-HTTP(S) schemes so backend secrets can never leak into API calls.
 */
export function sanitizePublicApiUrl(rawValue: string | undefined | null): string {
  const raw = (rawValue ?? '').trim();
  if (!raw) return '';
  if (/^postgres(?:ql)?:\/\//i.test(raw)) return '';
  if (raw.startsWith('/')) {
    return raw.replace(/\/+$/, '');
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    // Strip any accidental embedded credentials
    parsed.username = '';
    parsed.password = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function resolveApiUrl(path: string, configuredBaseUrl: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const base = sanitizePublicApiUrl(configuredBaseUrl);
  if (!base) return cleanPath;

  // Prevent accidental double /api/api prefix when API_URL already ends with /api
  if (base.endsWith('/api') && cleanPath.startsWith('/api/')) {
    return `${base}${cleanPath.slice(4)}`;
  }
  if (base.endsWith('/api') && cleanPath === '/api') {
    return base;
  }
  return `${base}${cleanPath}`;
}
