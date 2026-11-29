/**
 * The option a scripted run clicks when it has to answer a question without caring *which* answer:
 * the middle one, so the score lands mid-scale rather than at an extreme.
 *
 * It lives here, as one function, because it is arithmetic a test must get right and the e2e had it
 * wrong: `Math.floor(count - 1) / 2` divides *after* rounding, so an even number of choices gives a
 * fraction (`4` → `1.5`) and `locator.nth` silently matches nothing (D36 review of #22, finding 2).
 * Keeping it in one tested place means the browser run and the scripted run cannot disagree.
 *
 * For an even count the lower of the two middle options is chosen — deterministic, and still away
 * from both extremes.
 */
export function middleChoiceIndex(count: number): number {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`a choice list has a positive whole number of options, not ${count}`);
  }
  return Math.floor((count - 1) / 2);
}
