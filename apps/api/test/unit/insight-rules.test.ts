import { describe, expect, it } from "vitest";
import {
  CHECK_IN_WINDOW,
  RISK_CRAVING,
  computeTotals,
  daysBetween,
  formatMinutes,
  isDueAt,
  localDate,
  minutesOf,
  remindersDue,
  riskReminderAt,
  riskWindowFor,
  shiftDate,
  wallClock,
  windowFor,
  type CheckInRecord,
  type LapseRecord,
} from "../../src/insights/insight-rules";

/**
 * ARENA-010 — the pure rules of pattern insights (contract 0.13.0-draft /insights block, D47).
 *
 * These run without a database: the rules are input → output, and the integration suite
 * (`insights.test.ts`) proves the API feeds them from the caller's own rows behind the gates. Every
 * threshold is checked at and below its limit, and both DST change days are stood on explicitly.
 */
const RIYADH = "Asia/Riyadh";
const LONDON = "Europe/London";

/** An instant written with its explicit offset, so no test depends on the runtime's zone. */
const at = (iso: string) => new Date(iso);

let n = 0;
const checkIn = (
  occurredAt: string,
  craving: number,
  triggerKeys: string[] = [],
  timeZone = RIYADH,
): CheckInRecord => {
  n += 1;
  return {
    occurredAt: at(occurredAt),
    localDate: localDate(at(occurredAt), timeZone),
    craving,
    triggerKeys,
    versionId: `v${n}`,
  };
};
const lapse = (occurredAt: string, triggerKey: string, timeZone = RIYADH): LapseRecord => {
  n += 1;
  return {
    occurredAt: at(occurredAt),
    localDate: localDate(at(occurredAt), timeZone),
    triggerKey,
    versionId: `v${n}`,
  };
};

const totals = (
  now: string,
  records: { checkIns?: CheckInRecord[]; lapses?: LapseRecord[] },
  options: { startedOn?: string; timeZone?: string; riskReminderEnabled?: boolean } = {},
) =>
  computeTotals({
    timeZone: options.timeZone ?? RIYADH,
    startedOn: options.startedOn ?? localDate(at("2026-11-01T00:00:00+03:00"), RIYADH),
    now: at(now),
    riskReminderEnabled: options.riskReminderEnabled ?? false,
    checkIns: records.checkIns ?? [],
    lapses: records.lapses ?? [],
  });

describe("the window: 28 local days ending today, fewer after a late start", () => {
  it("is 28 days when tracking started before the window", () => {
    expect(windowFor("2026-01-01", "2026-11-28")).toEqual({ start: "2026-11-01", days: 28 });
  });

  it("starts on the first tracking day when that is later", () => {
    expect(windowFor("2026-11-20", "2026-11-28")).toEqual({ start: "2026-11-20", days: 9 });
    expect(windowFor("2026-11-28", "2026-11-28")).toEqual({ start: "2026-11-28", days: 1 });
  });

  it("is zero days when the start is ahead of today (nothing to count yet)", () => {
    expect(windowFor("2026-12-01", "2026-11-28").days).toBe(0);
  });

  it("counts calendar dates, so a 23- or 25-hour DST day is one day", () => {
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(daysBetween("2026-10-24", "2026-10-26")).toBe(2);
    expect(shiftDate("2026-03-28", 1)).toBe("2026-03-29");
    expect(shiftDate("2026-11-01", -1)).toBe("2026-10-31");
  });

  it("reports the window it actually counted", () => {
    const result = totals("2026-11-28T12:00:00+03:00", {}, { startedOn: "2026-11-24" });
    expect(result.today).toBe("2026-11-28");
    expect(result.windowDays).toBe(5);
  });

  it("is empty before the tracking zone is set", () => {
    const result = computeTotals({
      timeZone: null,
      startedOn: null,
      now: at("2026-11-28T12:00:00+03:00"),
      riskReminderEnabled: true,
      checkIns: [checkIn("2026-11-28T09:00:00+03:00", 9, ["stress"])],
      lapses: [lapse("2026-11-28T10:00:00+03:00", "stress")],
    });
    expect(result).toMatchObject({
      today: null,
      windowDays: 0,
      riskEvents: 0,
      sufficient: false,
      peakHours: [],
      topTrigger: null,
      riskReminder: null,
    });
  });
});

