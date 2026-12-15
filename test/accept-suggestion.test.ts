import { describe, expect, test } from "vitest";
import { profileId, suggestionId, suggesterId, unixSeconds } from "../src/domain/brand.ts";
import { acceptSuggestion, applyCommand } from "../src/domain/transitions.ts";
import type { ManualDraft, Suggestion } from "../src/domain/types.ts";
import { boardColumn } from "../web/src/board.ts";

const at = unixSeconds(1_700_000_100);

function suggestion(content: string): Suggestion {
  return {
    status: "suggestion",
    origin: "suggestion",
    id: suggestionId("sug_board"),
    profileId: profileId("desk"),
    suggesterId: suggesterId("desk"),
    draft: { type: "note", content, proposedFireAt: unixSeconds(1_700_000_000) },
    createdAt: unixSeconds(1_700_000_000),
    rationale: "because",
  };
}

function manual(content: string): ManualDraft {
  return {
    status: "draft",
    origin: "manual",
    id: suggestionId("sug_manual"),
    profileId: profileId("desk"),
    draft: { type: "note", content, proposedFireAt: unixSeconds(1_700_000_000) },
    createdAt: unixSeconds(1_700_000_000),
  };
}

describe("accept a suggestion onto the board", () => {
  test("a short idea becomes a Rough draft and a longer idea becomes Writing", () => {
    const short = applyCommand(suggestion("Sketch"), { type: "accept" }, at);
    expect(short).toMatchObject({ status: "draft", origin: "suggestion", id: suggestionId("sug_board") });
    expect(boardColumn(short)).toBe("rough");
    const long = applyCommand(suggestion("A writing note that is long enough to leave rough."), { type: "accept" }, at);
    expect(boardColumn(long)).toBe("writing");
  });

  test("accepting the same draft again leaves it there", () => {
    const once = acceptSuggestion(suggestion("Sketch"));
    expect(applyCommand(once, { type: "accept" }, at)).toEqual(once);
  });

  test("approving that draft makes it Ready and keeps the suggester", () => {
    const draft = acceptSuggestion(suggestion("A writing note that is long enough to leave rough."));
    const approved = applyCommand(draft, { type: "approve" }, at);
    expect(approved).toMatchObject({ status: "approved", origin: "suggestion", suggesterId: suggesterId("desk") });
    expect(boardColumn(approved)).toBe("ready");
  });

  test("a note you typed cannot be accepted", () => {
    expect(() => applyCommand(manual("Sketch"), { type: "accept" }, at)).toThrow(/cannot accept a draft/);
  });
});
