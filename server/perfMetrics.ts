export interface TimedMetricSummary {
  count: number;
  errorCount: number;
  timeoutCount: number;
  slowCount: number;
  avgMs: number;
  maxMs: number;
  p95Ms: number;
}

export interface ServerPerfSnapshot {
  uptimeSec: number;
  memoryMb: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
  };
  api: TimedMetricSummary;
  database: TimedMetricSummary;
  rentalGate: TimedMetricSummary;
  lastRecordedAt: string | null;
}

const MAX_SAMPLES = 250;

class RollingMetricBucket {
  private samples: number[] = [];
  private count = 0;
  private errorCount = 0;
  private timeoutCount = 0;
  private slowCount = 0;
  private maxMs = 0;
  private readonly slowThresholdMs: number;

  constructor(slowThresholdMs: number) {
    this.slowThresholdMs = slowThresholdMs;
  }

  record(durationMs: number, opts?: { error?: boolean; timeout?: boolean }): void {
    const safeMs = Number.isFinite(durationMs) && durationMs >= 0 ? Math.round(durationMs) : 0;
    this.count++;
    if (opts?.error) this.errorCount++;
    if (opts?.timeout) this.timeoutCount++;
    if (safeMs >= this.slowThresholdMs) this.slowCount++;
    if (safeMs > this.maxMs) this.maxMs = safeMs;

    this.samples.push(safeMs);
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.shift();
    }
  }

  snapshot(): TimedMetricSummary {
    const len = this.samples.length;
    if (len === 0) {
      return {
        count: this.count,
        errorCount: this.errorCount,
        timeoutCount: this.timeoutCount,
        slowCount: this.slowCount,
        avgMs: 0,
        maxMs: this.maxMs,
        p95Ms: 0,
      };
    }
    const sorted = [...this.samples].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    return {
      count: this.count,
      errorCount: this.errorCount,
      timeoutCount: this.timeoutCount,
      slowCount: this.slowCount,
      avgMs: Math.round(sum / len),
      maxMs: this.maxMs,
      p95Ms: sorted[p95Idx],
    };
  }

  reset(): void {
    this.samples = [];
    this.count = 0;
    this.errorCount = 0;
    this.timeoutCount = 0;
    this.slowCount = 0;
    this.maxMs = 0;
  }
}

const apiBucket = new RollingMetricBucket(400);
const dbBucket = new RollingMetricBucket(200);
const rentalGateBucket = new RollingMetricBucket(1500);
let lastRecordedAt: string | null = null;
const bootTimeMs = Date.now();

export function recordApiMetric(
  durationMs: number,
  opts?: { error?: boolean; timeout?: boolean },
): void {
  apiBucket.record(durationMs, opts);
  lastRecordedAt = new Date().toISOString();
}

export function recordDbMetric(
  durationMs: number,
  opts?: { error?: boolean; timeout?: boolean },
): void {
  dbBucket.record(durationMs, opts);
  lastRecordedAt = new Date().toISOString();
}

export function recordRentalGateMetric(
  durationMs: number,
  opts?: { error?: boolean; timeout?: boolean },
): void {
  rentalGateBucket.record(durationMs, opts);
  lastRecordedAt = new Date().toISOString();
}

export function getServerPerfSnapshot(): ServerPerfSnapshot {
  const mem = process.memoryUsage();
  const toMb = (bytes: number) => Math.round((bytes / (1024 * 1024)) * 10) / 10;
  return {
    uptimeSec: Math.round((Date.now() - bootTimeMs) / 1000),
    memoryMb: {
      rss: toMb(mem.rss),
      heapUsed: toMb(mem.heapUsed),
      heapTotal: toMb(mem.heapTotal),
    },
    api: apiBucket.snapshot(),
    database: dbBucket.snapshot(),
    rentalGate: rentalGateBucket.snapshot(),
    lastRecordedAt,
  };
}

export function resetServerPerfMetrics(): void {
  apiBucket.reset();
  dbBucket.reset();
  rentalGateBucket.reset();
  lastRecordedAt = null;
}
