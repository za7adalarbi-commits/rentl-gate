const SENSITIVE_KEY_PATTERN =
  /password|passcode|token|secret|authorization|cookie|database_url|connection|ciphertext|authtag|private_key|api_key/i;

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Redact postgres connection strings or bearer tokens if embedded in strings
    if (/postgres(?:ql)?:\/\/[^\s]+/i.test(value)) {
      return value.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[REDACTED_DB_URL]');
    }
    if (/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(value)) {
      return value.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]');
    }
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactValue(value.message, depth + 1),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export type LogLevel = 'info' | 'warn' | 'error';

function emit(level: LogLevel, event: string, meta?: Record<string, unknown>): void {
  const entry = {
    level,
    event,
    ts: new Date().toISOString(),
    env: process.env.VERCEL_ENV || process.env.NODE_ENV || 'development',
    ...(meta ? (redactValue(meta) as Record<string, unknown>) : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (event: string, meta?: Record<string, unknown>) => emit('info', event, meta),
  warn: (event: string, meta?: Record<string, unknown>) => emit('warn', event, meta),
  error: (event: string, meta?: Record<string, unknown>) => emit('error', event, meta),
};
