import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildQuestionnaire } from "@masaha/assessment";
import { assessmentVersionData, toContractItem } from "@masaha/mocks";
import type {
  AssessmentAttemptDetail,
  AttemptItem,
  AttemptItems,
  Me,
  ParticipantResult,
} from "@masaha/contracts";
import { ApiError } from "@/lib/api";
import { participantApi, type ParticipantAudience } from "@/lib/participant";

/**
 * The participant screens' own logic, in jsdom: the gate drawn from the server's audience, the
 * wizard's step grouping and save, the refusals it turns into states, the labelled result, the
 * server-sourced comparison, and the promise that nothing clinical is ever kept in the browser.
 *
 * The browser run (`e2e/participant.spec.ts`) covers the same paths end to end; these tests keep the
 * behaviour covered in the jobs that cannot install a browser, which is most of CI.
 */
const participantMe: Me = {
  accountId: "mock-participant",
  name: "مشارك",
  roles: ["user"],
  permissions: [],
  pendingConsents: [],
  guest: false,
  emailVerified: true,
};

const { push, replace, router } = vi.hoisted(() => {
  const push = vi.fn();
  const replace = vi.fn();
  // One stable object, as `useRouter` returns: a fresh one per render would re-run every effect.
  return { push, replace, router: { push, replace, back: vi.fn(), refresh: vi.fn() } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/participant/attempt/attempt-1",
  useParams: () => ({ attemptId: "attempt-1" }),
  useSearchParams: () => new URLSearchParams(),
}));
/**
 * The e2e build sets `NEXT_PUBLIC_PARTICIPANT_SURFACE=on`; vitest does not, so the surface flag is
 * switched on here. Its OFF behaviour is the subject of ParticipantSurface.test.tsx.
 */
vi.mock("@/lib/participant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/participant")>()),
  PARTICIPANT_SURFACE_ENABLED: true,
}));
vi.mock("@/lib/participant-session", () => ({
  useParticipantSession: () => ({ status: "ready", me: participantMe }),
}));

import ParticipantStartPage from "@/app/participant/page";
import ParticipantAttemptPage from "@/app/participant/attempt/[attemptId]/page";
import ParticipantResultPage from "@/app/participant/result/page";
import ParticipantComparePage from "@/app/participant/compare/page";

const items: AttemptItem[] = buildQuestionnaire(assessmentVersionData, "m")
  .slice(0, 4)
  .map(toContractItem);

/** The first two items, as non-optional values (`noUncheckedIndexedAccess` is on in this repo). */
const first = items[0]!;
const second = items[1]!;

const bundle = (answers: AttemptItems["answers"] = []): AttemptItems => ({
  attemptId: "attempt-1",
  assessmentVersionId: "assessment-v0",
  items,
  answers,
  missingItemKeys: items.filter((item) => item.required).map((item) => item.itemKey),
});

/** The gate exactly as `GET /assessment/audience` serves it: questions, values and labels. */
const audience: ParticipantAudience = {
  assessmentVersionId: "assessment-v0",
  ageQuestion: "الفئة العمرية",
  sexQuestion: "الجنس",
  ageBands: [
    { value: "18-24", label: "18 إلى 24" },
    { value: "25-34", label: "25 إلى 34" },
  ],
  sex: [
    { value: "m", label: "ذكر" },
    { value: "f", label: "أنثى" },
  ],
  under18: { value: "under-18", label: "أقل من 18" },
};

const attemptDetail = (
  id: string,
  status: AssessmentAttemptDetail["status"],
): AssessmentAttemptDetail => ({
  attemptId: id,
  assessmentVersionId: "assessment-v0",
  status,
  startedAt: new Date().toISOString(),
  submittedAt: status === "submitted" ? new Date().toISOString() : null,
  previousAttemptId: id === "attempt-2" ? "attempt-1" : null,
  answeredItems: 4,
  totalItems: items.length,
  isMock: false,
});

const rule = {
  ruleId: "R12",
  title: "قاعدة من الإصدار",
  advice: "نصيحة من الإصدار",
  reason: { condition: "شرط مقروء", logic: "r.total>=50", inputs: {} },
  activatesReferral: false,
  approvalStatus: "experimental" as const,
};

type SelfGuided = Extract<ParticipantResult, { pathwayState: "SELF_GUIDED" }>;

