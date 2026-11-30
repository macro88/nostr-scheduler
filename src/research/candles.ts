import { InputError } from "../domain/brand.ts";

export const TIMEFRAMES = ["1d", "1w", "1m"] as const;

export type Timeframe = (typeof TIMEFRAMES)[number];

export type Candle = {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly startAt: number;
  readonly endAt: number;
};

export type SnapshotPoint = {
  readonly value: number;
  readonly capturedAt: number;
};

const FRAME = {
  "1d": { bucket: 3_600, count: 24 },
  "1w": { bucket: 86_400, count: 7 },
  "1m": { bucket: 86_400, count: 30 },
} as const;

export function parseTimeframe(value: string | undefined): Timeframe {
  if (value === undefined) return "1w";
  if (value === "1d" || value === "1w" || value === "1m") return value;
  throw new InputError("timeframe", "Use 1d, 1w, or 1m.");
}

export function bucketBounds(timeframe: Timeframe, now: number): { startAt: number; endAt: number }[] {
  const { bucket, count } = FRAME[timeframe];
  const currentStart = Math.floor(now / bucket) * bucket;
  const first = currentStart - (count - 1) * bucket;
  return Array.from({ length: count }, (_, index) => {
    const startAt = first + index * bucket;
    return { startAt, endAt: startAt + bucket };
  });
}

export function seriesDelta(candles: readonly Candle[]): { absolute: number; percent: number | null } {
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last) return { absolute: 0, percent: null };
  const absolute = last.close - first.open;
  if (first.open === 0) return { absolute, percent: null };
  return { absolute, percent: (absolute / first.open) * 100 };
}

function finitePoints(points: readonly SnapshotPoint[], now: number): SnapshotPoint[] {
  return points
    .filter((point) => point.capturedAt <= now && Number.isFinite(point.value) && point.value >= 0 && Number.isFinite(point.capturedAt))
    .sort((left, right) => left.capturedAt - right.capturedAt || left.value - right.value);
}

export function candlesFromSnapshots(points: readonly SnapshotPoint[], timeframe: Timeframe, now: number): Candle[] {
  const buckets = bucketBounds(timeframe, now);
  const sorted = finitePoints(points, now);
  const candles: Candle[] = [];
  let index = 0;
  let carry: number | undefined;
  for (const bucket of buckets) {
    while (index < sorted.length) {
      const point = sorted[index];
      if (point === undefined || point.capturedAt >= bucket.startAt) break;
      carry = point.value;
      index += 1;
    }
    const samples: number[] = [];
    while (index < sorted.length) {
      const point = sorted[index];
      if (point === undefined || point.capturedAt >= bucket.endAt) break;
      samples.push(point.value);
      index += 1;
    }
    if (carry === undefined && samples.length === 0) continue;
    const open = carry !== undefined ? carry : samples[0];
    if (open === undefined) continue;
    const path = carry !== undefined ? [carry, ...samples] : samples;
    let high = open;
    let low = open;
    for (const value of path) {
      if (value > high) high = value;
      if (value < low) low = value;
    }
    const close = path[path.length - 1] ?? open;
    if (samples.length > 0) {
      const last = samples[samples.length - 1];
      if (last !== undefined) carry = last;
    }
    candles.push({ open, high, low, close, startAt: bucket.startAt, endAt: bucket.endAt });
  }
  return candles;
}

export function candlesFromIncrements(times: readonly number[], timeframe: Timeframe, now: number): Candle[] {
  const buckets = bucketBounds(timeframe, now);
  const sorted = times.filter((time) => time <= now && Number.isFinite(time)).sort((left, right) => left - right);
  const windowStart = buckets[0]?.startAt ?? now;
  const candles: Candle[] = [];
  let index = 0;
  let running = 0;
  while (index < sorted.length) {
    const time = sorted[index];
    if (time === undefined || time >= windowStart) break;
    index += 1;
  }
  for (const bucket of buckets) {
    const open = running;
    let high = open;
    let low = open;
    while (index < sorted.length) {
      const time = sorted[index];
      if (time === undefined || time >= bucket.endAt) break;
      running += 1;
      if (running > high) high = running;
      if (running < low) low = running;
      index += 1;
    }
    candles.push({ open, high, low, close: running, startAt: bucket.startAt, endAt: bucket.endAt });
  }
  return candles;
}

export function hourInZone(createdAt: number, timeZone: string): number {
  const format = zoneFormat(timeZone);
  const raw = Number(format.formatToParts(new Date(createdAt * 1000)).find((part) => part.type === "hour")?.value);
  if (raw === 24) return 0;
  if (!Number.isInteger(raw) || raw < 0 || raw > 23) return 0;
  return raw;
}

function zoneFormat(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" });
  } catch {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", hourCycle: "h23" });
  }
}

export function hourHeat(
  posts: readonly { createdAt: number; engagement: number }[],
  timeframe: Timeframe,
  now: number,
  timeZone: string,
): { hour: number; posts: number; engagement: number }[] {
  const start = bucketBounds(timeframe, now)[0]?.startAt ?? now;
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, posts: 0, engagement: 0 }));
  for (const post of posts) {
    if (post.createdAt < start || post.createdAt > now) continue;
    if (!Number.isFinite(post.engagement) || post.engagement < 0) continue;
    const row = hours[hourInZone(post.createdAt, timeZone)];
    if (!row) continue;
    row.posts += 1;
    row.engagement += post.engagement;
  }
  return hours;
}