describe("risk events: a lapse, or a check-in with craving at or above the threshold", () => {
  it("counts craving 7 and not craving 6", () => {
    const six = totals("2026-11-28T12:00:00+03:00", {
      checkIns: [checkIn("2026-11-27T20:00:00+03:00", RISK_CRAVING - 1)],
    });
    expect(six.riskEvents).toBe(0);
    expect(six.sufficient).toBe(false);

    const seven = totals("2026-11-28T12:00:00+03:00", {
      checkIns: [checkIn("2026-11-27T20:00:00+03:00", RISK_CRAVING)],
    });
    expect(seven.riskEvents).toBe(1);
  });

  it("is two events below the limit and three at it", async () => {
    const two = totals("2026-11-28T12:00:00+03:00", {
      lapses: [lapse("2026-11-27T20:10:00+03:00", "stress")],
      checkIns: [checkIn("2026-11-27T21:10:00+03:00", 9)],
    });
    expect(two.riskEvents).toBe(2);
    expect(two.sufficient).toBe(false);
    expect(two.peakHours).toEqual([]);

    const three = totals("2026-11-28T12:00:00+03:00", {
      lapses: [lapse("2026-11-27T20:10:00+03:00", "stress")],
      checkIns: [checkIn("2026-11-27T21:10:00+03:00", 9), checkIn("2026-11-27T22:10:00+03:00", 8)],
    });
    expect(three.riskEvents).toBe(3);
    expect(three.sufficient).toBe(true);
  });

  it("does not count a record 5 minutes ahead before its time has come", () => {
    const ahead = checkIn("2026-11-28T12:05:00+03:00", 9, ["stress"]);
    expect(totals("2026-11-28T12:00:00+03:00", { checkIns: [ahead] }).riskEvents).toBe(0);
    expect(totals("2026-11-28T12:06:00+03:00", { checkIns: [ahead] }).riskEvents).toBe(1);
  });

  it("ignores records outside the 28-day window and before the tracking start", () => {
    const outside = checkIn("2026-10-31T20:00:00+03:00", 9);
    const beforeStart = checkIn("2026-11-09T20:00:00+03:00", 9);
    const inside = checkIn("2026-11-10T20:00:00+03:00", 9);
    const result = totals(
      "2026-11-28T12:00:00+03:00",
      { checkIns: [outside, beforeStart, inside] },
      { startedOn: "2026-11-10" },
    );
    expect(result.riskEvents).toBe(1);
    expect(result.windowDays).toBe(19);
  });

  it("drops the 29th day back even when tracking is older", () => {
    const result = totals(
      "2026-11-28T12:00:00+03:00",
      { checkIns: [checkIn("2026-10-30T20:00:00+03:00", 9)] },
      { startedOn: "2026-09-01" },
    );
    expect(result.windowDays).toBe(28);
    expect(result.riskEvents).toBe(0);
  });
});

describe("peak hours: at most three hours with at least two events, most events first", () => {
  const threeIn = (hour: number, day = "2026-11-27") => [
    checkIn(`${day}T${String(hour).padStart(2, "0")}:10:00+03:00`, 9),
    checkIn(`${day}T${String(hour).padStart(2, "0")}:50:00+03:00`, 8),
  ];

  it("needs two events in one hour", () => {
    const spread = totals("2026-11-28T12:00:00+03:00", {
      checkIns: [
        checkIn("2026-11-27T18:10:00+03:00", 9),
        checkIn("2026-11-27T19:10:00+03:00", 9),
        checkIn("2026-11-27T20:10:00+03:00", 9),
      ],
    });
    // Sufficient, and still no peak hour: the client shows "no peak hour yet".
    expect(spread.sufficient).toBe(true);
    expect(spread.peakHours).toEqual([]);
  });

  it("orders by events then by the earlier hour, and keeps three at most", () => {
    const result = totals("2026-11-28T12:00:00+03:00", {
      checkIns: [...threeIn(8), ...threeIn(9), ...threeIn(10), ...threeIn(10), ...threeIn(11)],
    });
    expect(result.peakHours).toEqual([
      { hour: 10, events: 4 },
      { hour: 8, events: 2 },
      { hour: 9, events: 2 },
    ]);
  });

  it("is empty below the sufficiency limit even when one hour repeats", () => {
    const result = totals("2026-11-28T12:00:00+03:00", { checkIns: threeIn(20) });
    expect(result.riskEvents).toBe(2);
    expect(result.sufficient).toBe(false);
    expect(result.peakHours).toEqual([]);
  });
});

