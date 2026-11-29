import { describe, expect, it } from "vitest";
import { wallDate, wallTime, zonedToInstant } from "../zoned-time";

describe("zoned wall time (tracking zone, not the browser's)", () => {
  it("round-trips in Asia/Riyadh whatever the process zone", () => {
    const ms = Date.parse("2026-11-27T21:30:00Z");
    expect(wallTime(ms, "Asia/Riyadh")).toBe("2026-11-28T00:30");
    expect(wallDate(ms, "Asia/Riyadh")).toBe("2026-11-28");
    expect(zonedToInstant("2026-11-28T00:30", "Asia/Riyadh")).toBe(ms);
    expect(zonedToInstant("2026-11-28T00:30", "America/New_York")).toBe(Date.parse("2026-11-28T05:30:00Z"));
  });

  it("handles Europe/London's 23- and 25-hour days", () => {
    expect(zonedToInstant("2026-03-29T00:30", "Europe/London")).toBe(Date.parse("2026-03-29T00:30:00Z"));
    expect(zonedToInstant("2026-03-29T03:00", "Europe/London")).toBe(Date.parse("2026-03-29T02:00:00Z"));
    // 01:30 does not exist that night: it resolves forward to 02:30 BST.
    expect(wallTime(zonedToInstant("2026-03-29T01:30", "Europe/London")!, "Europe/London")).toBe("2026-03-29T02:30");
    // 01:30 happens twice on 2026-10-25: the first (BST) one.
    expect(zonedToInstant("2026-10-25T01:30", "Europe/London")).toBe(Date.parse("2026-10-25T00:30:00Z"));
  });

  it("refuses a malformed wall time", () => {
    expect(zonedToInstant("2026-11-28 00:30", "Asia/Riyadh")).toBeNull();
  });
});
