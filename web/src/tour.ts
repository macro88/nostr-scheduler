import type { View } from "./views.js";

export const TOUR_STORAGE_KEY = "nostr-scheduler.tour.v1";
export const PROFILE_SAVED_TOAST_KEY = "nostr-scheduler.pending-profile-toast";

export type TourStatus = "pending" | "active" | "done" | "skipped";

export type TourPlacement = "bottom" | "right" | "left" | "top" | "center" | "tether";

export type ComposeTipSeat = "thread" | "media";

export type TourStep = {
  id: string;
  title: string;
  body: string;
  target: string;
  view?: View;
  manage?: boolean;
  placement?: TourPlacement;
  seat?: ComposeTipSeat;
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
    id: "thread",
    title: "Thread",
    body: "Choose Thread for the next part.",
    target: tourTarget("compose-thread"),
    view: "compose",
    placement: "tether",
    seat: "thread",
  },
  {
    id: "image",
    title: "Add image",
    body: "Open Add image or video to attach a file.",
    target: tourTarget("compose-media"),
    view: "compose",
    placement: "tether",
    seat: "media",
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

export function holdProfileSavedToast(): boolean {
  try {
    if (readTourRecord(typeof localStorage === "undefined" ? null : localStorage).status !== "pending") return false;
    sessionStorage.setItem(PROFILE_SAVED_TOAST_KEY, "1");
    return true;
  } catch {
    return false;
  }
}

export function takeProfileSavedToast(): boolean {
  try {
    if (sessionStorage.getItem(PROFILE_SAVED_TOAST_KEY) !== "1") return false;
    sessionStorage.removeItem(PROFILE_SAVED_TOAST_KEY);
    return true;
  } catch {
    return false;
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

export type ScreenRect = { left: number; top: number; right: number; bottom: number };

export type ComposeTipInput = {
  cardWidth: number;
  cardHeight: number;
  viewport: { width: number; height: number };
  note: ScreenRect | null;
  queue: ScreenRect | null;
  thread: ScreenRect | null;
  media: ScreenRect | null;
  tabs: ScreenRect | null;
  when: ScreenRect | null;
  sign: ScreenRect | null;
  headerBottom: number;
  anchorRight: number;
  seat: ComposeTipSeat;
  heading?: ScreenRect | null;
  firstLine?: ScreenRect | null;
  /** The Reply tab. The Thread card stays below it. */
  reply?: ScreenRect | null;
  /** Painted ring outside the Thread tab. The card starts just under it. */
  ring?: number;
};

export type ComposeTip = {
  left: number;
  top: number;
  width: number;
  height: number;
};

function overlaps(a: ScreenRect, b: ScreenRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function blocked(input: ComposeTipInput): Array<ScreenRect | null> {
  return [input.note, input.queue, input.thread, input.media, input.tabs, input.when, input.sign, input.heading ?? null];
}

function placed(left: number, top: number, input: ComposeTipInput): ComposeTip | null {
  return seat(left, top, input, blocked(input));
}

function seat(left: number, top: number, input: ComposeTipInput, obstacles: Array<ScreenRect | null>): ComposeTip | null {
  const margin = 12;
  const tip = { left: Math.round(left), top: Math.round(top), width: input.cardWidth, height: input.cardHeight };
  const box = composeTipBox(tip);
  if (box.left < margin || box.top < input.headerBottom + 8) return null;
  if (box.right > input.viewport.width - margin || box.bottom > input.viewport.height - margin) return null;
  for (const rect of obstacles) {
    if (rect && overlaps(box, rect)) return null;
  }
  return tip;
}

const THREAD_CARET_WIDTH = 12;
const THREAD_CARET_HEIGHT = 6;
const THREAD_CARET_INTO_RING = 2;
export const THREAD_TAIL_STROKE = 2;
export const THREAD_TAIL_GAP = 24;

// A 12×6 caret. Its tip lands 2px inside the ring and its width stays on the Thread tab.
export function threadCaretBox(tip: ComposeTip, thread: ScreenRect, ring = 0): ScreenRect {
  const center = (thread.left + thread.right) / 2;
  const left = center - THREAD_CARET_WIDTH / 2;
  const top = thread.bottom + Math.max(0, ring) - THREAD_CARET_INTO_RING;
  const room = tip.top - top;
  const height = Math.max(0, Math.min(THREAD_CARET_HEIGHT, room));
  return {
    left,
    top,
    right: left + THREAD_CARET_WIDTH,
    bottom: top + height,
  };
}

export function threadCardHung(tip: ComposeTip, thread: ScreenRect, ring = 0): boolean {
  const outset = Math.max(0, ring);
  return tip.left === thread.left && tip.top >= thread.bottom + outset;
}

export type TailPoint = { x: number; y: number };

export type ThreadTail = {
  caret: ScreenRect;
  points: TailPoint[];
};

// The tail leaves the card's top edge just to the right of the placeholder,
// rises in that clear column, runs left through the gutter above the first
// line, and finishes at the caret tip inside the Thread ring.
export function threadTail(tip: ComposeTip, thread: ScreenRect, glyphs: ScreenRect, ring = 0): ThreadTail {
  const caret = threadCaretBox(tip, thread, ring);
  const tipX = (caret.left + caret.right) / 2;
  const half = THREAD_TAIL_STROKE / 2;
  const stemX = glyphs.right + THREAD_TAIL_GAP + half;
  // The arrow already sits in the gutter above the first line. Meet it there.
  const laneY = caret.bottom;
  return {
    caret,
    points: [
      { x: stemX, y: tip.top + half },
      { x: stemX, y: laneY },
      { x: tipX, y: laneY },
      { x: tipX, y: caret.top },
    ],
  };
}

function boxGap(a: ScreenRect, b: ScreenRect): number {
  const dx = a.left > b.right ? a.left - b.right : a.right < b.left ? b.left - a.right : 0;
  const dy = a.top > b.bottom ? a.top - b.bottom : a.bottom < b.top ? b.top - a.bottom : 0;
  if (dx === 0 && dy === 0) {
    const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return -Math.min(overlapX, overlapY);
  }
  return Math.hypot(dx, dy);
}

// Ink gap between the stroked tail (and its caret) and a box. Negative means the ink overlaps.
export function threadTailClearance(tail: ThreadTail, rect: ScreenRect): number {
  const half = THREAD_TAIL_STROKE / 2;
  let gap = boxGap(tail.caret, rect);
  for (let i = 0; i < tail.points.length - 1; i += 1) {
    const a = tail.points[i];
    const b = tail.points[i + 1];
    if (!a || !b) continue;
    const segment = {
      left: Math.min(a.x, b.x),
      right: Math.max(a.x, b.x),
      top: Math.min(a.y, b.y),
      bottom: Math.max(a.y, b.y),
    };
    gap = Math.min(gap, boxGap(segment, rect) - half);
  }
  return gap;
}

export function threadTailHits(tail: ThreadTail, rect: ScreenRect): boolean {
  return threadTailClearance(tail, rect) < 0;
}

function placeThreadTip(input: ComposeTipInput): ComposeTip | null {
  const thread = input.thread;
  const note = input.note;
  const line = input.firstLine;
  if (!thread || !note || !line) return null;
  // Share the tab's left edge and sit in the empty note, below the first line.
  // The note box is the seat, not an obstacle. The line, Reply, and the tab are.
  const tip = {
    left: thread.left,
    top: line.bottom,
    width: input.cardWidth,
    height: input.cardHeight,
  };
  const box = composeTipBox(tip);
  const margin = 12;
  if (box.left < margin || box.top < input.headerBottom + 8) return null;
  if (box.right > input.viewport.width - margin || box.bottom > input.viewport.height - margin) return null;
  if (box.left < note.left || box.right > note.right || box.top < note.top || box.bottom > note.bottom) return null;
  for (const rect of [input.queue, input.thread, input.media, input.when, input.sign, input.heading ?? null, input.reply ?? null, line]) {
    if (rect && overlaps(box, rect)) return null;
  }
  return tip;
}

function placeMediaTip(input: ComposeTipInput): ComposeTip | null {
  const media = input.media;
  if (!media) return null;
  const gap = 12;
  const noteFloor = input.note ? input.note.bottom + 8 : input.headerBottom + 8;
  const aligned = media.top + (media.bottom - media.top) / 2 - input.cardHeight / 2;
  const top = Math.max(noteFloor, aligned);
  const lefts = [media.right + gap];
  if (input.when) lefts.push(input.when.right + gap);
  for (const left of lefts) {
    const tip = placed(left, top, input);
    if (tip) return tip;
  }
  return null;
}

// The Thread card sits in the empty note below the first line and shares the
// tab's left edge. A tail joins that top edge to the Thread ring, clear of the
// placeholder. Add image uses the row beside that control. A card that fits
// neither stays below the note.
export function placeComposeTip(input: ComposeTipInput): ComposeTip {
  const seated = input.seat === "media" ? placeMediaTip(input) : placeThreadTip(input);
  if (seated) return seated;
  const margin = 12;
  const width = input.cardWidth;
  const height = input.cardHeight;
  const note = input.note;
  let left = Math.round(input.anchorRight + 16);
  if (left + width > input.viewport.width - margin) left = Math.round(input.viewport.width - margin - width);
  if (left < margin) left = margin;
  const floor = Math.max(note ? note.bottom + 8 : margin, input.queue ? input.queue.bottom + 16 : margin, margin);
  let top = floor;
  const limit = input.viewport.height - margin - height;
  if (top > limit) top = Math.max(margin, limit);
  return { left, top: Math.round(top), width, height };
}

export function composeTipBox(tip: ComposeTip): ScreenRect {
  return { left: tip.left, top: tip.top, right: tip.left + tip.width, bottom: tip.top + tip.height };
}

export function composeTipHits(tip: ComposeTip, rect: ScreenRect | null): boolean {
  if (!rect) return false;
  return overlaps(composeTipBox(tip), rect);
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
