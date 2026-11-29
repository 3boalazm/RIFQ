import type { Insights, Reminder } from "@masaha/contracts";

/**
 * Pattern insights — the pure rules (ARENA-010, contract 0.13.0-draft /insights block, D47).
 *
 * Everything here is COMPUTED ON READ from the caller's own check-ins and lapses: nothing is stored,
 * no background job exists, and no sentence the participant reads is produced here — the server
 * returns hours, counts and trigger keys with their titles, the client writes the words.
 *
 * The numbers are the contract's and nothing else:
 *  - the window is the last 28 local days ending today, fewer when tracking started later;
 *  - only records whose `occurredAt` is at or before NOW count (a row recorded up to 5 minutes ahead
 *    counts once its time has come);
 *  - a RISK EVENT is a lapse, or a check-in with craving ≥ 7;
 *  - an event's hour is the WALL-CLOCK hour of `occurredAt` in the tracking zone, so both occurrences
 *    of a repeated DST hour fall in the same hour and a skipped hour simply has no events;
 *  - `peakHours` = hours with ≥ 2 events, most events first, ties by the earlier hour, at most 3,
 *    and always empty below 3 risk events (`sufficient` may still be true with an empty list);
 *  - `topTrigger` = the key named most often by the window's lapses and check-ins, ties by key,
 *    from 3 mentions up;
 *  - `riskReminder` = 30 minutes before the first peak hour, only when the setting is on.
 *
 * Reminders are due by the CURRENT wall-clock time compared as times of day, and an interval whose
 * `until` is not after its `from` wraps past midnight. A skipped DST hour never shows on the wall
 * clock, so a window starting there is due from the first minute inside it that exists; a repeated
 * hour is due during both of its occurrences. Both fall out of comparing wall-clock minutes.
 */
export const WINDOW_DAYS = 28;
/** A check-in at or above this craving is a risk event (D47 default threshold). */
export const RISK_CRAVING = 7;
export const SUFFICIENT_RISK_EVENTS = 3;
export const PEAK_MAX_HOURS = 3;
export const PEAK_MIN_EVENTS = 2;
export const TRIGGER_MIN_MENTIONS = 3;
/** `checkInDue` is [18:00, 00:00) in the tracking zone. */
export const CHECK_IN_WINDOW = { from: "18:00", until: "00:00" } as const;
/** How far before the first peak hour the risk reminder sits. */
export const RISK_LEAD_MINUTES = 30;
/** The first peak hour's window ends `PEAK_WINDOW_HOURS` after its hour. */
export const PEAK_WINDOW_HOURS = 1;

const MINUTES_PER_DAY = 24 * 60;
const DAY_MS = 86_400_000;

export interface CheckInRecord {
  occurredAt: Date;
  /** YYYY-MM-DD as the write dated it, in the tracking zone. */
  localDate: string;
  craving: number;
  triggerKeys: string[];
  versionId: string;
}

export interface LapseRecord {
  occurredAt: Date;
  localDate: string;
  triggerKey: string;
  versionId: string;
}

export interface InsightsInput {
  timeZone: string | null;
  startedOn: string | null;
  now: Date;
  riskReminderEnabled: boolean;
  checkIns: CheckInRecord[];
  lapses: LapseRecord[];
}

export type TopTrigger = { key: string; mentions: number };

export interface InsightTotals {
  today: string | null;
  windowDays: number;
  riskEvents: number;
  sufficient: boolean;
  peakHours: Insights["peakHours"];
  /** The key and mention count; the title is resolved from a version on the way out. */
  topTrigger: TopTrigger | null;
  /** The newest record that named the top trigger (the title falls back to its version). */
  topTriggerSource: { versionId: string; occurredAt: Date } | null;
  /** "HH:MM" wall-clock, only when a peak hour exists AND the setting is on. */
  riskReminder: string | null;
  /** The current wall-clock time of day in minutes (0–1439). */
  nowMinutes: number;
  /** True when today already has a check-in at or before now. */
  checkedInToday: boolean;
}