describe("the top trigger: three mentions at least, ties by key", () => {
  const three = (key: string, hour: number, day = "2026-11-27") => [
    checkIn(`${day}T${String(hour).padStart(2, "0")}:10:00+03:00`, 2, [key]),
    checkIn(`${day}T${String(hour).padStart(2, "0")}:20:00+03:00`, 2, [key]),
    checkIn(`${day}T${String(hour).padStart(2, "0")}:30:00+03:00`, 2, [key]),
  ];

  it("is null at two mentions and present at three", () => {
    expect(
      totals("2026-11-28T12:00:00+03:00", { checkIns: three("stress", 20).slice(0, 2) }).topTrigger,
    ).toBeNull();
    expect(
      totals("2026-11-28T12:00:00+03:00", { checkIns: three("stress", 20) }).topTrigger,
    ).toEqual({
      key: "stress",
      mentions: 3,
    });
  });

  it("picks the earlier key on a tie, not the first seen", () => {
    const result = totals("2026-11-28T12:00:00+03:00", {
      checkIns: [...three("stress", 20), ...three("lonely", 21)],
    });
    expect(result.topTrigger).toEqual({ key: "lonely", mentions: 3 });
  });

  it("counts lapse triggers and every key of a check-in", () => {
    const result = totals("2026-11-28T12:00:00+03:00", {
      lapses: [
        lapse("2026-11-26T20:00:00+03:00", "bored"),
        lapse("2026-11-27T20:00:00+03:00", "bored"),
      ],
      checkIns: [checkIn("2026-11-27T21:00:00+03:00", 2, ["bored", "stress"])],
    });
    expect(result.topTrigger).toEqual({ key: "bored", mentions: 3 });
    // The newest record naming it is the fallback for the title.
    expect(result.topTriggerSource?.occurredAt.toISOString()).toBe(
      at("2026-11-27T21:00:00+03:00").toISOString(),
    );
  });
});

describe("riskReminder and its window: 30 minutes before the first peak hour", () => {
  const twoAt = (hour: number, day = "2026-11-27") => [
    checkIn(`${day}T${String(hour % 24).padStart(2, "0")}:10:00+03:00`, 9),
    checkIn(`${day}T${String(hour % 24).padStart(2, "0")}:20:00+03:00`, 9),
  ];

  it("is null while the setting is off, even with a peak hour", () => {
    const result = totals("2026-11-28T12:00:00+03:00", {
      checkIns: [...twoAt(20), checkIn("2026-11-27T10:00:00+03:00", 9)],
    });
    expect(result.peakHours).toEqual([{ hour: 20, events: 2 }]);
    expect(result.riskReminder).toBeNull();
  });

  it("is null without a peak hour, even with the setting on", () => {
    const result = totals(
      "2026-11-28T12:00:00+03:00",
      { checkIns: [checkIn("2026-11-27T20:00:00+03:00", 9)] },
      { riskReminderEnabled: true },
    );
    expect(result.riskReminder).toBeNull();
  });

  it("sits half an hour before the first peak hour, wrapping past midnight", () => {
    const evening = totals(
      "2026-11-28T12:00:00+03:00",
      { checkIns: [...twoAt(22), checkIn("2026-11-27T10:00:00+03:00", 9)] },
      { riskReminderEnabled: true },
    );
    expect(evening.peakHours).toEqual([{ hour: 22, events: 2 }]);
    expect(evening.riskReminder).toBe("21:30");
    expect(riskWindowFor(22)).toEqual({ from: "21:30", until: "23:00" });

    // Peak hour 0: the reminder is 23:30, and its window runs into the next day.
    const midnight = totals(
      "2026-11-28T12:00:00+03:00",
      { checkIns: [...twoAt(0), checkIn("2026-11-27T10:00:00+03:00", 9)] },
      { riskReminderEnabled: true },
    );
    expect(midnight.peakHours).toEqual([{ hour: 0, events: 2 }]);
    expect(midnight.riskReminder).toBe("23:30");
    expect(riskWindowFor(0)).toEqual({ from: "23:30", until: "01:00" });

    // Peak hour 23: 22:30, and the window ends at midnight exactly.
    expect(riskReminderAt(23)).toBe("22:30");
    expect(riskWindowFor(23)).toEqual({ from: "22:30", until: "00:00" });
    expect(riskReminderAt(9)).toBe("08:30");
  });
});

