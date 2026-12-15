import { describe, expect, test } from "vitest";
import { composeSchema } from "../src/http/schema.ts";
import { humanError, visibleDetail } from "../web/src/humanError.ts";

function composeFailure(body: unknown): Error {
  try {
    composeSchema.parse(body);
  } catch (error) {
    if (error instanceof Error) return new Error(error.message);
  }
  throw new Error("expected the draft to fail validation");
}

const later = 4_000_000_000;

describe("humanError", () => {
  test("an empty note is one sentence and the validation dump stays out of the result", () => {
    const dumped = composeFailure({
      profileId: "desk",
      draft: { type: "note", content: "   ", proposedFireAt: later },
    });
    const human = humanError(dumped);
    expect(human.sentence).toBe("Add some text before you schedule.");
    expect(human.field).toBe("content");
    expect(human.detail).toBeUndefined();
    expect(human.sentence).not.toContain("too_small");
    expect(visibleDetail(human, true)).toBeUndefined();
    expect(visibleDetail(human, false)).toBeUndefined();
  });

  test("a blank thread part asks for text, and a one-part thread asks for another part", () => {
    const blankPart = composeFailure({
      profileId: "desk",
      draft: {
        type: "thread",
        segments: [
          { content: "Hello", proposedFireAt: later },
          { content: " ", proposedFireAt: later },
        ],
      },
    });
    expect(humanError(blankPart).sentence).toBe("Add some text before you schedule.");

    const emptySingle = composeFailure({
      profileId: "desk",
      draft: { type: "thread", segments: [{ content: "", proposedFireAt: later }] },
    });
    expect(humanError(emptySingle).sentence).toBe("Add some text before you schedule.");

    const onePart = composeFailure({
      profileId: "desk",
      draft: { type: "thread", segments: [{ content: "Hello", proposedFireAt: later }] },
    });
    const human = humanError(onePart);
    expect(human.sentence).toBe("Add at least two parts before you schedule a thread.");
    expect(human.field).toBe("content");
    expect(human.detail).toBeUndefined();
  });

  test("a bad time and a bad reply target each get their own sentence", () => {
    const time = humanError(
      composeFailure({
        profileId: "desk",
        draft: { type: "note", content: "Hello", proposedFireAt: -1 },
      }),
    );
    expect(time.sentence).toBe("Choose a time before you schedule.");
    expect(time.field).toBe("when");
    expect(time.detail).toBeUndefined();

    const reply = humanError(
      composeFailure({
        profileId: "desk",
        draft: {
          type: "reply",
          content: "Hello",
          proposedFireAt: later,
          target: { eventId: "zz", pubkey: "zz", rootId: "zz" },
        },
      }),
    );
    expect(reply.sentence).toBe("Choose the note you are replying to.");
    expect(reply.field).toBe("none");
    expect(reply.sentence).not.toContain("pattern");
  });

  test("a validation failure that is not the note still hides the dump", () => {
    const human = humanError(
      composeFailure({
        profileId: "",
        draft: { type: "note", content: "Hello", proposedFireAt: later },
      }),
    );
    expect(human.sentence).toBe("Check the note, then try again.");
    expect(human.detail).toBeUndefined();
    expect(JSON.stringify(human)).not.toContain("too_small");
  });

  test("a bare validator line about a short string still asks for text", () => {
    const human = humanError(new Error("Too small: expected string to have >=1 characters"));
    expect(human.sentence).toBe("Add some text before you schedule.");
    expect(human.field).toBe("content");
    expect(human.detail).toBeUndefined();
    expect(visibleDetail(human, true)).toBeUndefined();
  });

  test("signer and save failures keep their existing sentence, and only a debug view can show a non-validation detail", () => {
    const past = humanError(new Error("refusing to sign a created_at in the past"));
    expect(past.sentence).toBe("Choose a future date and time.");
    expect(past.field).toBe("when");
    expect(visibleDetail(past, true)).toBeUndefined();

    const exploded = humanError(new Error("database exploded"));
    expect(exploded.sentence).toBe("That change could not be saved. Try again.");
    expect(exploded.detail).toBe("database exploded");
    expect(visibleDetail(exploded, false)).toBeUndefined();
    expect(visibleDetail(exploded, true)).toBe("database exploded");
  });
});
