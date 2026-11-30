import { InputError } from "../domain/brand.ts";

export const TIMEFRAMES = ["1d", "1w", "1m"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export const METRIC_IDS = ["followers", "following", "notes", "replies", "engagement", "zaps"] as const;
export type MetricId = (typeof METRIC_IDS)[number];

export const METRIC_LABELS: Record<MetricId, string> = {
  followers: "Followers",
  following: "Following",
  notes: "Notes",
  replies: "Replies",
  engagement: "Engagement",
  zaps: "Zaps",
};

export type Candle = {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly startAt: number;
  readonly endAt: number;
};

export type MetricDelta = {
  readonly absolute: number;
  readonly percent: number | null;
};

export type MetricSeries = {
  readonly id: MetricId;
  readonly label: string;
  readonly unit: "count";
  readonly candles: readonly Candle[];
  readonly delta: MetricDelta;
};

export type WindowSpec = {
  readonly startAt: number;
  readonly endAt: number;
  readonly bucketSeconds: number;
  readonly buckets: number;
};

export type SnapshotSample = {
  readonly value: number;
  readonly capturedAt: number;
};

export type Increment = {
  readonly at: number;
  readonly increment: number;
};

const DAY = 86_400;

export function isTimeframe(value: string): value is Timeframe {
  return (TIMEFRAMES as readonly string[]).includes(value);
}

export function isMetricId(value: string): value is MetricId {
  return (METRIC_IDS as readonly string[]).includes(value);
}

export function parseTimeframe(value: string): Timeframe {
  if (isTimeframe(value)) return value;
  throw new InputError("timeframe", "Use 1d, 1w, or 1m.");
}

export function windowOf(timeframe: Timeframe, now: number): WindowSpec {
  const bucketSeconds = timeframe === "1d" ? 3_600 : DAY;
  const buckets = timeframe === "1d" ? 24 : timeframe === "1w" ? 7 : 30;
  const endAt = Math.floor(now / bucketSeconds) * bucketSeconds + bucketSeconds;
  return { startAt: endAt - buckets * bucketSeconds, endAt, bucketSeconds, buckets };
}

export function deltaOf(candles: readonly Candle[]): MetricDelta {
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last) return { absolute: 0, percent: null };
  const absolute = last.close - first.open;
  if (first.open === 0) return { absolute, percent: absolute === 0 ? 0 : null };
  return { absolute, percent: (absolute / first.open) * 100 };
}

export function metricSeries(id: MetricId, candles: readonly Candle[]): MetricSeries {
  return { id, label: METRIC_LABELS[id], unit: "count", candles, delta: deltaOf(candles) };
}

export function candlesFromSnapshots(snapshots: readonly SnapshotSample[], window: WindowSpec): Candle[] {
  const ordered = [...snapshots]
    .filter((sample) => Number.isFinite(sample.value) && Number.isFinite(sample.capturedAt))
    .sort((left, right) => left.capturedAt - right.capturedAt || left.value - right.value);
  let prior: number | null = null;
  let index = 0;
  while (index < ordered.length) {
    const sample = ordered[index];
    if (!sample || sample.capturedAt >= window.startAt) break;
    prior = sample.value;
    index += 1;
  }
  const candles: Candle[] = [];
  for (let step = 0; step < window.buckets; step += 1) {
    const startAt = window.startAt + step * window.bucketSeconds;
    const endAt = startAt + window.bucketSeconds;
    const values: number[] = [];
    while (index < ordered.length) {
      const sample = ordered[index];
      if (!sample || sample.capturedAt >= endAt) break;
      if (sample.capturedAt >= startAt) values.push(sample.value);
      index += 1;
    }
    if (prior === null && values.length === 0) continue;
    const first = values[0];
    const open = prior ?? first ?? 0;
    let high = open;
    let low = open;
    let close = open;
    for (const value of values) {
      if (value > high) high = value;
      if (value < low) low = value;
      close = value;
    }
    candles.push({ open, high, low, close, startAt, endAt });
    prior = close;
  }
  return candles;
}

export function candlesFromIncrements(points: readonly Increment[], window: WindowSpec): Candle[] {
  const ordered = [...points]
    .filter((point) => Number.isFinite(point.at) && Number.isFinite(point.increment) && point.increment !== 0)
    .sort((left, right) => left.at - right.at);
  let running = 0;
  let index = 0;
  while (index < ordered.length) {
    const point = ordered[index];
    if (!point || point.at >= window.startAt) break;
    running += point.increment;
    index += 1;
  }
  const candles: Candle[] = [];
  for (let step = 0; step < window.buckets; step += 1) {
    const startAt = window.startAt + step * window.bucketSeconds;
    const endAt = startAt + window.bucketSeconds;
    const open = running;
    let high = running;
    let low = running;
    while (index < ordered.length) {
      const point = ordered[index];
      if (!point || point.at >= endAt) break;
      running += point.increment;
      if (running > high) high = running;
      if (running < low) low = running;
      index += 1;
    }
    candles.push({ open, high, low, close: running, startAt, endAt });
  }
  return candles;
}
