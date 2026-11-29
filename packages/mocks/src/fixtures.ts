/**
 * Mock fixtures for the review build. Everything here is derived from
 * `data/assessment-v0.json` demo cases through the pure engine — the mocked API therefore returns
 * the same numbers, fired rules and plan a real server would (never hand-written clinical text).
 */
import { CONSENT_TEXTS, requiredConsentKeys, evaluate, expandDemoCase } from "@masaha/assessment";
import type {
  AssessmentVersionData,
  CompressedDemoCase,
  MatchedRule as EngineRule,
} from "@masaha/assessment";
import type {
  Attempt,
  CaseResult,
  ConsentText,
  InviteSummary,
  MatchedRule,
  Me,
  MockCase,
  ReviewComment,
} from "@masaha/contracts";
// Import attribute so the built package also loads in plain Node ESM (bundlers accept it too).
import data from "./data/assessment-v0.json" with { type: "json" };
import additions from "./data/assessment-v1.additions.json" with { type: "json" };

export const MOCK_VERSION = "assessment-v0";
export const MOCK_EXERCISE_VERSION = "assessment-v1";
const versionData = data as unknown as AssessmentVersionData;
export const assessmentV1Data = {
  ...versionData,
  ...(additions as Record<string, unknown>),
} as AssessmentVersionData;

/** Mock cases are the seed's four demo cases, labelled exactly as the seed labels them. */
export const mockCases: MockCase[] = (versionData.demoCases ?? []).map((demoCase, index) => ({
  caseId: `case-${index}`,
  label: demoCase.n,
  isMock: true,
}));

const demoCase = (caseId: string, versionData: AssessmentVersionData): CompressedDemoCase => {
  const index = Number(caseId.replace(/^case-/, ""));
  const found = (versionData.demoCases ?? [])[index];
  if (!Number.isInteger(index) || !found) throw new Error(`unknown mock case: ${caseId}`);
  return found;
};

export const consentTexts: ConsentText[] = CONSENT_TEXTS.map((c) => ({ ...c }));

type MockAttempt = Attempt & { mockCaseId?: string };

export interface MockSession {
  me: Me;
  /** Attempts started in this session (the reviewer's own only — isolation is part of AT-01). */
  attempts: MockAttempt[];
  comments: ReviewComment[];
  invites: InviteSummary[];
}

export function createSession(): MockSession {
  return {
    me: {
      accountId: "mock-reviewer",
      name: "مراجع تجريبي",
      roles: ["reviewer"],
      permissions: ["review.comment"],
      pendingConsents: requiredConsentKeys(["reviewer"]),
      guest: false,
      emailVerified: true,
    },
    attempts: [],
    comments: [],
    invites: [],
  };
}

/** The reviewer's result for an attempt, shaped exactly like `GET /attempts/{id}/result`. */
export function resultFor(
  attempt: MockAttempt,
  pinned: AssessmentVersionData = versionData,
): CaseResult {
  const data = demoCase(attempt.mockCaseId ?? "case-0", pinned);
  const evaluation = evaluate(pinned, expandDemoCase(pinned, data));
  const toContract = (rule: EngineRule | MatchedRule): MatchedRule => ({
    ruleId: rule.ruleId,
    title: rule.title,
    advice: rule.advice,
    reason: rule.reason,
    activatesReferral: rule.activatesReferral,
    approvalStatus: rule.approvalStatus,
  });

  return {
    attemptId: attempt.attemptId,
    assessmentVersionId: attempt.assessmentVersionId,
    stage: evaluation.profile.stage as 1 | 2 | 3,
    scores: scoresOf(evaluation.profile as unknown as Record<string, unknown>),
    ladder: evaluation.profile.ladder,
    distressSource: evaluation.profile.path as CaseResult["distressSource"],
    matchedRules: evaluation.rawMatchedRules.map(toContract),
    // Reviewers also receive the raw list (contract); participants would get it omitted.
    rawMatchedRules: evaluation.rawMatchedRules.map(toContract),
    plan: evaluation.plan,
    referral: evaluation.referral,
    pathwayState: evaluation.pathwayState,
    approvalStatus: "experimental",
  };
}

/** Flat score map, matching what the API emits (dimensions, impact.<domain>, totals). */
function scoresOf(profile: Record<string, unknown>): Record<string, number> {
  const scores: Record<string, number> = {};
  for (const [key, value] of Object.entries((profile.by as Record<string, number>) ?? {})) {
    scores[key] = value;
  }
  for (const [key, value] of Object.entries((profile.imp as Record<string, number>) ?? {})) {
    scores[`impact.${key}`] = value;
  }
  for (const key of ["total", "impTotal", "dys", "icdN", "mi", "esc", "session"]) {
    const value = profile[key];
    if (typeof value === "number") scores[key] = value;
  }
  return scores;
}

export { versionData as assessmentVersionData };
