import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

const RELOAD_FLAG_KEY = 'topgun_chunk_reload_once';

function isChunkFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message || '';
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Loading chunk') ||
    msg.includes('error loading dynamically imported module')
  );
}

/**
 * Wraps React.lazy() with automatic transient retry and one-time safe page reload
 * if a stale module hash is encountered after a server restart or deployment.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  retries = 2,
): LazyExoticComponent<T> {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const mod = await importer();
        if (typeof window !== 'undefined') {
          try {
            window.sessionStorage.removeItem(RELOAD_FLAG_KEY);
          } catch {
            // ignore storage errors
          }
        }
        return mod;
      } catch (err) {
        lastError = err;
        if (attempt < retries && isChunkFetchError(err)) {
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
          continue;
        }
        break;
      }
    }

    if (typeof window !== 'undefined' && isChunkFetchError(lastError)) {
      try {
        const alreadyReloaded = window.sessionStorage.getItem(RELOAD_FLAG_KEY) === '1';
        if (!alreadyReloaded) {
          window.sessionStorage.setItem(RELOAD_FLAG_KEY, '1');
          window.location.reload();
          // Return a never-resolving promise so React stays on the Suspense fallback during reload
          return new Promise<{ default: T }>(() => {});
        }
      } catch {
        // fall through and surface the error to ErrorBoundary
      }
    }

    throw lastError;
  });
}
