import { describe, expect, test } from "vitest";
import { candlesFromIncrements, candlesFromSamples, seriesDelta, timeframeWindow } from "../src/research/candles.ts";
import { unixSeconds } from "../src/domain/brand.ts";

describe("timeframeWindow", () => {
  test("uses hourly buckets for 1d", () => {
    const now = unixSeconds(1_700_000_000);
    expect(timeframeWindow("1d", now)).toEqual({ start: now - 86_400, bucketSeconds: 3_600 });
  });
});

describe("candlesFromSamples", () => {
  test("builds OHLC from snapshot samples", () => {
    const start = 100;
    const now = 200;
    const candles = candlesFromSamples({
      samples: [
        { at: 110, value: 10 },
        { at: 130, value: 12 },
        { at: 150, value: 9 },
      ],
      start,
      now,
      bucketSeconds: 50,
    });
    expect(candles.length).toBeGreaterThan(0);
    expect(candles[0]?.open).toBe(10);
    expect(candles[candles.length - 1]?.close).toBe(9);
  });
});

describe("candlesFromIncrements", () => {
  test("sums event counts per bucket", () => {
    const start = 1_000;
    const now = 1_200;
    const candles = candlesFromIncrements({
      increments: [
        { at: 1_010, amount: 1 },
        { at: 1_020, amount: 1 },
        { at: 1_110, amount: 2 },
      ],
      start,
      now,
      bucketSeconds: 100,
    });
    expect(candles[0]?.close).toBe(2);
    expect(candles[1]?.close).toBe(2);
  });
});

describe("seriesDelta", () => {
  test("computes absolute and percent change", () => {
    expect(seriesDelta([{ open: 10, high: 10, low: 10, close: 15, startAt: 0, endAt: 1 }])).toEqual({
      absolute: 5,
      percent: 50,
    });
  });
});