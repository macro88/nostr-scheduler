import { describe, expect, test } from "vitest";
import {
  TOUR_STEPS,
  TOUR_STORAGE_KEY,
  activeStep,
  parseTourRecord,
  readTourRecord,
  reduceTour,
  tourRecordFromState,
  tourStateFromRecord,
  writeTourRecord,
  type TourState,
  type TourStorage,
} from "../web/src/tour.ts";

const ids = [
  "welcome",
  "profile",
  "dashboard",
  "compose",
  "inbox",
  "board",
  "sign",
  "queue",
  "team",
  "more",
  "finish",
] as const;

function memory(): TourStorage & { raw(): string | null } {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    raw: () => items.get(TOUR_STORAGE_KEY) ?? null,
  };
}

describe("tour steps", () => {
  test("walks the product path and finishes on the last step", () => {
    let state: TourState = reduceTour({ status: "pending" }, "start", TOUR_STEPS);
    const seen: string[] = [];
    const views: string[] = [];
    while (state.status === "active") {
      const step = activeStep(state, TOUR_STEPS);
      expect(step).toBeDefined();
      if (!step) break;
      seen.push(step.id);
      views.push(step.view ?? "");
      state = reduceTour(state, "next", TOUR_STEPS);
    }
    expect(seen).toEqual([...ids]);
    expect(views).toEqual(["", "", "dashboard", "compose", "inbox", "board", "sign", "calendar", "team", "", "dashboard"]);
    expect(state).toEqual({ status: "done" });
    expect(reduceTour(state, "next", TOUR_STEPS)).toEqual({ status: "done" });
  });

  test("back stops on the first step and skip stores skipped", () => {
    const started = reduceTour({ status: "pending" }, "start", TOUR_STEPS);
    expect(activeStep(started, TOUR_STEPS)?.id).toBe("welcome");
    expect(reduceTour(started, "back", TOUR_STEPS)).toEqual(started);
    const profile = reduceTour(started, "next", TOUR_STEPS);
    expect(activeStep(profile, TOUR_STEPS)?.id).toBe("profile");
    expect(reduceTour(profile, "back", TOUR_STEPS)).toEqual(started);
    expect(reduceTour(profile, "skip", TOUR_STEPS)).toEqual({ status: "skipped" });
    expect(reduceTour({ status: "pending" }, "skip", TOUR_STEPS)).toEqual({ status: "pending" });
  });

  test("start from done or skipped opens the first step", () => {
    for (const status of ["done", "skipped"] as const) {
      const state = reduceTour({ status }, "start", TOUR_STEPS);
      expect(state).toEqual({ status: "active", index: 0 });
      expect(tourRecordFromState(state, TOUR_STEPS)).toEqual({ status: "active", stepId: "welcome" });
    }
  });

  test("each step points at a real control and keeps plain sentences", () => {
    expect(TOUR_STEPS.map((step) => [step.id, step.target])).toEqual([
      ["welcome", '[data-tour="welcome"]'],
      ["profile", '[data-tour="profile"]'],
      ["dashboard", '[data-tour="nav-dashboard"]'],
      ["compose", '[data-tour="nav-compose"]'],
      ["inbox", '[data-tour="nav-inbox"]'],
      ["board", '[data-tour="nav-board"]'],
      ["sign", '[data-tour="nav-sign"]'],
      ["queue", '[data-tour="nav-calendar"]'],
      ["team", '[data-tour="nav-team"]'],
      ["more", '[data-tour="nav-more"]'],
      ["finish", '[data-tour="profile"]'],
    ]);
    for (const step of TOUR_STEPS) {
      expect(step.body.includes("\u2014")).toBe(false);
      expect(step.body.includes("\u2013")).toBe(false);
      expect(step.title.length).toBeGreaterThan(0);
    }
  });
});

describe("tour persistence", () => {
  test("uses nostr-scheduler.tour.v1", () => {
    const storage = memory();
    writeTourRecord(storage, { status: "active", stepId: "compose" });
    expect(TOUR_STORAGE_KEY).toBe("nostr-scheduler.tour.v1");
    expect(storage.raw()).toBe(JSON.stringify({ status: "active", stepId: "compose" }));
    expect(readTourRecord(storage)).toEqual({ status: "active", stepId: "compose" });
    const state = tourStateFromRecord(readTourRecord(storage), TOUR_STEPS);
    expect(activeStep(state, TOUR_STEPS)?.id).toBe("compose");
    expect(tourRecordFromState(state, TOUR_STEPS)).toEqual({ status: "active", stepId: "compose" });
  });

  test("unreadable storage stays pending", () => {
    expect(parseTourRecord(null)).toEqual({ status: "pending" });
    expect(parseTourRecord("")).toEqual({ status: "pending" });
    expect(parseTourRecord("nope")).toEqual({ status: "pending" });
    expect(parseTourRecord('{"status":"later"}')).toEqual({ status: "pending" });
    expect(readTourRecord(null)).toEqual({ status: "pending" });
  });

  test("an active record without a step resumes at the first step", () => {
    expect(parseTourRecord('{"status":"active"}')).toEqual({ status: "active", stepId: "welcome" });
    const state = tourStateFromRecord({ status: "active", stepId: "missing" }, TOUR_STEPS);
    expect(tourRecordFromState(state, TOUR_STEPS)).toEqual({ status: "active", stepId: "welcome" });
  });

  test("blocked storage does not throw", () => {
    const storage: TourStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readTourRecord(storage)).toEqual({ status: "pending" });
    expect(() => writeTourRecord(storage, { status: "done" })).not.toThrow();
  });
});
