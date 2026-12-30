import 'dotenv/config';

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
}

export function isServerless(): boolean {
  return Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

export function getDatabaseUrl(): string | null {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) return null;
  if (!/^postgres(?:ql)?:\/\//i.test(raw)) {
    return null;
  }
  return raw;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(getDatabaseUrl());
}

export function getPublicApiUrl(): string {
  const raw = process.env.API_URL?.trim() || '';
  if (!raw) return '';
  if (/^postgres(?:ql)?:\/\//i.test(raw)) return '';
  if (raw.startsWith('/')) return raw.replace(/\/+$/, '');
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getAdminPasscode(): string | null {
  const raw = process.env.ADMIN_PASSCODE?.trim();
  return raw ? raw : null;
}

export function getCronSecret(): string | null {
  const raw = process.env.CRON_SECRET?.trim();
  return raw ? raw : null;
}

export function getRentalGateBaseUrlFromEnv(): string {
  return process.env.RENTAL_GATE_API_BASE_URL?.trim() || 'https://api.rentalgate.net/api';
}

function extractOrigin(urlStr: string | undefined): string | null {
  if (!urlStr) return null;
  const trimmed = urlStr.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Computes explicit CORS origin allowlist. Never returns wildcard '*' for authenticated routes.
 */
export function getAllowedCorsOrigins(): Set<string> {
  const origins = new Set<string>();

  const envList = process.env.CORS_ALLOWED_ORIGINS?.split(',') ?? [];
  for (const entry of envList) {
    const origin = extractOrigin(entry);
    if (origin) origins.add(origin);
  }

  const appOrigin = extractOrigin(process.env.APP_URL);
  if (appOrigin) origins.add(appOrigin);

  const apiOrigin = extractOrigin(getPublicApiUrl());
  if (apiOrigin) origins.add(apiOrigin);

  const vercelOrigin = extractOrigin(process.env.VERCEL_URL);
  if (vercelOrigin) origins.add(vercelOrigin);

  const vercelProdOrigin = extractOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (vercelProdOrigin) origins.add(vercelProdOrigin);

  if (!isProduction()) {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
    origins.add('http://localhost:5173');
  }

  return origins;
}
