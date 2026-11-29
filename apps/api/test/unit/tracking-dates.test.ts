import { describe, expect, it } from "vitest";
import { isStrictDate, isStrictInstant, localDate, streakCounters } from "../../src/tracking/tracking.service";

/** The calendar-date arithmetic behind the dual streak (D5, contract 0.10.0-draft getStreakSummary). */
describe("localDate", () => {
  it("splits an instant by the zone's local midnight, DST included (Europe/London)", () => {
    // 2026-03-29 is 23 hours long there (01:00 GMT → 02:00 BST), 2026-10-25 is 25 hours.
    expect(localDate(new Date("2026-03-28T23:59:00Z"), "Europe/London")).toBe("2026-03-28");
    expect(localDate(new Date("2026-03-29T00:00:00Z"), "Europe/London")).toBe("2026-03-29");
    expect(localDate(new Date("2026-03-29T22:59:00Z"), "Europe/London")).toBe("2026-03-29");
    expect(localDate(new Date("2026-03-29T23:00:00Z"), "Europe/London")).toBe("2026-03-30");
    expect(localDate(new Date("2026-10-24T22:59:00Z"), "Europe/London")).toBe("2026-10-24");
    expect(localDate(new Date("2026-10-24T23:00:00Z"), "Europe/London")).toBe("2026-10-25");
    expect(localDate(new Date("2026-10-25T23:59:00Z"), "Europe/London")).toBe("2026-10-25");
    expect(localDate(new Date("2026-10-26T00:00:00Z"), "Europe/London")).toBe("2026-10-26");
  });

  it("Riyadh midnight is 21:00 UTC", () => {
    expect(localDate(new Date("2026-11-27T20:59:59Z"), "Asia/Riyadh")).toBe("2026-11-27");
    expect(localDate(new Date("2026-11-27T21:00:00Z"), "Asia/Riyadh")).toBe("2026-11-28");
  });
});

describe("streakCounters", () => {
  it("a 23-hour and a 25-hour day each count once", () => {
    expect(streakCounters("2026-03-28", "2026-03-31", [])).toEqual({ currentStreakDays: 4, longestStreakDays: 4, totalCleanDays: 4 });
    expect(streakCounters("2026-10-24", "2026-10-27", [])).toEqual({ currentStreakDays: 4, longestStreakDays: 4, totalCleanDays: 4 });
    expect(streakCounters("2026-03-28", "2026-03-31", ["2026-03-29"])).toEqual({ currentStreakDays: 2, longestStreakDays: 2, totalCleanDays: 3 });
  });

  it("a lapse today zeroes the current streak only", () => {
    expect(streakCounters("2026-11-20", "2026-11-28", ["2026-11-28"])).toEqual({ currentStreakDays: 0, longestStreakDays: 8, totalCleanDays: 8 });
  });

  it("a lapse on startedOn", () => {
    expect(streakCounters("2026-11-20", "2026-11-28", ["2026-11-20"])).toEqual({ currentStreakDays: 8, longestStreakDays: 8, totalCleanDays: 8 });
  });

  it("several lapses on one date are one lapsed date", () => {
    expect(streakCounters("2026-11-26", "2026-11-28", ["2026-11-27", "2026-11-27"])).toEqual({ currentStreakDays: 1, longestStreakDays: 1, totalCleanDays: 2 });
  });

  it("startedOn = today with no lapse is one clean day", () => {
    expect(streakCounters("2026-11-28", "2026-11-28", [])).toEqual({ currentStreakDays: 1, longestStreakDays: 1, totalCleanDays: 1 });
  });
});

describe("strict formats (contract 0.10.1-draft)", () => {
  it.each(["2026-02-28", "2024-02-29", "2026-12-31"])("date %s is accepted", (d) => expect(isStrictDate(d)).toBe(true));
  it.each(["2026-02-29", "2026-02-30", "2026-13-01", "2026-00-10", "2026-04-31", "2026-1-01", " 2026-01-01", 20260101])(
    "date %s is refused",
    (d) => expect(isStrictDate(d)).toBe(false),
  );
  it.each(["2026-11-27T10:00:00Z", "2026-11-27t10:00:00.123z", "2026-11-27T10:00:00+03:00", "2026-11-27T23:59:59-05:30"])(
    "instant %s is accepted",
    (v) => expect(isStrictInstant(v)).toBe(true),
  );
  it.each([
    "2026-02-30T10:00:00Z",
    "2026-11-27T10:00Z",
    "2026-11-27T10:00:00",
    "2026-11-27T24:00:00Z",
    "2026-11-27T10:60:00Z",
    "2026-11-27T10:00:60Z",
    "2026-11-27T10:00:00+24:00",
    "2026-11-27 10:00:00Z",
    1764237600000,
  ])("instant %s is refused", (v) => expect(isStrictInstant(v)).toBe(false));
});