/** The empty answer before the tracking zone is set (contract: all empty, `today` null). */
export function emptyTotals(): InsightTotals {
  return {
    today: null,
    windowDays: 0,
    riskEvents: 0,
    sufficient: false,
    peakHours: [],
    topTrigger: null,
    topTriggerSource: null,
    riskReminder: null,
    nowMinutes: 0,
    checkedInToday: false,
  };
}

/** The window's first local date and how many local days it holds (0 at most before it starts). */
export function windowFor(startedOn: string, today: string): { start: string; days: number } {
  const earliest = shiftDate(today, -(WINDOW_DAYS - 1));
  const start = startedOn > earliest ? startedOn : earliest;
  const days = start > today ? 0 : daysBetween(start, today) + 1;
  return { start, days: Math.min(days, WINDOW_DAYS) };
}

/**
 * The contract's numbers for the caller's own records. Input rows may be wider than the window
 * (the reads and the mocks both filter here as well as in their query): filtering twice is
 * harmless and keeps one definition of "counts".
 */
export function computeTotals(input: InsightsInput): InsightTotals {
  const { timeZone, startedOn, now } = input;
  if (!timeZone || !startedOn) return emptyTotals();

  const today = localDate(now, timeZone);
  const { start, days } = windowFor(startedOn, today);
  const nowMs = now.getTime();
  const inWindow = (row: { occurredAt: Date; localDate: string }) =>
    row.occurredAt.getTime() <= nowMs && row.localDate >= start && row.localDate <= today;

  const checkIns = input.checkIns.filter(inWindow);
  const lapses = input.lapses.filter(inWindow);

  const perHour = new Map<number, number>();
  const addEvent = (occurredAt: Date) => {
    const hour = Math.floor(wallClock(occurredAt, timeZone).minutes / 60) % 24;
    perHour.set(hour, (perHour.get(hour) ?? 0) + 1);
  };

  for (const lapse of lapses) addEvent(lapse.occurredAt);
  for (const checkIn of checkIns) if (checkIn.craving >= RISK_CRAVING) addEvent(checkIn.occurredAt);
  const riskEvents = [...perHour.values()].reduce((sum, count) => sum + count, 0);
  const sufficient = riskEvents >= SUFFICIENT_RISK_EVENTS;

  // Only when sufficient: below 3 events a "peak hour" would describe a coincidence.
  const peakHours = sufficient
    ? [...perHour.entries()]
        .filter(([, events]) => events >= PEAK_MIN_EVENTS)
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, PEAK_MAX_HOURS)
        .map(([hour, events]) => ({ hour, events }))
    : [];

  const mentions = new Map<
    string,
    { mentions: number; source: { versionId: string; occurredAt: Date } }
  >();
  const mention = (key: string, versionId: string, occurredAt: Date) => {
    const current = mentions.get(key);
    if (!current) {
      mentions.set(key, { mentions: 1, source: { versionId, occurredAt } });
      return;
    }
    current.mentions += 1;
    // The newest record naming the key wins the fallback title. Equal instants are broken by the
    // greater versionId in code-point order, so the result never depends on row order (the mocks
    // apply the same rule).
    const at = occurredAt.getTime();
    const was = current.source.occurredAt.getTime();
    if (at > was || (at === was && versionId > current.source.versionId)) {
      current.source = { versionId, occurredAt };
    }
  };
  for (const lapse of lapses) mention(lapse.triggerKey, lapse.versionId, lapse.occurredAt);
  for (const checkIn of checkIns) {
    for (const key of checkIn.triggerKeys) mention(key, checkIn.versionId, checkIn.occurredAt);
  }

  let topTrigger: TopTrigger | null = null;
  const ordered = [...mentions.entries()].sort(
    (a, b) => b[1].mentions - a[1].mentions || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
  );
  const best = ordered[0];
  if (best && best[1].mentions >= TRIGGER_MIN_MENTIONS) {
    topTrigger = { key: best[0], mentions: best[1].mentions };
  }

  const nowMinutes = wallClock(now, timeZone).minutes;
  return {
    today,
    windowDays: days,
    riskEvents,
    sufficient,
    peakHours,
    topTrigger,
    topTriggerSource: topTrigger ? mentions.get(topTrigger.key)!.source : null,
    riskReminder:
      input.riskReminderEnabled && peakHours.length > 0 ? riskReminderAt(peakHours[0]!.hour) : null,
    nowMinutes,
    checkedInToday: checkIns.some((checkIn) => checkIn.localDate === today),
  };
}

