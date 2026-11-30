import type { UnixSeconds } from "../domain/brand.ts";

export type Timeframe = "1d" | "1w" | "1m";

export type Candle = {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly startAt: number;
  readonly endAt: number;
};

export type MetricId = "followers" | "following" | "notes" | "replies" | "engagement" | "zaps";

export type MetricSeries = {
  readonly id: MetricId;
  readonly label: string;
  readonly unit: "count";
  readonly candles: readonly Candle[];
  readonly delta: { absolute: number; percent: number | null };
};

const DAY = 86_400;
const HOUR = 3_600;

export function timeframeWindow(timeframe: Timeframe, now: UnixSeconds): { start: number; bucketSeconds: number } {
  if (timeframe === "1d") return { start: now - DAY, bucketSeconds: HOUR };
  if (timeframe === "1w") return { start: now - 7 * DAY, bucketSeconds: DAY };
  return { start: now - 30 * DAY, bucketSeconds: DAY };
}

function bucketIndex(time: number, start: number, bucketSeconds: number): number {
  if (time < start) return -1;
  return Math.floor((time - start) / bucketSeconds);
}

function bucketBounds(index: number, start: number, bucketSeconds: number, now: number): { startAt: number; endAt: number } {
  const startAt = start + index * bucketSeconds;
  const endAt = Math.min(startAt + bucketSeconds, now);
  return { startAt, endAt };
}

export function candlesFromSamples(args: {
  samples: readonly { at: number; value: number }[];
  start: number;
  now: number;
  bucketSeconds: number;
}): Candle[] {
  const lastIndex = Math.max(0, Math.ceil((args.now - args.start) / args.bucketSeconds) - 1);
  const buckets = new Map<number, number[]>();
  for (const sample of args.samples) {
    const index = bucketIndex(sample.at, args.start, args.bucketSeconds);
    if (index < 0 || index > lastIndex) continue;
    const list = buckets.get(index) ?? [];
    list.push(sample.value);
    buckets.set(index, list);
  }
  const out: Candle[] = [];
  let carry = args.samples.length > 0 ? (args.samples[0]?.value ?? 0) : 0;
  for (let index = 0; index <= lastIndex; index += 1) {
    const values = buckets.get(index);
    const bounds = bucketBounds(index, args.start, args.bucketSeconds, args.now);
    if (!values || values.length === 0) {
      out.push({ open: carry, high: carry, low: carry, close: carry, ...bounds });
      continue;
    }
    const open = values[0] ?? carry;
    const close = values[values.length - 1] ?? open;
    const high = Math.max(...values);
    const low = Math.min(...values);
    carry = close;
    out.push({ open, high, low, close, ...bounds });
  }
  return out;
}

export function candlesFromIncrements(args: {
  increments: readonly { at: number; amount: number }[];
  start: number;
  now: number;
  bucketSeconds: number;
}): Candle[] {
  const lastIndex = Math.max(0, Math.ceil((args.now - args.start) / args.bucketSeconds) - 1);
  const sums = new Map<number, number>();
  for (const row of args.increments) {
    const index = bucketIndex(row.at, args.start, args.bucketSeconds);
    if (index < 0 || index > lastIndex) continue;
    sums.set(index, (sums.get(index) ?? 0) + row.amount);
  }
  const out: Candle[] = [];
  for (let index = 0; index <= lastIndex; index += 1) {
    const amount = sums.get(index) ?? 0;
    const bounds = bucketBounds(index, args.start, args.bucketSeconds, args.now);
    out.push({ open: 0, high: amount, low: 0, close: amount, ...bounds });
  }
  return out;
}

export function seriesDelta(candles: readonly Candle[]): { absolute: number; percent: number | null } {
  if (candles.length === 0) return { absolute: 0, percent: null };
  const first = candles[0]?.open ?? 0;
  const last = candles[candles.length - 1]?.close ?? 0;
  const absolute = last - first;
  const percent = first === 0 ? null : (absolute / first) * 100;
  return { absolute, percent };
}

export function metricLabel(id: MetricId): string {
  const labels: Record<MetricId, string> = {
    followers: "Followers",
    following: "Following",
    notes: "Notes",
    replies: "Replies",
    engagement: "Engagement",
    zaps: "Zaps",
  };
  return labels[id];
}