describe("due reminders: wall-clock windows, from inclusive and until exclusive", () => {
  it("reads HH:MM both ways", () => {
    expect(minutesOf("18:00")).toBe(1080);
    expect(formatMinutes(1080)).toBe("18:00");
    expect(formatMinutes(0)).toBe("00:00");
    expect(formatMinutes(23 * 60 + 59)).toBe("23:59");
  });

  it("handles a plain interval and a wrapping one", () => {
    expect(isDueAt(minutesOf("18:00"), "18:00", "00:00")).toBe(true);
    expect(isDueAt(minutesOf("17:59"), "18:00", "00:00")).toBe(false);
    expect(isDueAt(minutesOf("23:59"), "18:00", "00:00")).toBe(true);
    // [23:30, 01:00) wraps: due at 23:30 and at 00:59, not at 01:00 nor at 23:29.
    expect(isDueAt(minutesOf("23:30"), "23:30", "01:00")).toBe(true);
    expect(isDueAt(minutesOf("00:59"), "23:30", "01:00")).toBe(true);
    expect(isDueAt(minutesOf("01:00"), "23:30", "01:00")).toBe(false);
    expect(isDueAt(minutesOf("23:29"), "23:30", "01:00")).toBe(false);
    expect(isDueAt(minutesOf("12:00"), "23:30", "01:00")).toBe(false);
  });

  it("returns only the due items, the risk window first, carrying only kind, from and until", () => {
    const base = totals(
      "2026-11-28T21:40:00+03:00",
      {
        checkIns: [
          checkIn("2026-11-27T22:10:00+03:00", 9),
          checkIn("2026-11-27T22:20:00+03:00", 9),
          checkIn("2026-11-27T10:00:00+03:00", 9),
        ],
      },
      { riskReminderEnabled: true },
    );
    // 21:40 is inside [21:30, 23:00); today has no check-in, so both are due from 18:00.
    expect(remindersDue(base, { checkInReminder: true })).toEqual([
      { kind: "riskWindow", from: "21:30", until: "23:00" },
      { kind: "checkInDue", from: "18:00", until: "00:00" },
    ]);
    expect(remindersDue(base, { checkInReminder: false })).toEqual([
      { kind: "riskWindow", from: "21:30", until: "23:00" },
    ]);
  });

  it("never repeats the daily reminder once today has a check-in", () => {
    const checkedIn = totals(
      "2026-11-28T21:40:00+03:00",
      { checkIns: [checkIn("2026-11-28T19:00:00+03:00", 2)] },
      { riskReminderEnabled: false },
    );
    expect(checkedIn.checkedInToday).toBe(true);
    expect(remindersDue(checkedIn, { checkInReminder: true })).toEqual([]);
  });

  it("waits for the daily window: 17:59 says nothing, 18:00 says something", () => {
    const before = totals("2026-11-28T17:59:00+03:00", {});
    expect(remindersDue(before, { checkInReminder: true })).toEqual([]);
    const after = totals("2026-11-28T18:00:00+03:00", {});
    expect(remindersDue(after, { checkInReminder: true })).toEqual([
      { kind: "checkInDue", from: CHECK_IN_WINDOW.from, until: CHECK_IN_WINDOW.until },
    ]);
  });
});

