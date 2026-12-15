import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button, ConfirmSheet } from "@macro88/ui";
import { api, type Item } from "../api";
import { draftsOf } from "../drafts";
import { plainError } from "../errors";
import { weekExcerpt } from "../excerpt";
import { formatClock, formatQueueWhen, formatWhen, localZoneLabel, sameLocalDay, startOfWeek } from "../format";
import { usePendingSurface } from "../pending";
import { StatusMark } from "../status";
import { InlineError, LoadingBlock } from "../states";
import { notifyError, notifySuccess, notifyUndo } from "../toasts";
import { useHourHint } from "../hour-hint";
import { WhenField } from "../WhenField";
import "../theme/queue.css";

const weekOpen = 7;
const weekClose = 23;
const dayOpen = 8;
const dayClose = 21;
const clusterGapSeconds = 75 * 60;
/** Typefully-style posting slots shown as calm empty markers. */
const postingSlots = [12, 17] as const;

function clustersOf(items: Item[]): Item[][] {
  const sorted = [...items].sort((left, right) => (left.fireAt[0] ?? 0) - (right.fireAt[0] ?? 0));
  const groups: Item[][] = [];
  for (const item of sorted) {
    const at = item.fireAt[0] ?? 0;
    const current = groups.at(-1);
    const previous = current?.at(-1)?.fireAt[0] ?? 0;
    if (current && at - previous < clusterGapSeconds) current.push(item);
    else groups.push([item]);
  }
  return groups;
}

