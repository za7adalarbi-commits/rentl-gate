import { resolveApiUrl, sanitizePublicApiUrl } from './apiUrl';

declare const __TOP_GUN_API_URL__: string | undefined;

const RUNTIME_API_BASE = sanitizePublicApiUrl(
  typeof __TOP_GUN_API_URL__ === 'string' && __TOP_GUN_API_URL__
    ? __TOP_GUN_API_URL__
    : (import.meta.env?.VITE_API_URL as string | undefined) || '',
);

export function getConfiguredApiBaseUrl(): string {
  return RUNTIME_API_BASE;
}

// In-memory session bearer token (never stored in localStorage/sessionStorage for security)
let memorySessionToken: string | null = null;

export function setSessionToken(token: string | null): void {
  memorySessionToken = token;
}

export function getSessionToken(): string | null {
  return memorySessionToken;
}

export class ApiError extends Error {
  status: number;
  data?: unknown;
  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };

  if (memorySessionToken) {
    headers.Authorization = `Bearer ${memorySessionToken}`;
  }

  const targetUrl = resolveApiUrl(path, RUNTIME_API_BASE);

  const response = await fetch(targetUrl, {
    ...options,
    headers,
  });

  const isJson = response.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await response.json() : null;

  if (!response.ok) {
    const msg =
      (payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
        ? payload.error
        : null) || `فشل الطلب (${response.status})`;
    throw new ApiError(msg, response.status, payload);
  }

  return payload as T;
}
