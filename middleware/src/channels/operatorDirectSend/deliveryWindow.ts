// ADR-0420 — the delivery window of an operator direct-send grant, read in the
// window's IANA time zone: is a send inside it now, when does it open next,
// and where does the local day of the daily limit begin.
//
// Pure functions over `Intl`; no state, no clock of their own (the caller
// passes `at`). A local wall time that does not exist (the hour skipped by a
// daylight-saving change) resolves to an instant after the gap (02:30 on the
// spring-forward day is read as 03:30), one that exists twice to the earlier
// of the two.

import type { OperatorDirectSendWeekday, OperatorDirectSendWindow } from '@idaria/plugin-api';

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
/** A window opens at most 7 days ahead; one extra day covers a gap at the end. */
const LOOKAHEAD_DAYS = 8;

export interface LocalParts {
  readonly year: number;
  /** 1..12 */
  readonly month: number;
  readonly day: number;
  /** ISO-8601: 1 = Monday … 7 = Sunday. */
  readonly weekday: OperatorDirectSendWeekday;
  /** Minutes since local midnight. */
  readonly minutes: number;
}

const WEEKDAYS: Readonly<Record<string, OperatorDirectSendWeekday>> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall clock of `at` in `timeZone`. Throws for an unknown zone. */
export function localParts(at: Date, timeZone: string): LocalParts {
  const parts: Record<string, string> = {};
  for (const part of formatterFor(timeZone).formatToParts(at)) parts[part.type] = part.value;
  const weekday = WEEKDAYS[parts['weekday'] ?? ''];
  if (weekday === undefined) throw new Error(`unreadable weekday in time zone ${timeZone}`);
  return {
    year: Number(parts['year']),
    month: Number(parts['month']),
    day: Number(parts['day']),
    weekday,
    minutes: Number(parts['hour']) * 60 + Number(parts['minute']),
  };
}

/** `HH:MM` → minutes since midnight, `undefined` when malformed. */
export function minutesOfWallTime(value: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Offset of `timeZone` at `at`, in minutes east of UTC. */
function offsetMinutes(at: Date, timeZone: string): number {
  const p = localParts(at, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, Math.floor(p.minutes / 60), p.minutes % 60);
  const truncated = Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS;
  return Math.round((asUtc - truncated) / MINUTE_MS);
}

/**
 * The instant of a local wall time. `day` may overflow the month (Date.UTC
 * normalises it), which is how callers step from one local date to the next.
 */
export function zonedWallTimeToInstant(
  year: number,
  month: number,
  day: number,
  minutes: number,
  timeZone: string,
): Date {
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  const wanted = new Date(wall);
  const matches = (candidate: number): boolean => {
    const p = localParts(new Date(candidate), timeZone);
    return (
      p.year === wanted.getUTCFullYear() &&
      p.month === wanted.getUTCMonth() + 1 &&
      p.day === wanted.getUTCDate() &&
      p.minutes === wanted.getUTCHours() * 60 + wanted.getUTCMinutes()
    );
  };
  // The two offsets around the wall time; one of them is the one in force.
  const before = offsetMinutes(new Date(wall - DAY_MINUTES * MINUTE_MS), timeZone);
  const after = offsetMinutes(new Date(wall + DAY_MINUTES * MINUTE_MS), timeZone);
  const candidates = [wall - Math.max(before, after) * MINUTE_MS, wall - Math.min(before, after) * MINUTE_MS];
  // Earlier instant first: a wall time that exists twice resolves to it.
  for (const candidate of candidates) if (matches(candidate)) return new Date(candidate);
  // Skipped by a daylight-saving change: read with the offset before the
  // change, which lands the same distance after the gap.
  return new Date(wall - Math.min(before, after) * MINUTE_MS);
}

/** First instant of the local day `at` lies in. */
export function startOfLocalDay(at: Date, timeZone: string): Date {
  const p = localParts(at, timeZone);
  return zonedWallTimeToInstant(p.year, p.month, p.day, 0, timeZone);
}

/** First instant of the local day after the one `at` lies in. */
export function startOfNextLocalDay(at: Date, timeZone: string): Date {
  const p = localParts(at, timeZone);
  return zonedWallTimeToInstant(p.year, p.month, p.day + 1, 0, timeZone);
}

function windowMinutes(window: OperatorDirectSendWindow): { from: number; until: number } | undefined {
  const from = minutesOfWallTime(window.from);
  const until = minutesOfWallTime(window.until);
  if (from === undefined || until === undefined || until <= from) return undefined;
  return { from, until };
}

/** Whether `at` lies inside the window. A malformed window contains nothing. */
export function isInsideWindow(at: Date, window: OperatorDirectSendWindow): boolean {
  const bounds = windowMinutes(window);
  if (!bounds) return false;
  const p = localParts(at, window.timezone);
  return window.weekdays.includes(p.weekday) && p.minutes >= bounds.from && p.minutes < bounds.until;
}

/**
 * The first instant at or after `at` that lies inside the window, or
 * `undefined` when the window never opens (no weekdays, malformed hours).
 */
export function nextWindowStart(at: Date, window: OperatorDirectSendWindow): Date | undefined {
  const bounds = windowMinutes(window);
  if (!bounds || window.weekdays.length === 0) return undefined;
  if (isInsideWindow(at, window)) return at;
  const p = localParts(at, window.timezone);
  for (let offset = 0; offset <= LOOKAHEAD_DAYS; offset++) {
    const dayStart = zonedWallTimeToInstant(p.year, p.month, p.day + offset, 0, window.timezone);
    const weekday = localParts(dayStart, window.timezone).weekday;
    if (!window.weekdays.includes(weekday)) continue;
    const day = localParts(dayStart, window.timezone);
    const opens = zonedWallTimeToInstant(day.year, day.month, day.day, bounds.from, window.timezone);
    if (opens.getTime() >= at.getTime()) return opens;
    // Today's window already closed (we are not inside it): try the next day.
  }
  return undefined;
}