/** "HH:MM" 30 minutes before the hour (21:30 for 22, 23:30 for 0). */
export function riskReminderAt(peakHour24: number): string {
  return formatMinutes((peakHour24 * 60 - RISK_LEAD_MINUTES + MINUTES_PER_DAY) % MINUTES_PER_DAY);
}

/** `riskWindow` = [riskReminder, first peak hour + 1 h), wrapping past midnight where it must. */
export function riskWindowFor(peakHour24: number): { from: string; until: string } {
  return {
    from: riskReminderAt(peakHour24),
    until: formatMinutes(((peakHour24 + PEAK_WINDOW_HOURS) * 60) % MINUTES_PER_DAY),
  };
}

/** The reminders due at `nowMinutes`, risk window first and the daily check-in second. */
export function remindersDue(
  totals: InsightTotals,
  settings: { checkInReminder: boolean },
): Reminder[] {
  const reminders: Reminder[] = [];
  if (totals.riskReminder && totals.peakHours.length > 0) {
    const window = riskWindowFor(totals.peakHours[0]!.hour);
    if (isDueAt(totals.nowMinutes, window.from, window.until)) {
      reminders.push({ kind: "riskWindow", from: window.from, until: window.until });
    }
  }
  if (
    settings.checkInReminder &&
    !totals.checkedInToday &&
    isDueAt(totals.nowMinutes, CHECK_IN_WINDOW.from, CHECK_IN_WINDOW.until)
  ) {
    reminders.push({
      kind: "checkInDue",
      from: CHECK_IN_WINDOW.from,
      until: CHECK_IN_WINDOW.until,
    });
  }
  return reminders;
}

/**
 * [from, until) compared as times of day; `until` not after `from` wraps past midnight, which is how
 * [23:30, 01:00) and [18:00, 00:00) both mean "from `from` to the end of the day, plus the start of
 * the next one". Wall-clock minutes only: a skipped hour never appears and a repeated one appears
 * twice, so both DST cases answer themselves.
 */
export function isDueAt(nowMinutes: number, from: string, until: string): boolean {
  const start = minutesOf(from);
  const end = minutesOf(until);
  if (end > start) return nowMinutes >= start && nowMinutes < end;
  // Wrapping. Equal ends would be a whole day; neither window here can produce that.
  return nowMinutes >= start || nowMinutes < end;
}

/** HH:MM → minutes of the day. */
export function minutesOf(time: string): number {
  const [hours, minutes] = time.split(":");
  return Number(hours) * 60 + Number(minutes);
}

/** Minutes of the day → HH:MM (zero-padded, 24-hour). */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

/** The local date and the wall-clock time of day of `instant` in `timeZone`. */
export function wallClock(instant: Date, timeZone: string): { localDate: string; minutes: number } {
  const parts: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  // `h23` never says 24, but the modulo keeps a runtime that says so on 00:30 out of hour 24.
  const hour = Number(parts.hour) % 24;
  return {
    localDate: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: hour * 60 + Number(parts.minute),
  };
}

/** YYYY-MM-DD ± whole days, on UTC midnights: a 23- or 25-hour DST day is still one date. */
export function shiftDate(date: string, days: number): string {
  return isoDate(new Date(dateOnly(date).getTime() + days * DAY_MS));
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((dateOnly(to).getTime() - dateOnly(from).getTime()) / DAY_MS);
}

/** YYYY-MM-DD of `instant` in `timeZone` (the form the writes date a record by). */
export function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

function dateOnly(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
