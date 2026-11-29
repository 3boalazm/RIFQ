import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";

/** ARENA-012b: the session limits are validated at start-up, never silently NaN or inverted. */
describe("session limits configuration", () => {
  it("defaults: 12 h absolute, 30 min idle", () => {
    const config = loadConfig({});
    expect(config.sessionTtlHours).toBe(12);
    expect(config.sessionIdleMinutes).toBe(30);
  });

  it("accepts whole values with the idle window inside the absolute one", () => {
    const config = loadConfig({ SESSION_TTL_HOURS: "8", SESSION_IDLE_MINUTES: "480" });
    expect([config.sessionTtlHours, config.sessionIdleMinutes]).toEqual([8, 480]);
  });

  it.each([
    [{ SESSION_IDLE_MINUTES: "abc" }, "SESSION_IDLE_MINUTES"],
    [{ SESSION_IDLE_MINUTES: "0" }, "SESSION_IDLE_MINUTES"],
    [{ SESSION_IDLE_MINUTES: "2.5" }, "SESSION_IDLE_MINUTES"],
    [{ SESSION_TTL_HOURS: "1", SESSION_IDLE_MINUTES: "61" }, "SESSION_IDLE_MINUTES"],
    [{ SESSION_TTL_HOURS: "0" }, "SESSION_TTL_HOURS"],
    [{ SESSION_TTL_HOURS: "x" }, "SESSION_TTL_HOURS"],
  ])("refuses %j", (env, name) => {
    expect(() => loadConfig(env)).toThrow(name);
  });
});
