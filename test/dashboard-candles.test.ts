import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { InputError, profileId, unixSeconds } from "../src/domain/brand.ts";
import {
  candlesFromIncrements,
  candlesFromSnapshots,
  deltaOf,
  parseTimeframe,
  windowOf,
} from "../src/research/candles.ts";
import { hourOf, queuePulseOf } from "../src/research/dashboard.ts";
import { ResearchStore } from "../src/research/store.ts";
import type { WorkItem } from "../src/domain/types.ts";

describe("parseTimeframe", () => {
  test("accepts 1d, 1w, and 1m", () => {
    expect(parseTimeframe("1d")).toBe("1d");
    expect(parseTimeframe("1w")).toBe("1w");
    expect(parseTimeframe("1m")).toBe("1m");
    expect(() => parseTimeframe("1y")).toThrow(InputError);
  });
});

describe("candlesFromSnapshots", () => {
  test("builds OHLC buckets and carries a quiet hour forward", () => {
    const window = windowOf("1d", 3_600 * 24);
    const start = window.startAt;
    const candles = candlesFromSnapshots(
      [
        { value: 10, capturedAt: start - 60 },
        { value: 12, capturedAt: start + 10 },
        { value: 8, capturedAt: start + 20 },
        { value: 11, capturedAt: start + 3_600 + 5 },
      ],
      window,
    );
    expect(candles).toHaveLength(24);
    expect(candles[0]).toMatchObject({ open: 10, high: 12, low: 8, close: 8, startAt: start, endAt: start + 3_600 });
    expect(candles[1]).toMatchObject({ open: 8, high: 11, low: 8, close: 11 });
    expect(candles[2]).toMatchObject({ open: 11, high: 11, low: 11, close: 11 });
    expect(deltaOf(candles)).toEqual({ absolute: 1, percent: 10 });
  });

  test("omits leading buckets until the first sample", () => {
    const window = windowOf("1w", 86_400 * 10);
    const lastStart = window.endAt - 86_400;
    const candles = candlesFromSnapshots([{ value: 22, capturedAt: lastStart + 10 }], window);
    expect(candles).toHaveLength(1);
    expect(candles[0]).toMatchObject({ open: 22, high: 22, low: 22, close: 22, startAt: lastStart });
  });
});

describe("candlesFromIncrements", () => {
  test("counts events into a running close", () => {
    const window = windowOf("1w", 86_400 * 8);
    const start = window.startAt;
    const candles = candlesFromIncrements(
      [
        { at: start - 10, increment: 2 },
        { at: start + 10, increment: 1 },
        { at: start + 86_400 + 10, increment: 3 },
      ],
      window,
    );
    expect(candles).toHaveLength(7);
    expect(candles[0]).toMatchObject({ open: 2, high: 3, low: 2, close: 3 });
    expect(candles[1]).toMatchObject({ open: 3, high: 6, low: 3, close: 6 });
    expect(candles[2]).toMatchObject({ open: 6, high: 6, low: 6, close: 6 });
    expect(deltaOf(candles).absolute).toBe(4);
  });
});

describe("hourOf", () => {
  test("reads a UTC hour and falls back when the zone is unknown", () => {
    expect(hourOf(1_700_000_000, "UTC")).toBe(new Date(1_700_000_000 * 1000).getUTCHours());
    expect(hourOf(1_700_000_000, "Not/AZone")).toBe(new Date(1_700_000_000 * 1000).getUTCHours());
  });
});

describe("queuePulseOf", () => {
  test("counts drafts, unsigned, queued, and recent sent notes", () => {
    const now = 1_700_000_000;
    const items = [
      { status: "draft" },
      { status: "suggestion" },
      { status: "approved" },
      { status: "signed" },
      { status: "queued" },
      { status: "sent", publishedAt: now - 60 },
      { status: "sent", publishedAt: now - 8 * 86_400 },
      { status: "rejected" },
    ] as unknown as WorkItem[];
    expect(queuePulseOf(items, now)).toEqual({ drafts: 2, unsigned: 1, queued: 2, sent7d: 1 });
  });
});

describe("metric snapshots", () => {
  test("coalesces the same value in the same hour", () => {
    const dir = mkdtempSync(join(tmpdir(), "metric-snap-"));
    const store = new ResearchStore(join(dir, "research.sqlite"));
    const id = profileId("demo");
    const at = unixSeconds(1_700_000_000);
    store.captureMetric(id, "following", 22, at);
    store.captureMetric(id, "following", 22, unixSeconds(at + 10));
    store.captureMetric(id, "following", 23, unixSeconds(at + 20));
    const rows = store.listMetrics(id, "following", 0);
    expect(rows.map((row) => row.value)).toEqual([22, 23]);
    store.close();
  });
});
