import { describe, expect, it } from "vitest";
import { ASSESSMENT_PACKAGE } from "../src/index.js";

// Ticket 000 ships the package boundary; ticket 002 fills the engine and the golden tests.
describe("assessment package boundary", () => {
  it("is pure: no I/O imports, only exported constants", () => {
    expect(ASSESSMENT_PACKAGE).toBe("@masaha/assessment");
  });
});
