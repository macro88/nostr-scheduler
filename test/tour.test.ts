import { describe, expect, test } from "vitest";
import {
  TOUR_STEPS,
  TOUR_STORAGE_KEY,
  activeStep,
  composeTipBox,
  composeTipHits,
  parseTourRecord,
  placeComposeTip,
  THREAD_TAIL_GAP,
  THREAD_TAIL_STROKE,
  threadCaretBox,
  threadCardHung,
  threadTail,
  threadTailClearance,
  threadTailHits,
  readTourRecord,
  reduceTour,
  tourRecordFromState,
  tourStateFromRecord,
  writeTourRecord,
  type ComposeTipInput,
  type TourState,
  type TourStorage,
} from "../web/src/tour.ts";

const ids = ["thread", "image"] as const;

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
    expect(views).toEqual(["compose", "compose"]);
    expect(state).toEqual({ status: "done" });
    expect(reduceTour(state, "next", TOUR_STEPS)).toEqual({ status: "done" });
  });

  test("back stops on the first step and skip stores skipped", () => {
    const started = reduceTour({ status: "pending" }, "start", TOUR_STEPS);
    expect(activeStep(started, TOUR_STEPS)?.id).toBe("thread");
    expect(activeStep(started, TOUR_STEPS)?.view).toBe("compose");
    expect(reduceTour(started, "back", TOUR_STEPS)).toEqual(started);
    const image = reduceTour(started, "next", TOUR_STEPS);
    expect(image).toEqual({ status: "active", index: 1 });
    expect(activeStep(image, TOUR_STEPS)?.id).toBe("image");
    expect(activeStep(image, TOUR_STEPS)?.view).toBe("compose");
    expect(reduceTour(image, "next", TOUR_STEPS)).toEqual({ status: "done" });
    expect(reduceTour(started, "skip", TOUR_STEPS)).toEqual({ status: "skipped" });
    expect(reduceTour({ status: "pending" }, "skip", TOUR_STEPS)).toEqual({ status: "pending" });
  });

  test("start from done or skipped opens the first step", () => {
    for (const status of ["done", "skipped"] as const) {
      const state = reduceTour({ status }, "start", TOUR_STEPS);
      expect(state).toEqual({ status: "active", index: 0 });
      expect(tourRecordFromState(state, TOUR_STEPS)).toEqual({ status: "active", stepId: "thread" });
    }
  });

  test("each step points at a real control and keeps plain sentences", () => {
    expect(TOUR_STEPS.map((step) => [step.id, step.target, step.view, step.placement, step.seat, step.body])).toEqual([
      ["thread", '[data-tour="compose-thread"]', "compose", "tether", "thread", "Choose Thread for the next part."],
      ["image", '[data-tour="compose-media"]', "compose", "tether", "media", "Open Add image or video to attach a file."],
    ]);
    for (const step of TOUR_STEPS) {
      expect(step.body.includes("\u2014")).toBe(false);
      expect(step.body.includes("\u2013")).toBe(false);
      expect(step.body.includes("Command-Enter")).toBe(false);
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.view).toBe("compose");
    }
  });
});

