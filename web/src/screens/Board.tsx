import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Button } from "@macro88/ui";
import { api, type Item, type Profile } from "../api";
import { boardColumn, boardCue, boardHold, boardMove, boardTargets, BOARD_COLUMNS, isBoardColumn, type BoardColumnId } from "../board";
import { plainError } from "../errors";
import { formatQueueWhen } from "../format";
import { usePendingSurface } from "../pending";
import { InlineError, LoadingBlock } from "../states";
import "../theme/board.css";

const HOUR = 60 * 60;

function cardLabel(item: Item): string {
  const text = item.preview.trim();
  return text || "Untitled";
}

function byTime(left: Item, right: Item): number {
  const a = left.fireAt[0] ?? 0;
  const b = right.fireAt[0] ?? 0;
  if (a !== b) return a - b;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function scrollParent(start: Element | null): HTMLElement {
  let node = start?.parentElement ?? null;
  while (node && node !== document.documentElement) {
    const style = getComputedStyle(node);
    if ((style.overflowY === "auto" || style.overflowY === "scroll") && node.scrollHeight > node.clientHeight + 1) return node;
    node = node.parentElement;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : document.documentElement;
}

function columnUnder(event: { clientX: number; clientY: number }): BoardColumnId | null {
  const stack = document.elementsFromPoint(event.clientX, event.clientY);
  for (const node of stack) {
    if (!(node instanceof Element)) continue;
    const value = node.closest("[data-column-id]")?.getAttribute("data-column-id");
    if (isBoardColumn(value)) return value;
  }
  return null;
}

export function Board({ profile, onCompose }: { profile: Profile; onCompose: (id: string) => void }) {
  const queryClient = useQueryClient();
  const ideaId = useId();
  const hintId = useId();
  const items = useQuery({
    queryKey: ["items", profile.id],
    queryFn: () => api<Item[]>(`/api/items?profileId=${profile.id}`),
  });
  const surface = usePendingSurface(items.isPending && !items.data);
  const itemsRef = useRef<Item[]>([]);
  const dragRef = useRef<{ id: string; pointerId: number } | null>(null);
  const overRef = useRef<BoardColumnId | null>(null);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  const shiftRef = useRef({ x: 0, y: 0 });
  const cardRef = useRef<HTMLElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const listenRef = useRef<(() => void) | null>(null);
  const addingRef = useRef(false);
  const draggedGesture = useRef(false);
  const pendingRef = useRef(new Set<string>());
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<BoardColumnId | null>(null);
  const [pending, setPending] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [live, setLive] = useState("");
  const [fault, setFault] = useState<unknown>(null);
  const [movedId, setMovedId] = useState<string | null>(null);
  const rows = (items.data ?? []).filter((item) => item.profileId === profile.id);
  itemsRef.current = rows;
  const dragged = rows.find((item) => item.id === dragId) ?? null;
  const fromId = dragged ? boardColumn(dragged) : null;

  const paintShift = () => {
    const card = cardRef.current;
    if (!card) return;
    card.style.translate = `${shiftRef.current.x}px ${shiftRef.current.y}px`;
    card.style.pointerEvents = "none";
  };

  const stopPointer = () => {
    listenRef.current?.();
    listenRef.current = null;
  };

  const clearDrag = () => {
    stopPointer();
    const card = cardRef.current;
    if (card) {
      card.style.translate = "";
      card.style.pointerEvents = "";
    }
    cardRef.current = null;
    originRef.current = null;
    shiftRef.current = { x: 0, y: 0 };
    pointerRef.current = null;
    dragRef.current = null;
    setDragId(null);
    setOver(null);
    overRef.current = null;
    document.documentElement.removeAttribute("data-board-drag");
  };

  useLayoutEffect(() => {
    if (!dragId) return;
    paintShift();
  }, [dragId, over]);

  useEffect(() => {
    return () => {
      listenRef.current?.();
      document.documentElement.removeAttribute("data-board-drag");
    };
  }, []);

  useEffect(() => {
    if (!dragId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      clearDrag();
      setLive("Move cancelled.");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dragId]);

  useEffect(() => {
    if (!dragId) return;
    let frame = 0;
    const tick = () => {
      const point = pointerRef.current;
      const scroller = scrollParent(document.querySelector("[data-testid=board]"));
      if (point) {
        const viewport = scroller === document.documentElement || scroller === document.body;
        const rect = viewport ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
        const zone = 64;
        let delta = 0;
        if (point.y > rect.bottom - zone) delta = 16;
        else if (point.y < rect.top + zone) delta = -16;
        if (delta !== 0) {
          const before = scroller.scrollTop;
          scroller.scrollTop += delta;
          const moved = scroller.scrollTop - before;
          if (moved !== 0) {
            shiftRef.current = { x: shiftRef.current.x, y: shiftRef.current.y + moved };
            const card = cardRef.current;
            if (card) card.style.translate = `${shiftRef.current.x}px ${shiftRef.current.y}px`;
          }
          const next = columnUnder({ clientX: point.x, clientY: point.y });
          if (overRef.current !== next) {
            overRef.current = next;
            setOver(next);
          }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [dragId]);

  useEffect(() => {
    if (!movedId) return;
    const card = document.querySelector<HTMLElement>(`[data-testid="board"] [data-item-id="${CSS.escape(movedId)}"]`);
    if (card?.dataset.column !== "ready") return;
    card.focus();
    setMovedId(null);
  }, [movedId, items.data]);

  const approve = async (id: string) => {
    if (pendingRef.current.has(id)) return;
    pendingRef.current.add(id);
    setPending([...pendingRef.current]);
    setFault(null);
    try {
      await api(`/api/items/${id}/approve`, { method: "POST", body: "{}" });
      setMovedId(id);
      setLive("Moved to Ready.");
      await queryClient.invalidateQueries({ queryKey: ["items"] });
    } catch (error) {
      setFault(error);
      setLive(plainError(error).message);
    } finally {
      pendingRef.current.delete(id);
      setPending([...pendingRef.current]);
    }
  };

  const finish = (event: PointerEvent, commit: boolean) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const target = commit ? (columnUnder(event) ?? overRef.current) : null;
    const item = itemsRef.current.find((row) => row.id === current.id);
    const from = item ? boardColumn(item) : null;
    const id = current.id;
    clearDrag();
    if (!commit) {
      setLive("Move cancelled.");
      return;
    }
    if (from && target && boardMove(from, target) === "approve") {
      void approve(id);
      return;
    }
    if (from && target) {
      const held = boardHold(from, target);
      if (held) setLive(held);
      return;
    }
    setLive("Move cancelled.");
  };

  const beginDrag = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0 || pendingRef.current.has(id) || dragRef.current) return;
    const card = event.currentTarget.closest<HTMLElement>("[data-testid='board-card']");
    if (!card) return;
    event.preventDefault();
    card.style.pointerEvents = "none";
    draggedGesture.current = false;
    originRef.current = { x: event.clientX, y: event.clientY };
    shiftRef.current = { x: 0, y: 0 };
    cardRef.current = card;
    pointerRef.current = { x: event.clientX, y: event.clientY };
    dragRef.current = { id, pointerId: event.pointerId };
    setDragId(id);
    setOver(null);
    overRef.current = null;
    document.documentElement.dataset.boardDrag = "1";
    const move = (pointer: PointerEvent) => {
      const current = dragRef.current;
      const origin = originRef.current;
      if (!current || !origin || current.pointerId !== pointer.pointerId) return;
      pointerRef.current = { x: pointer.clientX, y: pointer.clientY };
      const dx = pointer.clientX - origin.x;
      const dy = pointer.clientY - origin.y;
      if (Math.hypot(dx, dy) > 4) draggedGesture.current = true;
      shiftRef.current = { x: dx, y: dy };
      paintShift();
      const next = columnUnder(pointer);
      if (overRef.current !== next) {
        overRef.current = next;
        setOver(next);
      }
    };
    const up = (pointer: PointerEvent) => finish(pointer, true);
    const cancel = (pointer: PointerEvent) => finish(pointer, false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    listenRef.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  };

  const addIdea = async (form: HTMLFormElement) => {
    if (addingRef.current) return;
    const text = String(new FormData(form).get("content") ?? "").trim();
    if (!text) return;
    addingRef.current = true;
    setAdding(true);
    setFault(null);
    try {
      await api("/api/drafts", {
        method: "POST",
        body: JSON.stringify({
          profileId: profile.id,
          draft: { type: "note", content: text, proposedFireAt: Math.floor(Date.now() / 1000) + HOUR },
        }),
      });
      const lane = boardColumn({ status: "draft", draft: { content: text } });
      setLive(lane === "writing" ? "Added to Writing." : "Added to Rough ideas.");
      form.reset();
      await queryClient.invalidateQueries({ queryKey: ["items"] });
      form.querySelector("input")?.focus();
    } catch (error) {
      setFault(error);
      setLive(plainError(error).message);
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  };

  const lanes = BOARD_COLUMNS.map((column) => ({
    ...column,
    cards: rows.filter((item) => boardColumn(item) === column.id).sort(byTime),
  }));

  return (
    <section data-testid="board" aria-label="Board">
      <div className="page-head compact">
        <div className="board-identity">
          <p className="board-kicker">Unsigned notes</p>
          <h1 id="section-title" className="board-title" tabIndex={-1}>
            Board
          </h1>
        </div>
      </div>
      <p className={fault ? "sr" : "board-live"} role="status" data-testid="board-status">
        {live}
      </p>
      {items.isPending && !items.data && !surface.loading ? <p className="sr">Loading the board</p> : null}
      <LoadingBlock pending={surface.loading} label="Loading the board" />
      {items.isError ? <InlineError error={items.error} fallback="The board could not be loaded. Try again." /> : null}
      {fault ? <InlineError error={fault} /> : null}
      {surface.ready && !items.isError ? (
        <div className="board-frame">
          <div className="board-columns">
            {lanes.map((column) => {
              const target = fromId !== null && boardTargets(fromId).includes(column.id);
              const pointing = over === column.id;
              const cue = fromId ? boardCue(fromId, column.id, pointing) : null;
              const classes = ["board-column", target ? "is-target" : "", pointing && target ? "is-over" : "", pointing && fromId && fromId !== column.id && !target ? "is-refuse" : ""];
              return (
                <section
                  key={column.id}
                  className={classes.filter(Boolean).join(" ")}
                  aria-label={column.label}
                  data-testid={`column-${column.id}`}
                  data-column-id={column.id}
                >
                  <h2>
                    {column.label}
                    <span className="board-count">{column.cards.length}</span>
                  </h2>
                  {column.id === "rough" ? (
                    <form
                      className="board-add"
                      onSubmit={(event: FormEvent<HTMLFormElement>) => {
                        event.preventDefault();
                        void addIdea(event.currentTarget);
                      }}
                    >
                      <label htmlFor={ideaId}>New idea</label>
                      <div className="board-add-row">
                        <input id={ideaId} name="content" type="text" data-testid="new-idea" autoComplete="off" required aria-describedby={hintId} />
                        <Button type="submit" variant="outline" size="sm" data-testid="add-idea" disabled={adding}>
                          Add
                        </Button>
                      </div>
                      <p className="board-hint" id={hintId}>
                        A longer note goes to Writing. The time is one hour ahead.
                      </p>
                    </form>
                  ) : null}
                  {cue ? <p className="board-drop">{cue}</p> : null}
                  {column.cards.length === 0 && !cue ? (
                    <p className="board-empty" data-testid={`empty-${column.id}`}>
                      {column.empty}
                    </p>
                  ) : null}
                  <ul className="board-list">
                    {column.cards.map((item) => {
                      const label = cardLabel(item);
                      const stamp = item.fireAt[0];
                      const canDrag = boardTargets(column.id).length > 0;
                      const canEdit = column.id === "rough" || column.id === "writing";
                      const dragging = dragId === item.id;
                      return (
                        <li key={item.id}>
                          <article
                            className={dragging ? "board-card is-dragging" : "board-card"}
                            data-testid="board-card"
                            data-column={column.id}
                            data-item-id={item.id}
                            tabIndex={-1}
                          >
                            <header className="board-card-meta">
                              {canDrag ? (
                                <button
                                  type="button"
                                  className="board-handle"
                                  data-testid="board-drag"
                                  tabIndex={-1}
                                  aria-label={`Drag ${label} to Ready`}
                                  onPointerDown={(event) => beginDrag(event, item.id)}
                                  onClick={(event) => {
                                    if (draggedGesture.current) {
                                      draggedGesture.current = false;
                                      return;
                                    }
                                    if (event.detail !== 0) return;
                                    void approve(item.id);
                                  }}
                                >
                                  <span className="board-grip" aria-hidden="true" />
                                  Drag
                                </button>
                              ) : null}
                              {typeof stamp === "number" && stamp > 0 ? <time>{formatQueueWhen(stamp)}</time> : null}
                            </header>
                            <p>{label}</p>
                            {canDrag || canEdit ? (
                              <footer>
                                {canEdit ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-testid="open-compose"
                                    aria-label={`Edit ${label} in Compose`}
                                    onClick={() => onCompose(item.id)}
                                  >
                                    Edit in Compose
                                  </Button>
                                ) : null}
                                {canDrag ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-testid="move-ready"
                                    disabled={pending.includes(item.id)}
                                    aria-label={`Move ${label} to Ready`}
                                    onClick={() => void approve(item.id)}
                                  >
                                    Move to Ready
                                  </Button>
                                ) : null}
                              </footer>
                            ) : null}
                          </article>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}
