import { useLayoutEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@macro88/ui";
import { formatWhen, localZoneLabel } from "./format";
import { bestTimeUnix, browseQueueUnix, nextSlotUnix, parseNaturalWhen } from "./parseWhen";

type Parts = { day: string; month: string; year: string; hour: string; minute: string };

const partFields: Array<[keyof Parts, string, string]> = [
  ["day", "Day", "time-day"],
  ["month", "Month", "time-month"],
  ["year", "Year", "time-year"],
  ["hour", "Hour", "time-hour"],
  ["minute", "Minute", "time-minute"],
];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function partsFrom(unix: number): Parts {
  const date = new Date(unix * 1000);
  return {
    day: pad(date.getDate()),
    month: pad(date.getMonth() + 1),
    year: String(date.getFullYear()),
    hour: pad(date.getHours()),
    minute: pad(date.getMinutes()),
  };
}

function unixFromParts(parts: Parts, fallback: number): number | null {
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  if (![year, month, day, hour, minute].every((part) => Number.isFinite(part))) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const next = new Date(fallback * 1000);
  next.setFullYear(year, month - 1, day);
  next.setHours(hour, minute, 0, 0);
  if (next.getFullYear() !== year || next.getMonth() !== month - 1 || next.getDate() !== day) return null;
  return Math.floor(next.getTime() / 1000);
}

function monthLabel(year: number, monthIndex: number): string {
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" }).format(new Date(year, monthIndex, 1));
}

function monthCells(year: number, monthIndex: number): Array<{ day: number | null; key: string }> {
  const first = new Date(year, monthIndex, 1);
  const startPad = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells: Array<{ day: number | null; key: string }> = [];
  for (let i = 0; i < startPad; i += 1) cells.push({ day: null, key: `pad-${i}` });
  for (let day = 1; day <= daysInMonth; day += 1) cells.push({ day, key: `d-${day}` });
  while (cells.length % 7 !== 0) cells.push({ day: null, key: `tail-${cells.length}` });
  return cells;
}

function withOpenZeros(text: string) {
  return text.split(/(\d+)/).map((chunk, index) =>
    /^\d+$/.test(chunk) ? (
      <span key={`${index}-${chunk}`} className="schedule-figures">
        {chunk}
      </span>
    ) : (
      chunk
    ),
  );
}

function Chevron({ direction }: { direction: "prev" | "next" }) {
  const path = direction === "prev" ? "M10 3 5 8l5 5" : "M6 3l5 5-5 5";
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function WhenField({
  value,
  onChange,
  testId = "schedule",
  invalid = false,
  hint = null,
}: {
  value: number;
  onChange: (unix: number) => void;
  testId?: string;
  invalid?: boolean;
  hint?: string | null;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [parts, setParts] = useState<Parts>(() => partsFrom(value));
  const [natural, setNatural] = useState("");
  const [naturalError, setNaturalError] = useState<string | null>(null);
  const [partsError, setPartsError] = useState<string | null>(null);
  const [viewYear, setViewYear] = useState(() => new Date(value * 1000).getFullYear());
  const [viewMonth, setViewMonth] = useState(() => new Date(value * 1000).getMonth());

  const syncFromUnix = (unix: number) => {
    const next = partsFrom(unix);
    setParts(next);
    setViewYear(Number(next.year));
    setViewMonth(Number(next.month) - 1);
    setNatural("");
    setNaturalError(null);
    setPartsError(null);
  };

  useLayoutEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-testid=time-day]")?.focus();
    const onClose = () => setOpen(false);
    dialog.addEventListener("close", onClose);
    return () => {
      dialog.removeEventListener("close", onClose);
      if (dialog.open) dialog.close();
      buttonRef.current?.focus();
    };
  }, [open]);

  const close = () => {
    dialogRef.current?.close();
    setOpen(false);
  };

  const apply = () => {
    const next = unixFromParts(parts, value);
    if (next == null) {
      setPartsError("Use a real date and time.");
      return;
    }
    onChange(next);
    close();
  };

  const adoptUnix = (unix: number) => {
    syncFromUnix(unix);
  };

  const tryNatural = () => {
    const parsed = parseNaturalWhen(natural);
    if (parsed == null) {
      setNaturalError("Try “tomorrow at 9am” or “in 2 hours”.");
      return;
    }
    adoptUnix(parsed);
  };

  const editPart = (name: keyof Parts, raw: string) => {
    setPartsError(null);
    setParts((current) => ({ ...current, [name]: raw }));
    const yearText = name === "year" ? raw : parts.year;
    const month = Number(name === "month" ? raw : parts.month);
    if (!/^\d{4}$/.test(yearText) || month < 1 || month > 12) return;
    if (name !== "month" && name !== "year") return;
    setViewYear(Number(yearText));
    setViewMonth(month - 1);
  };

  const pickDay = (day: number) => {
    setPartsError(null);
    setParts((current) => ({
      ...current,
      day: pad(day),
      month: pad(viewMonth + 1),
      year: String(viewYear),
    }));
  };

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const selectedDay = Number(parts.day);
  const selectedMonth = Number(parts.month) - 1;
  const selectedYear = Number(parts.year);
  const today = new Date();
  const cells = monthCells(viewYear, viewMonth);
  const pending = unixFromParts(parts, value) ?? value;

  return (
    <div className="when-field">
      <button
        ref={buttonRef}
        type="button"
        className={`date-ctrl${invalid ? " is-error" : ""}`}
        data-testid={testId}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-describedby={hint ? `${testId}-hour-hint` : undefined}
        onClick={() => {
          setOpen((current) => {
            if (current) {
              dialogRef.current?.close();
              return false;
            }
            syncFromUnix(value);
            return true;
          });
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M3 9h18M8 3v4M16 3v4" />
        </svg>
        {formatWhen(value)}
      </button>
      <span className="meta-name">Zone</span>
      <span className="schedule-zone" data-testid="schedule-zone">{localZoneLabel(value)}</span>
      {hint ? (
        <p className="hint hour-hint" id={`${testId}-hour-hint`} data-testid="hour-hint">
          {hint}
        </p>
      ) : null}
      {open
        ? createPortal(
            <dialog
              ref={dialogRef}
              className="time-pop schedule-picker"
              aria-labelledby={titleId}
              data-testid="time-picker"
              closedby="any"
              onClick={(event) => {
                if ("closedBy" in HTMLDialogElement.prototype) return;
                const dialog = dialogRef.current;
                if (!dialog || event.target !== dialog) return;
                const rect = dialog.getBoundingClientRect();
                const inside =
                  event.clientX >= rect.left &&
                  event.clientX <= rect.right &&
                  event.clientY >= rect.top &&
                  event.clientY <= rect.bottom;
                if (!inside) close();
              }}
            >
              <div className="schedule-picker-panel">
                <header className="schedule-picker-head">
                  <h1 id={titleId}>Schedule</h1>
                </header>
                <div className="schedule-picker-body">
                  <div className="schedule-parts" role="group" aria-label="Date and time">
                    {partFields.map(([name, label, test]) => (
                      <label key={name}>
                        <span>{label}</span>
                        <input
                          data-testid={test}
                          autoFocus={name === "day"}
                          inputMode="numeric"
                          autoComplete="off"
                          spellCheck={false}
                          value={parts[name]}
                          onChange={(event) => editPart(name, event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter") return;
                            event.preventDefault();
                            apply();
                          }}
                        />
                      </label>
                    ))}
                  </div>
                  <button type="button" className="schedule-picker-dismiss" data-testid="time-close" onClick={close}>
                    Close
                  </button>
                  <p className="schedule-zone schedule-picker-zone" data-testid="picker-zone">
                    {withOpenZeros(localZoneLabel(pending))}
                  </p>
                  <label className="schedule-natural">
                    <span className="sr">When</span>
                    <input
                      data-testid="time-natural"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="tomorrow at 9am"
                      value={natural}
                      onChange={(event) => {
                        setNatural(event.target.value);
                        if (naturalError) setNaturalError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        event.preventDefault();
                        tryNatural();
                      }}
                    />
                  </label>
                  {naturalError ? (
                    <p className="hint" role="status" data-testid="time-natural-error">
                      {naturalError}
                    </p>
                  ) : null}
                  <div className="schedule-quick" role="group" aria-label="Quick times">
                    <button type="button" data-testid="time-next-slot" onClick={() => adoptUnix(nextSlotUnix())}>
                      Next slot
                    </button>
                    <button type="button" data-testid="time-browse-queue" onClick={() => adoptUnix(browseQueueUnix())}>
                      Browse queue
                    </button>
                    <button type="button" data-testid="time-best" onClick={() => adoptUnix(bestTimeUnix())}>
                      Best time
                    </button>
                  </div>
                  <div className="schedule-cal" data-testid="time-calendar">
                    <div className="schedule-cal-nav">
                      <button type="button" aria-label="Previous month" data-testid="time-cal-prev" onClick={() => shiftMonth(-1)}>
                        <Chevron direction="prev" />
                      </button>
                      <p data-testid="time-cal-label">{withOpenZeros(monthLabel(viewYear, viewMonth))}</p>
                      <button type="button" aria-label="Next month" data-testid="time-cal-next" onClick={() => shiftMonth(1)}>
                        <Chevron direction="next" />
                      </button>
                    </div>
                    <div className="schedule-cal-weekdays" aria-hidden="true">
                      {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((label) => (
                        <span key={label}>{label}</span>
                      ))}
                    </div>
                    <div className="schedule-cal-grid" role="grid" aria-label={monthLabel(viewYear, viewMonth)}>
                      {cells.map((cell) => {
                        if (cell.day == null) return <span key={cell.key} className="schedule-cal-empty" />;
                        const isSelected = cell.day === selectedDay && viewMonth === selectedMonth && viewYear === selectedYear;
                        const isToday = cell.day === today.getDate() && viewMonth === today.getMonth() && viewYear === today.getFullYear();
                        return (
                          <button
                            key={cell.key}
                            type="button"
                            role="gridcell"
                            className={`schedule-cal-day${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}`}
                            aria-pressed={isSelected}
                            aria-current={isToday ? "date" : undefined}
                            aria-label={`${cell.day} ${monthLabel(viewYear, viewMonth)}`}
                            onClick={() => pickDay(cell.day as number)}
                          >
                            {cell.day}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {partsError ? (
                    <p className="schedule-parts-error" role="status">
                      {partsError}
                    </p>
                  ) : null}
                  <footer className="schedule-picker-foot">
                    <Button type="button" variant="primary" className="time-apply" data-testid="time-apply" onClick={apply}>
                      Use this time
                    </Button>
                  </footer>
                </div>
              </div>
            </dialog>,
            document.body,
          )
        : null}
    </div>
  );
}
