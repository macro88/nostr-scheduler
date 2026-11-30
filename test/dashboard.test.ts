import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { InputError } from "../src/domain/brand.ts";
import {
  bucketBounds,
  candlesFromIncrements,
  candlesFromSnapshots,
  hourHeat,
  hourInZone,
  parseTimeframe,
  seriesDelta,
} from "../src/research/candles.ts";
import { queuePulse } from "../src/research/dashboard.ts";
import { followerCount } from "../src/research/public-notes.ts";
import { ResearchStore } from "../src/research/store.ts";

const now = 1_700_000_000;
const hourStart = 1_699_999_200;
const previousHour = 1_699_995_600;

describe("parseTimeframe", () => {
  test("defaults to a week and rejects other values", () => {
    expect(parseTimeframe(undefined)).toBe("1w");
    expect(parseTimeframe("1d")).toBe("1d");
    expect(parseTimeframe("1m")).toBe("1m");
    expect(() => parseTimeframe("1y")).toThrow(InputError);
    expect(() => parseTimeframe("")).toThrow(InputError);
  });
});

describe("candles", () => {
  test("turns snapshots in one hour into one OHLC candle and carries the level forward", () => {
    const candles = candlesFromSnapshots(
      [
        { value: 12, capturedAt: hourStart + 40 },
        { value: 5, capturedAt: previousHour + 10 },
        { value: 10, capturedAt: hourStart + 10 },
        { value: 14, capturedAt: hourStart + 20 },
        { value: 8, capturedAt: hourStart + 30 },
        { value: 99, capturedAt: now + 10 },
        { value: -1, capturedAt: hourStart + 15 },
      ],
      "1d",
      now,
    );
    expect(candles.map((candle) => candle.startAt)).toEqual([previousHour, hourStart]);
    expect(candles[0]).toMatchObject({ open: 5, high: 5, low: 5, close: 5, startAt: previousHour, endAt: hourStart });
    expect(candles[1]).toMatchObject({ open: 5, high: 14, low: 5, close: 12, startAt: hourStart, endAt: hourStart + 3_600 });
    expect(seriesDelta(candles)).toEqual({ absolute: 7, percent: 140 });
  });

  test("does not invent levels before the first snapshot", () => {
    const candles = candlesFromSnapshots([{ value: 4, capturedAt: hourStart + 5 }], "1d", now);
    expect(candles).toHaveLength(1);
    expect(candles[0]).toMatchObject({ open: 4, high: 4, low: 4, close: 4, startAt: hourStart });
    expect(candlesFromSnapshots([], "1w", now)).toEqual([]);
    expect(seriesDelta([])).toEqual({ absolute: 0, percent: null });
  });

  test("buckets events inside the window and leaves the open at zero", () => {
    const candles = candlesFromIncrements([hourStart - 23 * 3_600 - 10, previousHour + 100, hourStart + 100, hourStart + 200, now + 5], "1d", now);
    expect(candles).toHaveLength(24);
    expect(candles[0]?.startAt).toBe(hourStart - 23 * 3_600);
    const earlier = candles.find((candle) => candle.startAt === previousHour);
    const current = candles.find((candle) => candle.startAt === hourStart);
    expect(earlier).toMatchObject({ open: 0, high: 1, low: 0, close: 1 });
    expect(current).toMatchObject({ open: 1, high: 3, low: 1, close: 3 });
    expect(seriesDelta(candles)).toEqual({ absolute: 3, percent: null });
    expect(bucketBounds("1w", now)).toHaveLength(7);
    expect(bucketBounds("1m", now)).toHaveLength(30);
  });
});

describe("hourHeat", () => {
  test("counts posts in the window by the profile timezone", () => {
    expect(hourInZone(now, "UTC")).toBe(22);
    expect(hourInZone(now, "Asia/Hong_Kong")).toBe(6);
    expect(hourInZone(now, "Not/AZone")).toBe(22);
    const heat = hourHeat(
      [
        { createdAt: now - 60, engagement: 3 },
        { createdAt: now - 30 * 86_400, engagement: 9 },
      ],
      "1w",
      now,
      "Asia/Hong_Kong",
    );
    expect(heat).toHaveLength(24);
    expect(heat[6]).toEqual({ hour: 6, posts: 1, engagement: 3 });
    expect(heat.reduce((sum, row) => sum + row.posts, 0)).toBe(1);
  });
});

describe("queuePulse", () => {
  test("counts the local queue and the last seven days of sends", () => {
    const week = 7 * 86_400;
    expect(
      queuePulse(
        [
          { status: "draft" },
          { status: "suggestion" },
          { status: "approved" },
          { status: "signed" },
          { status: "queued" },
          { status: "sent", publishedAt: now - week },
          { status: "sent", publishedAt: now - week - 1 },
          { status: "sent", publishedAt: now + 1 },
          { status: "other" },
        ],
        now,
      ),
    ).toEqual({ drafts: 2, unsigned: 1, queued: 2, sent7d: 1 });
  });
});

describe("followerCount", () => {
  test("returns the distinct authors unless the page is full", () => {
    expect(followerCount(["aa", "aa", "bb"], 3, 10)).toBe(2);
    expect(followerCount(["aa", "bb"], 10, 10)).toBeNull();
  });
});

describe("metric snapshots", () => {
  test("replaces a reading taken in the same second", () => {
    const dir = mkdtempSync(join(tmpdir(), "dash-store-"));
    const store = new ResearchStore(join(dir, "nested", "research.sqlite"));
    store.recordSnapshots("demo", 50, [
      { metricId: "following", value: 1 },
      { metricId: "notes", value: 4 },
    ]);
    store.recordSnapshots("demo", 50, [{ metricId: "following", value: 3 }]);
    store.recordSnapshots("demo", 80, [{ metricId: "following", value: 5 }]);
    expect(store.listSnapshots("demo", "following", 80)).toEqual([
      { value: 3, capturedAt: 50 },
      { value: 5, capturedAt: 80 },
    ]);
    expect(store.listSnapshots("demo", "notes", 80)).toEqual([{ value: 4, capturedAt: 50 }]);
    expect(store.listSnapshots("other", "following", 80)).toEqual([]);
    store.close();
  });

  test("skips an unchanged level inside the same hour", () => {
    const dir = mkdtempSync(join(tmpdir(), "dash-coalesce-"));
    const store = new ResearchStore(join(dir, "research.sqlite"));
    store.recordSnapshots("demo", 3_600, [{ metricId: "following", value: 2 }]);
    store.recordSnapshots("demo", 3_600 + 40, [{ metricId: "following", value: 2 }]);
    store.recordSnapshots("demo", 3_600 + 50, [{ metricId: "following", value: 3 }]);
    store.recordSnapshots("demo", 7_200, [{ metricId: "following", value: 3 }]);
    expect(store.listSnapshots("demo", "following", 7_200)).toEqual([
      { value: 2, capturedAt: 3_600 },
      { value: 3, capturedAt: 3_600 + 50 },
      { value: 3, capturedAt: 7_200 },
    ]);
    store.close();
  });
});
