export const ROUGH_BODY_LIMIT = 40;

export const BOARD_COLUMNS = [
  { id: "rough", label: "Rough ideas", empty: "Short ideas from bots and people. A line is enough." },
  { id: "writing", label: "Writing", empty: "Drafts in progress. Drag one to Ready when it can be scheduled." },
  { id: "ready", label: "Ready", empty: "Approved notes, waiting to be signed." },
] as const;

export type BoardColumnId = (typeof BOARD_COLUMNS)[number]["id"];

export type BoardDraft = {
  content?: string;
  segments?: readonly { content?: string }[];
};

export type BoardItem = {
  status: string;
  draft?: BoardDraft;
};

export function isBoardColumn(value: string | null | undefined): value is BoardColumnId {
  return BOARD_COLUMNS.some((column) => column.id === value);
}

export function draftBody(draft: BoardDraft | undefined): string {
  if (!draft) return "";
  if (draft.segments && draft.segments.length > 0) {
    return draft.segments.map((segment) => segment.content ?? "").join("");
  }
  return draft.content ?? "";
}

export function boardColumn(item: BoardItem): BoardColumnId | null {
  if (item.status === "approved") return "ready";
  if (item.status !== "draft") return null;
  return draftBody(item.draft).trim().length < ROUGH_BODY_LIMIT ? "rough" : "writing";
}

export function boardMove(from: BoardColumnId, to: BoardColumnId): "approve" | null {
  if (from === "writing" && to === "ready") return "approve";
  return null;
}

export function boardTargets(from: BoardColumnId): BoardColumnId[] {
  return BOARD_COLUMNS.map((column) => column.id).filter((id) => boardMove(from, id) === "approve");
}

export function boardHold(from: BoardColumnId, to: BoardColumnId): string | null {
  if (from === to || boardMove(from, to) === "approve") return null;
  if (from === "writing" && to === "rough") return "Rough ideas are short notes. This one stays in Writing.";
  return "That column does not take this note.";
}

export function boardCue(from: BoardColumnId, to: BoardColumnId, pointing: boolean): string | null {
  if (from === to) return null;
  if (boardMove(from, to) === "approve") return "Drop to approve";
  if (!pointing) return null;
  return boardHold(from, to);
}
