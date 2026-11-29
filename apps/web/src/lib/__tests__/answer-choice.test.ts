import { describe, expect, it } from "vitest";
import { middleChoiceIndex } from "@/lib/answer-choice";

/**
 * D36 review of #22, finding 2. The e2e answered each question with
 * `Math.floor(count - 1) / 2`, which divides after rounding: an even count produced `1.5`, and the
 * click landed on no element at all (a passing-looking step that answered nothing).
 */
describe("middleChoiceIndex", () => {
  it("stays a whole number for an even count of options", () => {
    for (const count of [2, 4, 6, 8, 10]) {
      const index = middleChoiceIndex(count);
      expect(Number.isInteger(index), `count ${count} gave ${index}`).toBe(true);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(count);
    }
    // The lower of the two middle options, so the answer is away from both extremes.
    expect([2, 4, 6].map(middleChoiceIndex)).toEqual([0, 1, 2]);
  });

  it("picks the true middle for an odd count", () => {
    expect([1, 3, 5, 7].map(middleChoiceIndex)).toEqual([0, 1, 2, 3]);
  });

  it("never points outside the list it was given", () => {
    for (const count of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(middleChoiceIndex(count)).toBeLessThan(count);
    }
  });

  it("refuses a count that cannot describe a choice list", () => {
    for (const count of [0, -1, 2.5, Number.NaN]) {
      expect(() => middleChoiceIndex(count)).toThrow(RangeError);
    }
  });
});
