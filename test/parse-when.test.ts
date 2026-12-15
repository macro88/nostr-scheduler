import { describe, expect, test } from "vitest";
import { bestTimeUnix, browseQueueUnix, nextSlotUnix, parseNaturalWhen } from "../web/src/parseWhen.ts";

const morning = new Date(2026, 11, 15, 11, 2, 0, 0);

describe("schedule phrases", () => {
  test("tomorrow at 9am is the next morning at 09:00", () => {
    expect(parseNaturalWhen("tomorrow at 9am", morning)).toBe(Math.floor(new Date(2026, 11, 16, 9, 0, 0, 0).getTime() / 1000));
  });

  test("in 2 hours adds two hours", () => {
    expect(parseNaturalWhen("in 2 hours", morning)).toBe(Math.floor(new Date(2026, 11, 15, 13, 2, 0, 0).getTime() / 1000));
  });

  test("a past clock and an unclear phrase are refused", () => {
    expect(parseNaturalWhen("today at 1am", morning)).toBeNull();
    expect(parseNaturalWhen("whenever", morning)).toBeNull();
    expect(parseNaturalWhen("", morning)).toBeNull();
    expect(parseNaturalWhen("in 0 hours", morning)).toBeNull();
  });

  test("the next slot is the following hour on the hour", () => {
    expect(nextSlotUnix(morning)).toBe(Math.floor(new Date(2026, 11, 15, 12, 0, 0, 0).getTime() / 1000));
  });

  test("best time is 09:00 tomorrow", () => {
    expect(bestTimeUnix(morning)).toBe(Math.floor(new Date(2026, 11, 16, 9, 0, 0, 0).getTime() / 1000));
  });

  test("browse queue picks the next 12:00 or 17:00", () => {
    expect(browseQueueUnix(morning)).toBe(Math.floor(new Date(2026, 11, 15, 12, 0, 0, 0).getTime() / 1000));
    const evening = new Date(2026, 11, 15, 18, 0, 0, 0);
    expect(browseQueueUnix(evening)).toBe(Math.floor(new Date(2026, 11, 16, 12, 0, 0, 0).getTime() / 1000));
  });
});