function selfGuided(): SelfGuided {
  return {
    attemptId: "attempt-1",
    assessmentVersionId: "assessment-v0",
    stage: 2,
    // The wording of the coded fields comes from the server, verbatim (contract 0.8.0-draft).
    labels: {
      stage: "استخدام خطِر",
      distressSource: "ضعف تنظيم الانفعال والسيطرة",
      scores: {
        salience: "الانشغال الذهني",
        mood: "تعديل المزاج والهروب",
        "impact.psych": "الحالة النفسية",
      },
    },
    scores: { salience: 5, mood: 4, "impact.psych": 7, total: 42, impTotal: 7 },
    ladder: 2,
    distressSource: "dys",
    pathwayState: "SELF_GUIDED",
    matchedRules: [rule],
    plan: [
      {
        phase: 1,
        title: "المرحلة الأولى: التقييم والوعي (الأسابيع 1 إلى 4)",
        items: [{ text: "بند من الإصدار", source: "plan-v0.json" }],
      },
    ],
    referral: null,
    approvalStatus: "experimental",
  };
}

function referralResult(urgent: boolean): ParticipantResult {
  return {
    attemptId: "attempt-1",
    assessmentVersionId: "assessment-v0",
    pathwayState: "REFERRAL_ACTIVE",
    plan: null,
    referral: {
      ruleIds: ["R01"],
      texts: ["تواصل اليوم مع طبيب نفسي أو شخص تثق به."],
      urgent,
    },
    matchedRules: [{ ...rule, ruleId: "R01", activatesReferral: true }],
    approvalStatus: "experimental",
  };
}