describe("tour persistence", () => {
  test("uses nostr-scheduler.tour.v1", () => {
    const storage = memory();
    writeTourRecord(storage, { status: "active", stepId: "thread" });
    expect(TOUR_STORAGE_KEY).toBe("nostr-scheduler.tour.v1");
    expect(storage.raw()).toBe(JSON.stringify({ status: "active", stepId: "thread" }));
    expect(readTourRecord(storage)).toEqual({ status: "active", stepId: "thread" });
    const state = tourStateFromRecord(readTourRecord(storage), TOUR_STEPS);
    expect(activeStep(state, TOUR_STEPS)?.id).toBe("thread");
    expect(tourRecordFromState(state, TOUR_STEPS)).toEqual({ status: "active", stepId: "thread" });
  });

  test("unreadable storage stays pending", () => {
    expect(parseTourRecord(null)).toEqual({ status: "pending" });
    expect(parseTourRecord("")).toEqual({ status: "pending" });
    expect(parseTourRecord("nope")).toEqual({ status: "pending" });
    expect(parseTourRecord('{"status":"later"}')).toEqual({ status: "pending" });
    expect(readTourRecord(null)).toEqual({ status: "pending" });
  });

  test("an active record without a step resumes at the first step", () => {
    expect(parseTourRecord('{"status":"active"}')).toEqual({ status: "active", stepId: "thread" });
    const state = tourStateFromRecord({ status: "active", stepId: "missing" }, TOUR_STEPS);
    expect(tourRecordFromState(state, TOUR_STEPS)).toEqual({ status: "active", stepId: "thread" });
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

const composeScreen: ComposeTipInput = {
  cardWidth: 416,
  cardHeight: 96,
  viewport: { width: 1280, height: 800 },
  note: { left: 52, top: 237, right: 772, bottom: 557 },
  queue: { left: 824, top: 122, right: 1104, bottom: 326 },
  thread: { left: 116, top: 181, right: 189, bottom: 225 },
  media: { left: 52, top: 572, right: 207, bottom: 608 },
  tabs: { left: 52, top: 181, right: 255, bottom: 225 },
  when: { left: 94, top: 620, right: 259, bottom: 664 },
  sign: { left: 615, top: 704, right: 772, bottom: 748 },
  headerBottom: 110,
  anchorRight: 792,
  seat: "thread",
  firstLine: { left: 71, top: 256, right: 753, bottom: 290 },
};

describe("compose tip placement", () => {
  test("seats a real thread card below the first line and joins it to the Thread ring", () => {
    const thread = composeScreen.thread;
    const note = composeScreen.note;
    const line = composeScreen.firstLine;
    if (!thread || !note || !line) throw new Error("missing compose boxes");
    const reply = { left: 193, top: thread.top, right: 255, bottom: thread.bottom };
    const heading = { left: 52, top: 137, right: 772, bottom: 170 };
    const ring = 5;
    const tip = placeComposeTip({
      ...composeScreen,
      cardWidth: 289,
      cardHeight: 56,
      heading,
      reply,
      ring,
    });
    const card = composeTipBox(tip);
    const caret = threadCaretBox(tip, thread, ring);
    const caretTip = { left: caret.left, top: caret.top, width: caret.right - caret.left, height: caret.bottom - caret.top };
    const ringBox = {
      left: thread.left - ring,
      top: thread.top - ring,
      right: thread.right + ring,
      bottom: thread.bottom + ring,
    };
    expect(thread.top).toBe(181);
    expect(line.top).toBe(256);
    expect(card.left).toBe(thread.left);
    expect(card.top).toBe(line.bottom);
    expect(card.top).toBeGreaterThanOrEqual(290);
    expect(card.bottom - card.top).toBe(56);
    expect(note.right - note.left).toBe(720);
    expect(note.bottom - note.top).toBe(320);
    expect(threadCardHung(tip, thread, ring)).toBe(true);
    expect(composeTipHits(tip, thread)).toBe(false);
    expect(composeTipHits(tip, reply)).toBe(false);
    expect(composeTipHits(tip, note)).toBe(true);
    expect(composeTipHits(tip, line)).toBe(false);
    expect(composeTipHits(tip, heading)).toBe(false);
    expect(composeTipHits(tip, composeScreen.when)).toBe(false);
    expect(composeTipHits(tip, composeScreen.sign)).toBe(false);
    expect(caret.right).toBeLessThan(reply.left);
    expect(caret.left).toBeGreaterThan(thread.left);
    expect(caret.right).toBeLessThan(thread.right);
    expect(caret.bottom - caret.top).toBe(6);
    expect(caret.top).toBeGreaterThanOrEqual(reply.bottom);
    expect(composeTipHits(caretTip, reply)).toBe(false);
    expect(composeTipHits(caretTip, thread)).toBe(false);
    expect(composeTipHits(caretTip, line)).toBe(false);
    expect(composeTipHits(caretTip, ringBox)).toBe(true);
    expect(ringBox.bottom - caret.top).toBe(2);
    const glyphs = { left: line.left, top: line.top, right: 188.9, bottom: line.bottom };
    const tail = threadTail(tip, thread, glyphs, ring);
    const start = tail.points[0];
    const end = tail.points[tail.points.length - 1];
    if (!start || !end) throw new Error("missing tail");
    expect(start.y).toBeCloseTo(card.top + THREAD_TAIL_STROKE / 2, 5);
    expect(start.x).toBeGreaterThan(glyphs.right + THREAD_TAIL_GAP);
    expect(start.x).toBeLessThan(card.right);
    expect(end.x).toBeCloseTo((caret.left + caret.right) / 2, 5);
    expect(end.y).toBe(caret.top);
    expect(ringBox.bottom - end.y).toBe(2);
    expect(start.x - THREAD_TAIL_STROKE / 2 - glyphs.right).toBeCloseTo(THREAD_TAIL_GAP, 5);
    expect(threadTailHits(tail, glyphs)).toBe(false);
    expect(threadTailHits(tail, reply)).toBe(false);
    expect(threadTailHits(tail, thread)).toBe(false);
    expect(threadTailHits(tail, ringBox)).toBe(true);
    expect(threadTailClearance(tail, glyphs)).toBeGreaterThan(0);
  });

  test("a short thread card still sits below the first line inside the note", () => {
    const thread = composeScreen.thread;
    const note = composeScreen.note;
    const line = composeScreen.firstLine;
    if (!thread || !note || !line) throw new Error("missing compose boxes");
    const reply = { left: 193, top: thread.top, right: 255, bottom: thread.bottom };
    const ring = 5;
    const tip = placeComposeTip({
      ...composeScreen,
      cardWidth: 280,
      cardHeight: 22,
      heading: { left: 52, top: 137, right: 772, bottom: 170 },
      reply,
      ring,
    });
    const card = composeTipBox(tip);
    expect(note.right - note.left).toBe(720);
    expect(note.bottom - note.top).toBe(320);
    expect(thread.top).toBe(181);
    expect(line.top).toBe(256);
    expect(card.left).toBe(thread.left);
    expect(card.top).toBe(line.bottom);
    expect(card.bottom - card.top).toBe(22);
    expect(composeTipHits(tip, line)).toBe(false);
    expect(composeTipHits(tip, reply)).toBe(false);
    expect(composeTipHits(tip, thread)).toBe(false);
    expect(composeTipHits(tip, note)).toBe(true);
  });

  test("a thread card wider than the viewport stays outside the note", () => {
    const note = composeScreen.note;
    const reply = { left: 193, top: 181, right: 255, bottom: 225 };
    if (!note) throw new Error("missing note");
    const tip = placeComposeTip({
      ...composeScreen,
      cardWidth: 1200,
      cardHeight: 56,
      reply,
      ring: 5,
      heading: { left: 52, top: 137, right: 772, bottom: 170 },
    });
    const card = composeTipBox(tip);
    expect(composeTipHits(tip, reply)).toBe(false);
    expect(composeTipHits(tip, note)).toBe(false);
    expect(card.top).toBeGreaterThanOrEqual(note.bottom);
  });

  test("a tall thread card stays in the note below the first line and clear of When", () => {
    const thread = composeScreen.thread;
    const note = composeScreen.note;
    const line = composeScreen.firstLine;
    const when = composeScreen.when;
    if (!thread || !note || !line || !when) throw new Error("missing compose boxes");
    const tip = placeComposeTip({ ...composeScreen, cardHeight: 208, cardWidth: 352, ring: 5 });
    const card = composeTipBox(tip);
    expect(card.left).toBe(thread.left);
    expect(card.top).toBe(line.bottom);
    expect(composeTipHits(tip, note)).toBe(true);
    expect(composeTipHits(tip, line)).toBe(false);
    expect(composeTipHits(tip, when)).toBe(false);
    expect(composeTipHits(tip, composeScreen.sign)).toBe(false);
    expect(composeTipHits(tip, thread)).toBe(false);
  });

  test("a thread tip that would cover When does not sit in the title row", () => {
    const thread = composeScreen.thread;
    const heading = { left: 52, top: 137, right: 203, bottom: 170 };
    if (!thread) throw new Error("missing thread");
    const tip = placeComposeTip({ ...composeScreen, cardHeight: 420, cardWidth: 289, heading });
    const card = composeTipBox(tip);
    expect(card.top).toBeGreaterThanOrEqual(thread.bottom);
    expect(composeTipHits(tip, heading)).toBe(false);
  });

  test("the image tip sits on the add image row and clear of When", () => {
    const media = composeScreen.media;
    const when = composeScreen.when;
    const note = composeScreen.note;
    if (!media || !when || !note) throw new Error("missing compose boxes");
    const tip = placeComposeTip({ ...composeScreen, seat: "media", cardWidth: 352, cardHeight: 72 });
    const card = composeTipBox(tip);
    for (const rect of [note, composeScreen.queue, when, composeScreen.sign, composeScreen.thread, media]) {
      expect(composeTipHits(tip, rect)).toBe(false);
    }
    expect(card.left).toBe(when.right + 12);
    expect(card.top).toBeLessThan(media.bottom);
    expect(card.bottom).toBeGreaterThan(media.top);
    expect(card.top).toBeGreaterThanOrEqual(note.bottom + 8);
  });

  test("a short image tip sits against the add image ring", () => {
    const media = composeScreen.media;
    if (!media) throw new Error("missing media");
    const tip = placeComposeTip({ ...composeScreen, seat: "media", cardWidth: 280, cardHeight: 36 });
    const card = composeTipBox(tip);
    expect(card.left).toBe(media.right + 12);
    expect(composeTipHits(tip, media)).toBe(false);
    expect(composeTipHits(tip, composeScreen.when)).toBe(false);
    expect(composeTipHits(tip, composeScreen.note)).toBe(false);
  });
});