describe("DST, Europe/London: the wall clock decides, so both change days answer themselves", () => {
  // 2026-03-29: 01:00 GMT becomes 02:00 BST. The 01:00-01:59 wall clock never happens.
  it("collapses the repeated hour into one hour when the clocks go back", () => {
    // 01:10 BST (00:10 UTC) and 01:30 GMT (01:30 UTC) are the same wall-clock hour, twice.
    const first = checkIn("2026-10-25T01:10:00+01:00", 9, [], LONDON);
    const second = checkIn("2026-10-25T01:30:00+00:00", 9, [], LONDON);
    const result = computeTotals({
      timeZone: LONDON,
      startedOn: "2026-10-01",
      now: at("2026-10-25T12:00:00+00:00"),
      riskReminderEnabled: true,
      checkIns: [first, second, checkIn("2026-10-23T09:00:00+01:00", 9, [], LONDON)],
      lapses: [],
    });
    expect(result.today).toBe("2026-10-25");
    expect(result.windowDays).toBe(25);
    expect(result.riskEvents).toBe(3);
    expect(result.peakHours).toEqual([{ hour: 1, events: 2 }]);
    // Hour 1 → 00:30, and its window [00:30, 02:00) holds both passes of the repeated hour.
    expect(result.riskReminder).toBe("00:30");
    expect(riskWindowFor(1)).toEqual({ from: "00:30", until: "02:00" });
  });

  it("is due during BOTH occurrences of the repeated hour", () => {
    // Two events inside the repeated hour (01:10 BST = 00:10 UTC and 01:30 GMT = 01:30 UTC) and one
    // before it: peak hour 1, reminder 00:30, window [00:30, 02:00).
    const totals = computeTotals({
      timeZone: LONDON,
      startedOn: "2026-10-01",
      now: at("2026-10-25T12:00:00+00:00"), // after both passes, so both events are in the count
      riskReminderEnabled: true,
      checkIns: [
        checkIn("2026-10-25T01:10:00+01:00", 9, [], LONDON),
        checkIn("2026-10-25T01:30:00+00:00", 9, [], LONDON),
        checkIn("2026-10-23T09:00:00+01:00", 9, [], LONDON),
      ],
      lapses: [],
    });
    expect(totals.peakHours).toEqual([{ hour: 1, events: 2 }]);
    expect(totals.riskReminder).toBe("00:30");

    // Both passes of 01:10 are the SAME wall-clock minute, which is the whole point: the due check
    // compares times of day, so the reminder fires in each occurrence.
    const window = { kind: "riskWindow", from: "00:30", until: "02:00" } as const;
    expect(wallClock(at("2026-10-25T01:10:00+01:00"), LONDON).minutes).toBe(minutesOf("01:10"));
    expect(wallClock(at("2026-10-25T01:10:00+00:00"), LONDON).minutes).toBe(minutesOf("01:10"));
    const dueAt = (wall: string) =>
      remindersDue({ ...totals, nowMinutes: minutesOf(wall) }, { checkInReminder: false });
    expect(dueAt("01:10")).toEqual([window]);
    // 00:20 is before the window, and 02:00 is its exclusive end.
    expect(dueAt("00:20")).toEqual([]);
    expect(dueAt("02:00")).toEqual([]);
    // The evaluated moment (12:00) is outside it too.
    expect(remindersDue(totals, { checkInReminder: false })).toEqual([]);
  });

  it("treats the skipped hour as having no events, and starts a window that lands in it from the first existing minute", () => {
    // 2026-03-29: 01:00 GMT becomes 02:00 BST, so the 01:00-01:59 wall clock never happens.
    // Peak hour 2 (from the 27th) → reminder 01:30, a wall-clock minute that does not exist on the
    // 29th, and a window [01:30, 03:00) whose start therefore arrives at 02:00 BST.
    const records = {
      checkIns: [
        checkIn("2026-03-27T02:10:00+00:00", 9, [], LONDON),
        checkIn("2026-03-27T02:20:00+00:00", 9, [], LONDON),
        checkIn("2026-03-26T09:00:00+00:00", 9, [], LONDON),
        // On the change day itself: 00:30 GMT and 02:30 BST exist; no record can read 01:30.
        checkIn("2026-03-29T00:30:00+00:00", 9, [], LONDON),
        checkIn("2026-03-29T02:30:00+01:00", 9, [], LONDON),
      ],
      lapses: [] as LapseRecord[],
    };
    const totalsAt = (now: string) =>
      computeTotals({
        timeZone: LONDON,
        startedOn: "2026-03-01",
        now: at(now),
        riskReminderEnabled: true,
        ...records,
      });

    const changeDay = totalsAt("2026-03-29T02:05:00+01:00");
    expect(changeDay.today).toBe("2026-03-29");
    // Hour 2 holds the peak's two events; hour 0 holds one, and no event can read hour 1.
    expect(changeDay.peakHours).toEqual([{ hour: 2, events: 2 }]);
    expect(changeDay.riskEvents).toBe(4);
    expect(changeDay.riskReminder).toBe("01:30");
    expect(changeDay.nowMinutes).toBe(minutesOf("02:05"));
    expect(remindersDue(changeDay, { checkInReminder: false })).toEqual([
      { kind: "riskWindow", from: "01:30", until: "03:00" },
    ]);

    // 00:59 GMT is the last minute of the wall clock before the jump: still the previous hour, and
    // before the window, so nothing is due yet.
    const before = totalsAt("2026-03-29T00:59:00+00:00");
    expect(before.nowMinutes).toBe(minutesOf("00:59"));
    expect(remindersDue(before, { checkInReminder: false })).toEqual([]);
  });

  it("names the wall-clock hour of a record across the change", () => {
    // 00:30 GMT is 00:30 local before the jump; 03:30 BST is 03:30 local after it.
    expect(wallClock(at("2026-03-29T00:30:00+00:00"), LONDON).minutes).toBe(minutesOf("00:30"));
    expect(wallClock(at("2026-03-29T03:30:00+01:00"), LONDON).minutes).toBe(minutesOf("03:30"));
    // Midnight is hour 0, never 24.
    expect(wallClock(at("2026-11-28T00:00:00+03:00"), RIYADH)).toEqual({
      localDate: "2026-11-28",
      minutes: 0,
    });
  });
});

