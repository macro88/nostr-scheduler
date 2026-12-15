/** Parse calm natural-language schedule phrases into unix seconds. Returns null when unclear. */

function atClock(base: Date, hour: number, minute: number): Date {
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, minute, 0, 0);
  return next;
}

function parseClock(token: string): { hour: number; minute: number } | null {
  const match = token.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3];
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "pm" && hour < 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  } else if (hour > 23) {
    return null;
  }
  return { hour, minute };
}

const weekdayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

function nextWeekday(from: Date, weekday: number): Date {
  const next = new Date(from.getFullYear(), from.getMonth(), from.getDate(), 0, 0, 0, 0);
  const delta = (weekday - next.getDay() + 7) % 7 || 7;
  next.setDate(next.getDate() + delta);
  return next;
}

export function parseNaturalWhen(text: string, now = new Date()): number | null {
  const raw = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!raw) return null;

  const inMatch = raw.match(/^in\s+(\d+)\s*(minutes?|mins?|hours?|hrs?)$/);
  if (inMatch) {
    const amount = Number(inMatch[1]);
    const unit = inMatch[2] ?? "";
    if (!Number.isFinite(amount) || amount <= 0 || !unit) return null;
    const ms = /min/.test(unit) ? amount * 60_000 : amount * 3_600_000;
    return Math.floor((now.getTime() + ms) / 1000);
  }

  let day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let clockPart = raw;

  if (raw.startsWith("tomorrow")) {
    day.setDate(day.getDate() + 1);
    clockPart = raw.replace(/^tomorrow(?:\s+at)?\s*/, "");
  } else if (raw.startsWith("today")) {
    clockPart = raw.replace(/^today(?:\s+at)?\s*/, "");
  } else {
    const nextDay = raw.match(/^next\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+at)?\s*(.*)$/);
    if (nextDay) {
      const weekday = nextDay[1];
      if (!weekday) return null;
      day = nextWeekday(now, weekdayNames.indexOf(weekday as (typeof weekdayNames)[number]));
      clockPart = nextDay[2] || "9am";
    } else {
      const flipped = raw.match(/^(.+?)\s+(tomorrow|today)$/);
      if (flipped) {
        const clockToken = flipped[1];
        const dayToken = flipped[2];
        if (!clockToken || !dayToken) return null;
        clockPart = clockToken.replace(/\s+at$/, "");
        if (dayToken === "tomorrow") day.setDate(day.getDate() + 1);
      }
    }
  }

  clockPart = clockPart.replace(/^at\s+/, "").trim();
  if (!clockPart) clockPart = "9am";
  const clock = parseClock(clockPart);
  if (!clock) return null;
  const stamped = atClock(day, clock.hour, clock.minute);
  if (stamped.getTime() <= now.getTime() - 60_000) return null;
  return Math.floor(stamped.getTime() / 1000);
}

export function nextSlotUnix(now = new Date()): number {
  const next = new Date(now);
  next.setMinutes(0, 0, 0);
  next.setHours(next.getHours() + 1);
  return Math.floor(next.getTime() / 1000);
}

export function bestTimeUnix(now = new Date()): number {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  return Math.floor(tomorrow.getTime() / 1000);
}

/** Next Typefully-style empty slot (12:00 or 17:00 local). */
export function browseQueueUnix(now = new Date()): number {
  const candidates = [12, 17].map((hour) => {
    const slot = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0);
    if (slot.getTime() <= now.getTime() + 60_000) slot.setDate(slot.getDate() + 1);
    return slot;
  });
  candidates.sort((a, b) => a.getTime() - b.getTime());
  const first = candidates[0];
  if (!first) return nextSlotUnix(now);
  return Math.floor(first.getTime() / 1000);
}
