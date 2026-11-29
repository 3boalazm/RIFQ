/**
 * The read clock, as a provider token.
 *
 * Pattern insights are defined against "now" (only records whose `occurredAt` has come count, and
 * the reminders are due by the current wall-clock time), and the contract requires the DST tests to
 * stand on Europe/London's two change days. A change day is not within the last 28 days of most
 * calendar days, so the tests must be able to place the server's clock on it instead of waiting for
 * the calendar: the module provides the real clock, a test overrides this token.
 */
export const CLOCK = "masaha:clock";

export type Clock = () => Date;

export const systemClock: Clock = () => new Date();
