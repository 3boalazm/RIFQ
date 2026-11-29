/**
 * MSW handlers for the review build. Fixtures are built only from `data/assessment-v0.json`
 * demo cases — never from real user data (AGENTS §3).
 */
import type { Health, Me } from "@masaha/contracts";

export const healthFixture = (status: "ok" | "not_ready" = "ok"): Health => ({
  status,
  version: "mock",
  migrations: status === "ok" ? "match" : "unknown",
});

export const reviewerFixture: Me = {
  accountId: "mock-reviewer",
  name: "مراجع تجريبي",
  roles: ["reviewer"],
  permissions: ["review.comment"],
  pendingConsents: [],
  guest: false,
  emailVerified: true,
};

export {
  createHandlers,
  MOCK_CSRF_COOKIE,
  MOCK_CSRF_VALUE,
  MOCK_INVITE,
  MOCK_PARTICIPANT,
} from "./handlers.js";
export type { HandlerOptions } from "./handlers.js";
export type { MockSession } from "./fixtures.js";
export { toContractItem } from "./participant.js";
export {
  MOCK_VERSION,
  assessmentVersionData,
  consentTexts,
  createSession,
  mockCases,
  resultFor,
} from "./fixtures.js";