describe("participant gate", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    push.mockClear();
    replace.mockClear();
    vi.spyOn(participantApi, "attempts").mockResolvedValue([]);
    vi.spyOn(participantApi, "audience").mockResolvedValue(audience);
  });

  it("renders the server's questions, values and labels verbatim", async () => {
    render(<ParticipantStartPage />);
    expect(await screen.findByText(audience.ageQuestion)).toBeVisible();
    expect(screen.getByText(audience.sexQuestion)).toBeVisible();
    for (const choice of [...audience.ageBands, audience.under18]) {
      expect(screen.getByTestId(`gate-age-${choice.value}`)).toBeDefined();
      expect(screen.getByText(choice.label)).toBeVisible();
    }
    for (const choice of audience.sex)
      expect(screen.getByTestId(`gate-sex-${choice.value}`)).toBeDefined();
  });

  it("starts with the assessmentVersionId the gate was drawn from", async () => {
    const start = vi
      .spyOn(participantApi, "start")
      .mockResolvedValue(attemptDetail("attempt-9", "in_progress"));
    render(<ParticipantStartPage />);
    await screen.findByText(audience.ageQuestion);
    fireEvent.click(screen.getByTestId("gate-age-25-34"));
    fireEvent.click(screen.getByTestId("gate-sex-m"));
    fireEvent.click(screen.getByTestId("gate-start"));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]![0]).toEqual({
      assessmentVersionId: "assessment-v0",
      ageBand: "25-34",
      sex: "m",
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/participant/attempt/attempt-9"));
  });

  it("re-draws the gate on 409 AUDIENCE_STALE and never resubmits on its own", async () => {
    const start = vi
      .spyOn(participantApi, "start")
      .mockRejectedValue(
        new ApiError(409, {
          type: "about:blank",
          title: "stale",
          status: 409,
          code: "AUDIENCE_STALE",
        }),
      );
    const audienceAgain = vi.spyOn(participantApi, "audience").mockResolvedValue({
      ...audience,
      assessmentVersionId: "assessment-v1",
      ageBands: [{ value: "25-34", label: "25 إلى 34" }],
    });
    render(<ParticipantStartPage />);
    await screen.findByText(audience.ageQuestion);
    fireEvent.click(screen.getByTestId("gate-age-25-34"));
    fireEvent.click(screen.getByTestId("gate-sex-m"));
    fireEvent.click(screen.getByTestId("gate-start"));

    // The notice explains it; the audience is read again and the choices are cleared.
    expect(await screen.findByText(/نُشر إصدار جديد/)).toBeVisible();
    await waitFor(() => expect(audienceAgain).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("gate-start")).toBeDisabled());
    // Exactly one start: nothing is retried behind the participant's back.
    expect(start).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it("ends the flow on 403 UNDER_18 without storing anything", async () => {
    vi.spyOn(participantApi, "start").mockRejectedValue(
      new ApiError(403, { type: "about:blank", title: "under 18", status: 403, code: "UNDER_18" }),
    );
    render(<ParticipantStartPage />);
    await screen.findByText(audience.ageQuestion);
    fireEvent.click(screen.getByTestId("gate-age-under-18"));
    fireEvent.click(screen.getByTestId("gate-start"));
    expect(await screen.findByTestId("participant-under18")).toBeVisible();
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe("participant questionnaire", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    push.mockClear();
    replace.mockClear();
    vi.spyOn(participantApi, "items").mockResolvedValue(bundle());
  });

  it("renders the API's own question text and saves the answers it collected", async () => {
    const save = vi.spyOn(participantApi, "saveAnswers").mockResolvedValue(bundle());
    render(<ParticipantAttemptPage />);

    // The text is the pinned version's, verbatim — the client never writes clinical copy.
    expect(await screen.findByText(first.text)).toBeVisible();
    for (const item of items) expect(screen.getByText(item.text)).toBeVisible();

    for (const item of items) {
      const field = screen.getByTestId(`item-${item.itemKey}`);
      const label = field.querySelector("label");
      expect(label).not.toBeNull();
      fireEvent.click(label!);
    }
    fireEvent.click(screen.getByTestId("submit-answers"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const call = save.mock.calls[0];
    expect(call).toBeDefined();
    const [attemptId, answers] = call!;
    expect(attemptId).toBe("attempt-1");
    expect(answers.map((answer) => answer.itemKey)).toEqual(items.map((item) => item.itemKey));
    expect(answers[0]?.value).toBe(1); // the version's own scale minimum
  });

  it("turns a closed attempt into the state that offers a new one", async () => {
    vi.spyOn(participantApi, "saveAnswers").mockRejectedValue(
      new ApiError(409, {
        type: "about:blank",
        title: "closed",
        status: 409,
        code: "ATTEMPT_CLOSED",
      }),
    );
    render(<ParticipantAttemptPage />);
    await screen.findByText(first.text);
    for (const item of items) {
      fireEvent.click(screen.getByTestId(`item-${item.itemKey}`).querySelector("label")!);
    }
    fireEvent.click(screen.getByTestId("submit-answers"));
    expect(await screen.findByTestId("participant-closed")).toBeVisible();
    expect(screen.getByRole("button", { name: "ابدأ محاولة جديدة" })).toBeVisible();
  });

  it("reads the answered keys off ATTEMPT_INCOMPLETE instead of trusting a local count", async () => {
    vi.spyOn(participantApi, "saveAnswers").mockResolvedValue(bundle());
    vi.spyOn(participantApi, "submit").mockRejectedValue(
      new ApiError(409, {
        type: "about:blank",
        title: "incomplete",
        status: 409,
        code: "ATTEMPT_INCOMPLETE",
        items: [second.itemKey],
      }),
    );
    render(<ParticipantAttemptPage />);
    await screen.findByText(first.text);
    for (const item of items) {
      fireEvent.click(screen.getByTestId(`item-${item.itemKey}`).querySelector("label")!);
    }
    fireEvent.click(screen.getByTestId("submit-answers"));
    expect(await screen.findByText("بقيت 1 أسئلة بلا إجابة.")).toBeVisible();
    // It stays on the questionnaire: nothing was submitted.
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("participant result", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    push.mockClear();
    replace.mockClear();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("renders the stage, the distress source and each dimension under the server's label", async () => {
    vi.spyOn(participantApi, "result").mockResolvedValue(selfGuided());
    render(<ParticipantResultPage />);

    expect(await screen.findByTestId("participant-stage")).toHaveTextContent("استخدام خطِر");
    expect(screen.getByTestId("participant-distress")).toHaveTextContent(
      "ضعف تنظيم الانفعال والسيطرة",
    );
    const scores = screen.getByTestId("participant-scores").textContent ?? "";
    expect(scores).toContain("الانشغال الذهني");
    expect(scores).toContain("تعديل المزاج والهروب");
    expect(scores).toContain("الحالة النفسية");
    // A score without a label gets no title from the client: the totals are not invented here.
    expect(scores).not.toContain("42");
    expect(screen.getByTestId("participant-plan")).toBeVisible();
    expect(screen.getByText("بند من الإصدار")).toBeVisible();
  });

  it("shows the referral with no plan, no profile and the reference's own words", async () => {
    vi.spyOn(participantApi, "result").mockResolvedValue(referralResult(true));
    render(<ParticipantResultPage />);

    const referral = await screen.findByTestId("participant-referral");
    expect(referral.textContent).toContain("تواصل اليوم مع طبيب نفسي أو شخص تثق به.");
    expect(screen.queryByTestId("participant-plan")).toBeNull();
    expect(screen.queryByTestId("participant-profile")).toBeNull();
    // The urgent flag is emphasis only: it is a data attribute, not a sentence.
    expect(referral.getAttribute("data-urgent")).toBe("true");
  });

  it("never changes a referral's wording with its urgency flag", async () => {
    vi.spyOn(participantApi, "result").mockResolvedValue(referralResult(true));
    const { unmount } = render(<ParticipantResultPage />);
    const urgentText = (await screen.findByTestId("participant-referral")).textContent;
    unmount();

    vi.spyOn(participantApi, "result").mockResolvedValue(referralResult(false));
    render(<ParticipantResultPage />);
    const calmText = (await screen.findByTestId("participant-referral")).textContent;
    expect(calmText).toEqual(urgentText);
  });

  it("starts a reassessment without keeping the previous result in the browser", async () => {
    const result = selfGuided();
    vi.spyOn(participantApi, "result").mockResolvedValue(result);
    vi.spyOn(participantApi, "reassess").mockResolvedValue(
      attemptDetail("attempt-2", "in_progress"),
    );
    render(<ParticipantResultPage />);
    await screen.findByTestId("participant-profile");
    fireEvent.click(screen.getByTestId("reassess"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/participant/attempt/attempt-2"));

    // The whole point of D36: the comparison reads both attempts from the API, so nothing clinical
    // leaves the server for browser storage.
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("استخدام خطِر");
  });
});

describe("participant comparison", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.spyOn(participantApi, "attempts").mockResolvedValue([
      attemptDetail("attempt-2", "submitted"),
      attemptDetail("attempt-1", "submitted"),
    ]);
  });

  it("reads both profiles back from the API and compares them", async () => {
    const previous = { ...selfGuided(), attemptId: "attempt-1" };
    const latest = {
      ...selfGuided(),
      attemptId: "attempt-2",
      labels: { ...selfGuided().labels, stage: "استخدام قهري محتمل" },
      matchedRules: [rule],
    };
    const byAttempt = vi
      .spyOn(participantApi, "attemptResult")
      .mockImplementation(async (attemptId: string) =>
        attemptId === "attempt-2" ? latest : previous,
      );
    render(<ParticipantComparePage />);

    await screen.findByTestId("participant-compare");
    expect(byAttempt.mock.calls.map(([id]) => id).sort()).toEqual(["attempt-1", "attempt-2"]);
    expect(screen.getByTestId("participant-compare-previous").textContent).toContain(
      "المحاولة السابقة",
    );
    expect(screen.getByTestId("participant-compare-latest").textContent).toContain(
      "استخدام قهري محتمل",
    );
    expect(screen.getByTestId("participant-compare-rules")).toBeVisible();
  });

  it("shows no comparison once the live pathway turns an attempt into the referral variant", async () => {
    vi.spyOn(participantApi, "attemptResult").mockResolvedValue(referralResult(true));
    render(<ParticipantComparePage />);
    expect(await screen.findByText(/لا مقارنة بعد هذه النتيجة/)).toBeVisible();
    expect(screen.queryByTestId("participant-compare")).toBeNull();
  });

  it("says there is nothing to compare when the earlier attempt has no result", async () => {
    vi.spyOn(participantApi, "attempts").mockResolvedValue([
      attemptDetail("attempt-2", "submitted"),
      attemptDetail("attempt-1", "in_progress"),
    ]);
    vi.spyOn(participantApi, "attemptResult").mockRejectedValue(
      new ApiError(409, {
        type: "about:blank",
        title: "no result",
        status: 409,
        code: "ATTEMPT_NOT_SUBMITTED",
      }),
    );
    render(<ParticipantComparePage />);
    expect(await screen.findByText(/لا محاولة سابقة محفوظة/)).toBeVisible();
  });

  /**
   * The #22 blocker, as a test: A submits and finishes, then B signs in on the same tab. Nothing of
   * A may survive — not in the DOM, not in `localStorage`, not in `sessionStorage`.
   */
  it("shows nothing of another account after it signs in on the same tab", async () => {
    const aResult = {
      ...selfGuided(),
      labels: { ...selfGuided().labels, stage: "اسم مرحلة الحساب أ" },
    };
    vi.spyOn(participantApi, "result").mockResolvedValue(aResult);
    vi.spyOn(participantApi, "attempts").mockResolvedValue([
      attemptDetail("attempt-1", "submitted"),
    ]);
    const first = render(<ParticipantResultPage />);
    expect(await screen.findByTestId("participant-stage")).toHaveTextContent("اسم مرحلة الحساب أ");
    first.unmount();

    // Account B: no submitted attempt of its own, so the result endpoint answers 404.
    vi.spyOn(participantApi, "result").mockRejectedValue(
      new ApiError(404, {
        type: "about:blank",
        title: "no submitted attempt",
        status: 404,
      }),
    );
    vi.spyOn(participantApi, "attempts").mockResolvedValue([]);
    render(<ParticipantResultPage />);

    expect(await screen.findByText(/نكمل من حيث توقفت|لم تُكمل/)).toBeTruthy();
    expect(screen.queryByTestId("participant-stage")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("اسم مرحلة الحساب أ");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});