describe("the fallback title source on equal instants (GPT on #43)", () => {
  it("takes the greater versionId whatever the input order", () => {
    const when = "2026-11-27T20:00:00+03:00";
    const rows = (order: "ab" | "ba"): CheckInRecord[] => {
      const a: CheckInRecord = { ...checkIn(when, 8, ["stress"]), versionId: "assessment-v1" };
      const b: CheckInRecord = { ...checkIn(when, 8, ["stress"]), versionId: "assessment-v2" };
      const c = checkIn("2026-11-26T09:00:00+03:00", 8, ["stress"]);
      return order === "ab" ? [a, b, c] : [c, b, a];
    };
    for (const order of ["ab", "ba"] as const) {
      const result = totals("2026-11-28T12:00:00+03:00", { checkIns: rows(order) });
      expect(result.topTrigger?.key).toBe("stress");
      expect(result.topTriggerSource?.versionId, order).toBe("assessment-v2");
    }
  });

  it("applies the same rule across a lapse and a check-in", () => {
    const when = "2026-11-27T20:00:00+03:00";
    const l: LapseRecord = { ...lapse(when, "stress"), versionId: "assessment-v2" };
    const c: CheckInRecord = { ...checkIn(when, 8, ["stress"]), versionId: "assessment-v1" };
    const old = checkIn("2026-11-26T09:00:00+03:00", 8, ["stress"]);
    for (const checkIns of [
      [c, old],
      [old, c],
    ]) {
      const result = totals("2026-11-28T12:00:00+03:00", { checkIns, lapses: [l] });
      expect(result.topTriggerSource?.versionId).toBe("assessment-v2");
    }
  });
});