export function Calendar({ profileId }: { profileId: string; canSend?: boolean }) {
  const queryClient = useQueryClient();
  const items = useQuery({
    queryKey: ["items", profileId],
    queryFn: () => api<Item[]>(`/api/items?profileId=${profileId}`),
  });
  const hint = useHourHint(profileId);
  const [cursor, setCursor] = useState(() => startOfWeek(new Date()));
  const [mode, setMode] = useState<"week" | "day">("week");
  const [selected, setSelected] = useState<Item | null>(null);
  const [when, setWhen] = useState(() => Math.floor(Date.now() / 1000) + 3600);
  const [confirming, setConfirming] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  const detailRef = useRef<HTMLDivElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const confirmingRef = useRef(false);
  confirmingRef.current = confirming;
  const confirmWasOpen = useRef(false);
  useEffect(() => {
    if (confirming) {
      confirmWasOpen.current = true;
      return;
    }
    if (!confirmWasOpen.current) return;
    confirmWasOpen.current = false;
    discardRef.current?.focus();
  }, [confirming]);
  const surface = usePendingSurface(items.isPending && !items.data);
  const visible = (items.data ?? []).filter(
    (item) => !hidden.includes(item.id) && ["draft", "suggestion", "approved", "signed", "queued", "sent", "failed", "missed"].includes(item.status),
  );
  const days = mode === "week" ? Array.from({ length: 7 }, (_, index) => new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + index)) : [cursor];
  const canDiscard = selected?.status === "queued" || selected?.status === "signed";
  const canMove = selected?.status === "draft" || selected?.status === "approved";
  const pickItem = (item: Item) => {
    setSelected(item);
    const at = item.fireAt[0];
    if (typeof at === "number") setWhen(at);
  };
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const openHour = mode === "day" ? dayOpen : weekOpen;
  const closeHour = mode === "day" ? dayClose : weekClose;
  const span = closeHour - openHour;
  const nowFraction = (now.getHours() + now.getMinutes() / 60 - openHour) / span;

  const reschedule = useMutation({
    mutationFn: (args: { id: string; fireAt: number }) =>
      api(`/api/items/${args.id}/reschedule`, { method: "POST", body: JSON.stringify({ fireAt: args.fireAt }) }),
    onSuccess: () => {
      setSelected(null);
      void queryClient.invalidateQueries({ queryKey: ["items", profileId] });
    },
  });
  const discard = useMutation({
    mutationFn: () => api(`/api/items/${selected?.id}/discard`, { method: "POST", body: JSON.stringify({ reason: "reschedule" }) }),
    onSuccess: () => {
      setSelected(null);
      setConfirming(false);
      notifySuccess("Removed from the queue.");
      void queryClient.invalidateQueries({ queryKey: ["items", profileId] });
    },
    onError: (error) => notifyError(plainError(error).message),
  });
  const undoDiscard = (item: Item) => {
    setHidden((current) => [...current, item.id]);
    setSelected(null);
    notifyUndo(
      "Draft removed.",
      () => setHidden((current) => current.filter((id) => id !== item.id)),
      () => {
        void api(`/api/items/${item.id}/discard`, { method: "POST", body: JSON.stringify({ reason: "removed" }) })
          .then(() => queryClient.invalidateQueries({ queryKey: ["items", profileId] }))
          .catch((error) => {
            setHidden((current) => current.filter((id) => id !== item.id));
            notifyError(plainError(error).message);
          });
      },
    );
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || confirmingRef.current) return;
      setSelected(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useEffect(() => {
    const align = () => {
      if (mode !== "week") return;
      const board = boardRef.current;
      const today = board?.querySelector<HTMLElement>("[data-today='true']");
      if (!board || !today) return;
      const narrow = window.matchMedia("(max-width: 800px)").matches;
      if (!narrow) {
        today.scrollIntoView({ inline: "center", block: "nearest" });
        return;
      }
      const lane = board.querySelector(".lane.today");
      if (!lane) return;
      const delta = lane.getBoundingClientRect().left - board.getBoundingClientRect().left;
      board.scrollLeft += delta;
    };
    align();
    window.addEventListener("resize", align);
    return () => window.removeEventListener("resize", align);
  }, [mode, cursor]);

  const weekLabel = days[0]
    ? `Week of ${days[0].toLocaleDateString("en-GB", { month: "long", day: "numeric" })}`
    : "Week";
  const dayLabel = cursor.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
  const inView = visible.filter((item) => {
    const at = item.fireAt[0];
    return at !== undefined && days.some((day) => sameLocalDay(new Date(at * 1000), day));
  });
  const upcoming = [...inView].sort((left, right) => (left.fireAt[0] ?? 0) - (right.fireAt[0] ?? 0));
  const nowUnix = Math.floor(now.getTime() / 1000);
  const railUpcoming = upcoming.filter((item) => (item.fireAt[0] ?? 0) >= nowUnix).slice(0, 8);
  const drafts = draftsOf(items.data ?? [], profileId);
  const zone = localZoneLabel(now);
  const showNow = nowFraction > 0 && nowFraction < 1 && days.some((day) => sameLocalDay(day, now));
  const goToday = () => {
    const today = new Date();
    setCursor(mode === "week" ? startOfWeek(today) : today);
  };
  const slotOpen = (dayItems: Item[], hour: number) =>
    !dayItems.some((item) => {
      const at = item.fireAt[0];
      if (at === undefined) return false;
      const date = new Date(at * 1000);
      return Math.abs(date.getHours() * 60 + date.getMinutes() - hour * 60) < 45;
    });

  return (
    <section data-testid="calendar" aria-label="Queue">
      <div className="page-head compact queue-plan-head">
        <div className="queue-identity">
          <h1 id="section-title" className="queue-title" tabIndex={-1}>
            Queue
          </h1>
          <p className="queue-range">{mode === "week" ? weekLabel : dayLabel}</p>
        </div>
        <div className="toolbar queue-plan-toolbar">
          <div className="queue-view" role="group" aria-label="View">
            <button type="button" aria-pressed={mode === "week"} data-testid="view-week" onClick={() => { setMode("week"); setCursor(startOfWeek(cursor)); }}>
              Week
            </button>
            <button type="button" aria-pressed={mode === "day"} data-testid="view-day" onClick={() => { setMode("day"); setCursor(new Date()); }}>
              Day
            </button>
          </div>
          <div className="queue-move" role="group" aria-label="Change the range">
            <button type="button" data-testid="prev" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - (mode === "week" ? 7 : 1)))}>
              Previous
            </button>
            <button type="button" data-testid="queue-today" onClick={goToday}>
              Today
            </button>
            <button type="button" data-testid="next" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + (mode === "week" ? 7 : 1)))}>
              Next
            </button>
          </div>
          <span className="queue-zone" data-testid="queue-zone">
            {zone}
          </span>
        </div>
      </div>
      {items.isPending && !items.data && !surface.loading ? <p className="sr">Loading the queue</p> : null}
      <LoadingBlock pending={surface.loading} label="Loading queue…" />
      {items.isError ? <InlineError error={items.error} fallback="The queue could not be loaded. Try again." /> : null}
      {surface.ready && !items.isError && visible.length === 0 ? (
        <p className="sr" data-testid="empty">
          No notes in the queue.
        </p>
      ) : null}
      {surface.ready ? (
        <div className="queue-plan">
          <div className="queue-plan-main">
            {mode === "week" ? (
              <>
                <div
                  className="week-scroll"
                  ref={boardRef}
                  data-testid="week-grid"
                  tabIndex={0}
                  aria-label="Week"
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    const day = boardRef.current?.querySelector<HTMLElement>(".day-head");
                    if (!boardRef.current || !day) return;
                    event.preventDefault();
                    const step = day.getBoundingClientRect().width;
                    boardRef.current.scrollBy({ left: event.key === "ArrowRight" ? step : -step });
                  }}
                >
                  <div className="week-board" style={{ "--hours": String(span) } as CSSProperties}>
                    <div className="day-heads">
                      {days.map((day) => (
                        <div key={day.toISOString()} className={`day-head${sameLocalDay(day, now) ? " today" : ""}`} data-today={sameLocalDay(day, now) ? "true" : undefined}>
                          <p className="day-name">
                            {day.toLocaleDateString("en-GB", { weekday: "short" })}
                          </p>
                          <p className={`day-num${sameLocalDay(day, now) ? " is-today" : ""}`}>{day.getDate()}</p>
                        </div>
                      ))}
                    </div>
                    <div className="week-lanes">
                      {showNow ? (
                        <div className="week-now" style={{ top: `${nowFraction * 100}%` }} aria-label={`Now, ${formatWhen(now)}`}>
                          <span className="sr">Now, {formatWhen(now)}</span>
                        </div>
                      ) : null}
                      {days.map((day) => {
                        const dayItems = visible.filter((item) => item.fireAt[0] && sameLocalDay(new Date(item.fireAt[0] * 1000), day));
                        return (
                          <div key={day.toISOString()} className={`lane${sameLocalDay(day, now) ? " today" : ""}`}>
                            {postingSlots.map((hour) => {
                              if (hour < openHour || hour > closeHour || !slotOpen(dayItems, hour)) return null;
                              const top = `${((hour - openHour) / span) * 100}%`;
                              return (
                                <div
                                  key={`${day.toISOString()}-${hour}`}
                                  className="empty-slot"
                                  data-testid="empty-slot"
                                  style={{ top }}
                                  aria-hidden="true"
                                >
                                  <span>{String(hour).padStart(2, "0")}:00</span>
                                </div>
                              );
                            })}
                            {clustersOf(dayItems).map((group) => {
                              const first = group[0];
                              if (!first?.fireAt[0]) return null;
                              const date = new Date(first.fireAt[0] * 1000);
                              const fraction = (date.getHours() + date.getMinutes() / 60 - openHour) / span;
                              const top = `${Math.min(Math.max(fraction, 0), 0.92) * 100}%`;
                              if (group.length === 1) {
                                return <WeekCard key={first.id} item={first} top={top} onSelect={() => pickItem(first)} />;
                              }
                              return (
                                <div key={first.id} className="wevt-stack" style={{ top }} data-testid="week-stack">
                                  <p>{group.length} notes</p>
                                  <time dateTime={new Date(first.fireAt[0] * 1000).toISOString()}>{formatClock(first.fireAt[0])}</time>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <div className="week-overflow">
                  {days.map((day) => {
                    const dayItems = visible.filter((item) => item.fireAt[0] && sameLocalDay(new Date(item.fireAt[0] * 1000), day));
                    const crowded = clustersOf(dayItems).filter((group) => group.length > 1).flat();
                    if (crowded.length === 0) return null;
                    const label = day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
                    return (
                      <section key={day.toISOString()} aria-label={`${crowded.length} notes on ${label}`}>
                        <h2>
                          {crowded.length} notes, {label}
                        </h2>
                        {crowded.map((item) => (
                          <button key={item.id} type="button" className="overflow-row" data-testid="calendar-item" onClick={() => pickItem(item)}>
                            <time dateTime={new Date((item.fireAt[0] ?? 0) * 1000).toISOString()}>{formatClock(item.fireAt[0] ?? 0)}</time>
                            <p>{item.preview}</p>
                          </button>
                        ))}
                      </section>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="timetable" data-testid="day-grid" ref={boardRef}>
                <div className="hours">
                  {Array.from({ length: span }, (_, index) => {
                    const hour = openHour + index;
                    const minutesNow = now.getHours() * 60 + now.getMinutes();
                    const showNowLine = sameLocalDay(cursor, now) && now.getHours() === hour;
                    const nearLabel = sameLocalDay(cursor, now) && Math.abs(hour * 60 - minutesNow) <= 20;
                    const dayItems = visible.filter((item) => {
                      if (!item.fireAt[0]) return false;
                      return sameLocalDay(new Date(item.fireAt[0] * 1000), cursor);
                    });
                    const showEmpty = (hour === 12 || hour === 17) && slotOpen(dayItems, hour);
                    return (
                      <div key={hour} className="hour" data-today={nearLabel ? "true" : undefined}>
                        <p className={`hour-label${nearLabel ? " is-now" : ""}`}>{`${String(hour).padStart(2, "0")}:00`}</p>
                        <div className="hour-lane">
                          {showNowLine ? (
                            <div className="now-line" style={{ top: (now.getMinutes() / 60) * 48 }} aria-label={`Now, ${formatWhen(now)}`}>
                              <span>
                                {String(now.getHours()).padStart(2, "0")}:{String(now.getMinutes()).padStart(2, "0")}
                              </span>
                            </div>
                          ) : null}
                          {showEmpty ? (
                            <div className="empty-slot empty-slot-day" data-testid="empty-slot" aria-hidden="true">
                              <span>{String(hour).padStart(2, "0")}:00</span>
                            </div>
                          ) : null}
                          {visible
                            .filter((item) => {
                              if (!item.fireAt[0]) return false;
                              const date = new Date(item.fireAt[0] * 1000);
                              return sameLocalDay(date, cursor) && date.getHours() === hour;
                            })
                            .map((item) => {
                              const date = new Date((item.fireAt[0] ?? 0) * 1000);
                              const track = 48;
                              const at = (date.getMinutes() / 60) * track;
                              const line = showNowLine ? (now.getMinutes() / 60) * track : -1;
                              const marginTop = line >= 0 && at <= line ? line + 10 : at;
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  className="slot-item"
                                  data-testid="calendar-item"
                                  style={{ marginTop }}
                                  onClick={() => pickItem(item)}
                                >
                                  <time>{formatClock(item.fireAt[0] ?? 0)}</time>
                                  <p className="note-md">{item.preview}</p>
                                </button>
                              );
                            })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {selected && !confirming ? (
              <div ref={detailRef} data-testid="calendar-detail" className="detail-note">
                <p>
                  <StatusMark status={selected.status} /> {selected.fireAt[0] ? formatQueueWhen(selected.fireAt[0], now) : ""}
                </p>
                <p className="note-md">{selected.preview}</p>
                {!canMove && hint ? (
                  <p className="hint hour-hint" data-testid="hour-hint">
                    {hint}
                  </p>
                ) : null}
                {canDiscard ? (
                  <div>
                    {selected.status === "signed" ? (
                      <p data-testid="frozen-note">This event is signed, so the time is frozen. Discard it and sign again to choose a new time.</p>
                    ) : null}
                    <Button ref={discardRef} type="button" variant="outline" data-testid="discard" onClick={() => setConfirming(true)}>
                      Discard
                    </Button>
                  </div>
                ) : null}
                {canMove ? (
                  <div className="actions">
                    <WhenField value={when} onChange={setWhen} testId="reschedule" hint={hint} />
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="save-time"
                      disabled={!selected || reschedule.isPending}
                      onClick={() => {
                        if (!selected) return;
                        reschedule.mutate({ id: selected.id, fireAt: when });
                      }}
                    >
                      Move time
                    </Button>
                    {selected?.status === "approved" ? (
                      <Button type="button" variant="ghost" data-testid="remove-draft" onClick={() => undoDiscard(selected)}>
                        Remove
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {reschedule.error || discard.error ? <InlineError error={reschedule.error ?? discard.error} /> : null}
              </div>
            ) : null}
          </div>
          <aside className="queue-plan-rail" aria-label="Drafts and upcoming">
            <section className="queue-rail-block" aria-labelledby="queue-drafts-heading">
              <h2 id="queue-drafts-heading">Drafts</h2>
              {drafts.length === 0 ? <p className="queue-rail-empty">No saved drafts.</p> : null}
              {drafts.map((row) => (
                <div key={row.id} className="queue-rail-row" data-testid="queue-draft-row">
                  <p className="queue-rail-preview">{row.preview || "Empty draft"}</p>
                  {row.fireAt ? (
                    <time dateTime={new Date(row.fireAt * 1000).toISOString()}>{formatQueueWhen(row.fireAt, now)}</time>
                  ) : null}
                </div>
              ))}
            </section>
            <section className="queue-rail-block" aria-labelledby="queue-upcoming-heading">
              <h2 id="queue-upcoming-heading">Upcoming</h2>
              {railUpcoming.length === 0 ? <p className="queue-rail-empty">No notes this week.</p> : null}
              {railUpcoming.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`queue-rail-row${selected?.id === item.id ? " is-current" : ""}`}
                  data-testid="queue-upcoming-row"
                  onClick={() => pickItem(item)}
                >
                  <p className="queue-rail-preview">{item.preview}</p>
                  <time dateTime={new Date((item.fireAt[0] ?? 0) * 1000).toISOString()}>
                    {item.fireAt[0] ? formatQueueWhen(item.fireAt[0], now) : ""}
                  </time>
                </button>
              ))}
            </section>
          </aside>
        </div>
      ) : null}
      <ConfirmSheet
        open={confirming && canDiscard}
        onOpenChange={(open) => {
          setConfirming(open);
          if (!open) window.setTimeout(() => discardRef.current?.focus(), 0);
        }}
        title="Discard this item from the queue?"
        description="This takes it off the queue. Sign a new note if you still want it sent."
        confirmLabel="Discard"
        cancelLabel="Keep"
        destructive
        onConfirm={() => discard.mutate()}
      />
    </section>
  );
}

function WeekCard({ item, top, onSelect }: { item: Item; top: string; onSelect: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [tall, setTall] = useState(false);
  const excerpt = weekExcerpt(item.preview);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue("--touch-min").trim();
      const value = Number.parseFloat(raw);
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const minimum = raw.endsWith("rem") ? value * root : value;
      setTall(node.getBoundingClientRect().height >= (Number.isFinite(minimum) ? minimum : 44));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <button ref={ref} type="button" className="wevt" data-testid="calendar-item" style={{ top }} onClick={onSelect}>
      <div className="wevt-fit">
        <div className="meta">
          <time>{formatClock(item.fireAt[0] ?? 0)}</time>
        </div>
        <p className="note-sm">{item.preview}</p>
        {excerpt && tall ? <p className="wevt-excerpt literata-preview">{excerpt}</p> : null}
      </div>
    </button>
  );
}
