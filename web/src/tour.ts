import type { View } from "./views.js";

export const TOUR_STORAGE_KEY = "nostr-scheduler.tour.v1";

export type TourStatus = "pending" | "active" | "done" | "skipped";

export type TourPlacement = "bottom" | "right" | "left" | "top";

export type TourStep = {
  id: string;
  title: string;
  body: string;
  target: string;
  view?: View;
  manage?: boolean;
  placement?: TourPlacement;
};

export type TourRecord =
  | { status: "pending" }
  | { status: "active"; stepId: string }
  | { status: "done" }
  | { status: "skipped" };

export type TourState =
  | { status: "pending" }
  | { status: "active"; index: number }
  | { status: "done" }
  | { status: "skipped" };

export type TourCommand = "start" | "next" | "back" | "skip";

export type TourStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function tourTarget(id: string): string {
  return `[data-tour="${id}"]`;
}

export const TOUR_STEPS = [
  {
    id: "welcome",
    title: "Welcome",
    body: "Scheduler composes and schedules Nostr notes. You keep the secret key. The app never stores it.",
    target: tourTarget("welcome"),
    placement: "bottom",
  },
  {
    id: "profile",
    title: "Profiles",
    body: "The profile button switches profiles and opens settings for the current one.",
    target: tourTarget("profile"),
    placement: "left",
  },
  {
    id: "dashboard",
    title: "Dashboard",
    body: "Dashboard shows the latest posts and the work that still needs you. Counts open Compose, Sign, and Queue.",
    target: tourTarget("nav-dashboard"),
    view: "dashboard",
    placement: "bottom",
  },
  {
    id: "compose",
    title: "Compose",
    body: "Compose is where you write a note and choose when it publishes.",
    target: tourTarget("nav-compose"),
    view: "compose",
    placement: "bottom",
  },
  {
    id: "inbox",
    title: "Inbox",
    body: "Suggestions from bots land in Inbox for review.",
    target: tourTarget("nav-inbox"),
    view: "inbox",
    placement: "bottom",
  },
  {
    id: "board",
    title: "Board",
    body: "Move unsigned notes from Rough ideas to Writing to Ready.",
    target: tourTarget("nav-board"),
    view: "board",
    placement: "bottom",
  },
  {
    id: "sign",
    title: "Sign",
    body: "Sign approved notes with NIP-07 or a bunker. The app never holds your secret key.",
    target: tourTarget("nav-sign"),
    view: "sign",
    placement: "bottom",
  },
  {
    id: "queue",
    title: "Queue",
    body: "Signed notes wait on this calendar until their time. This machine must be awake to send them.",
    target: tourTarget("nav-calendar"),
    view: "calendar",
    placement: "bottom",
  },
  {
    id: "team",
    title: "Team",
    body: "Team lists roles, the MCP connect URL, and bot tokens. Remote Grok Bots use HTTPS and a bearer token. They do not use a shell on this laptop.",
    target: tourTarget("nav-team"),
    view: "team",
    placement: "bottom",
  },
  {
    id: "more",
    title: "More tools",
    body: "Research, Performance, and Outliers are in this row. They read public notes. They do not sign or send.",
    target: tourTarget("nav-more"),
    placement: "bottom",
  },
  {
    id: "finish",
    title: "Take the tour again",
    body: "Open the profile menu and choose Take the tour to walk these steps again.",
    target: tourTarget("profile"),
    view: "dashboard",
    placement: "left",
  },
] as const satisfies readonly TourStep[];

function isTourStatus(value: unknown): value is TourStatus {
  return value === "pending" || value === "active" || value === "done" || value === "skipped";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseTourRecord(raw: string | null, steps: readonly TourStep[] = TOUR_STEPS): TourRecord {
  if (raw === null || raw === "") return { status: "pending" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "pending" };
  }
  if (!isPlainObject(value) || !isTourStatus(value.status)) return { status: "pending" };
  if (value.status !== "active") return { status: value.status };
  if (typeof value.stepId === "string" && value.stepId.length > 0) return { status: "active", stepId: value.stepId };
  const first = steps[0];
  if (!first) return { status: "pending" };
  return { status: "active", stepId: first.id };
}

export function readTourRecord(storage: TourStorage | null, steps: readonly TourStep[] = TOUR_STEPS): TourRecord {
  if (!storage) return { status: "pending" };
  try {
    return parseTourRecord(storage.getItem(TOUR_STORAGE_KEY), steps);
  } catch {
    return { status: "pending" };
  }
}

export function writeTourRecord(storage: TourStorage, record: TourRecord): void {
  try {
    storage.setItem(TOUR_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Storage can be blocked. The in-memory tour still moves.
  }
}

export function tourStateFromRecord(record: TourRecord, steps: readonly TourStep[]): TourState {
  if (record.status !== "active") return { status: record.status };
  const index = steps.findIndex((step) => step.id === record.stepId);
  return { status: "active", index: index < 0 ? 0 : index };
}

export function tourRecordFromState(state: TourState, steps: readonly TourStep[]): TourRecord {
  if (state.status !== "active") return { status: state.status };
  const step = steps[state.index] ?? steps[0];
  if (!step) return { status: "pending" };
  return { status: "active", stepId: step.id };
}

export function activeStep(state: TourState, steps: readonly TourStep[]): TourStep | undefined {
  if (state.status !== "active") return undefined;
  return steps[state.index];
}

// Escape and Skip tour both send "skip", which stores status "skipped".
// Next on the last step stores "done".
export function reduceTour(state: TourState, command: TourCommand, steps: readonly TourStep[]): TourState {
  switch (command) {
    case "start":
      return { status: "active", index: 0 };
    case "back":
      if (state.status !== "active") return state;
      return { status: "active", index: state.index > 0 ? state.index - 1 : 0 };
    case "skip":
      if (state.status !== "active") return state;
      return { status: "skipped" };
    case "next": {
      if (state.status !== "active") return state;
      const last = steps.length - 1;
      if (state.index >= last) return { status: "done" };
      return { status: "active", index: state.index + 1 };
    }
    default: {
      const unreachable: never = command;
      return unreachable;
    }
  }
}
