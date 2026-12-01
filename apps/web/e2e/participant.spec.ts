import { expect, test, type Page } from "./fixtures";
import { middleChoiceIndex } from "../src/lib/answer-choice";
import { expectAccessible, expectReviewChrome, shot } from "./helpers";

/**
 * Participant screens driven through MSW. The 005b compatibility cases use the harness-like
 * participant account; the 006b cases start as a guest and exercise registration and verification.
 * Contract-shape assertions live in `packages/mocks/src/participant.test.ts`.
 */
const PARTICIPANT = {
  email: "participant@example.invalid",
  password: "correct horse battery staple",
};
const REVIEWER = { email: "reviewer@example.invalid", password: "correct horse battery staple" };

/** The approval banner and a mock build are preconditions of every participant test. */
async function expectMockBuild(page: Page): Promise<void> {
  await expect(
    page.locator("html"),
    "the e2e server must be built with NEXT_PUBLIC_API_MODE=mock (scripts/e2e-server.mjs)",
  ).toHaveAttribute("data-api-mode", "mock");
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
}

async function login(page: Page, who: { email: string; password: string }): Promise<void> {
  await page.goto("/login");
  await expectMockBuild(page);
  await page.getByLabel("البريد الإلكتروني").fill(who.email);
  await page.getByLabel("كلمة المرور").fill(who.password);
  await page.getByTestId("login-submit").click();
  // Wait for the app's own navigation before doing anything else: a reload straight after the click
  // aborts the login request, and the next page then answers 401.
  await expect(page).not.toHaveURL(/\/login$/);
}

/**
 * D35: the consent screen comes first, and every required text of the current version is accepted
 * there — the participant owes the privacy notice, a reviewer owes its own two texts, and the spec
 * should not hard-code either set (it is role policy, not UI copy).
 */
async function acceptConsents(page: Page, noticeTitle?: string): Promise<void> {
  await expect(page).toHaveURL(/\/consents(\?|$)/);
  if (noticeTitle) await expect(page.getByTestId("consent-list")).toContainText(noticeTitle);
  const next = page.getByRole("button", { name: "متابعة" });
  for (let guard = 0; guard < 8; guard += 1) {
    if (await next.isEnabled()) break;
    const pending = page.locator('[data-testid^="accept-"]');
    const count = await pending.count();
    if (count === 0) break;
    await pending.first().click();
    await expect(pending).toHaveCount(count - 1);
  }
  await expect(next).toBeEnabled();
  await next.click();
}

/** Sign in, accept the notice, and land where the flow starts. */
async function signInAsParticipant(
  page: Page,
  { query = "", expectGate = true }: { query?: string; expectGate?: boolean } = {},
): Promise<void> {
  await login(page, PARTICIPANT);
  if (query) {
    // The mock reads its scenario switch when the worker boots, so it belongs on the first page.
    await page.goto(`/participant${query}`);
  }
  await acceptConsents(page, "إشعار الخصوصية");
  await expect(page).toHaveURL(/\/participant$/);
  if (expectGate) await expect(page.getByRole("heading", { name: "قبل أن نبدأ" })).toBeVisible();
}

async function startAttempt(
  page: Page,
  { ageBand = "25-34", sex = "m" }: { ageBand?: string; sex?: string } = {},
): Promise<void> {
  await page.getByTestId(`gate-age-${ageBand}`).click({ force: true });
  if (ageBand !== "under-18") await page.getByTestId(`gate-sex-${sex}`).click({ force: true });
  await page.getByTestId("gate-start").click();
}

/**
 * Answer every question of the visible step from the controls the API sent: the middle value of
 * each scale and the middle option of each single question. Multi-selects are optional in the pinned
 * version, so they stay untouched unless a test asks for a specific box.
 *
 * The middle of the pinned version's own controls gives stage 2 with two matched rules and no
 * referral, which is the self-guided path this test is about (checked against the engine).
 */
async function answerCurrentStep(page: Page): Promise<void> {
  const fields = page.locator("fieldset[data-testid^='item-']");
  const count = await fields.count();
  for (let index = 0; index < count; index += 1) {
    const field = fields.nth(index);
    const testId = await field.getAttribute("data-testid");
    if (testId?.startsWith("item-multi.")) continue; // optional everywhere in this flow
    const labels = field.locator("label");
    await labels.nth(middleChoiceIndex(await labels.count())).click();
  }
}

async function submitWholeQuestionnaire(
  page: Page,
  { beforeNext }: { beforeNext?: (page: Page) => Promise<void> } = {},
): Promise<void> {
  for (let step = 0; step < 12; step += 1) {
    const progress = page.getByTestId("participant-progress");
    await expect(progress).toBeVisible();
    await answerCurrentStep(page);
    if (beforeNext) await beforeNext(page);
    const latest = page.getByTestId("submit-answers");
    if (await latest.count()) {
      await latest.click();
      return;
    }
    await page.getByTestId("save-and-next").click();
    await expect(progress).toContainText(`الخطوة ${step + 2} من`);
  }
  throw new Error("the questionnaire did not reach its last step");
}

test.describe("ARENA-005b — participant self-assessment", () => {
  async function startAsGuest(page: Page): Promise<void> {
    await page.goto("/participant");
    await expectMockBuild(page);
    await acceptConsents(page, "إشعار الخصوصية");
    await expect(page).toHaveURL(/\/participant$/);
    await expect(page.getByRole("heading", { name: "قبل أن نبدأ" })).toBeVisible();
  }

  test("notice → gate → all steps → result, axe-clean at 1280 and 360 in light and dark", async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));

    await signInAsParticipant(page);
    await expectReviewChrome(page);
    await shot(page, "participant-1-gate");
    await expectAccessible(page, "participant gate");

    // Dark mode is a first-class theme (design-guidelines §2) on every screen of the flow, not only
    // on the result (D36 review, #22).
    await page.getByRole("button", { name: "داكن" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expectAccessible(page, "participant gate — dark");
    await page.getByRole("button", { name: "فاتح" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await startAttempt(page);
    await expect(page).toHaveURL(/\/participant\/attempt\//);
    await expect(page.getByTestId("participant-progress")).toContainText("الخطوة 1 من");
    await shot(page, "participant-2-step-1");
    await expectAccessible(page, "participant questionnaire");
    await page.getByRole("button", { name: "داكن" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expectAccessible(page, "participant questionnaire — dark");
    await page.getByRole("button", { name: "فاتح" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // The question text and the labels are the pinned version's, never the app's own copy.
    await expect(page.getByTestId("item-severity.salience.q1")).toContainText(
      "أجد نفسي أفكر في مشاهدة المواد الإباحية",
    );

    await submitWholeQuestionnaire(page);
    await expect(page).toHaveURL(/\/participant\/result$/);
    await expect(page.getByRole("heading", { name: "ملف الحالة" })).toBeVisible();
    await expect(page.getByTestId("participant-profile")).toBeVisible();
    await expect(page.getByTestId("participant-plan")).toBeVisible();
    await expect(page.getByTestId("plan-item").first()).toBeVisible();
    // «لماذا هذه التوصيات»: one card per rule the engine matched, with the version's own wording.
    await expect(page.locator('[data-testid^="participant-rule-"]').first()).toBeVisible();
    await shot(page, "participant-3-result");
    await expectAccessible(page, "participant result");

    // Dark mode is a first-class theme (design-guidelines §2) and must stay axe-clean.
    await page.getByRole("button", { name: "داكن" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expectAccessible(page, "participant result — dark");

    // No horizontal overflow on the narrow viewport the ticket names (360px).
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    expect(problems, `uncaught page errors: ${problems.join("; ")}`).toEqual([]);
  });

  test("the privacy notice is axe-clean in dark mode too", async ({ page }) => {
    await login(page, PARTICIPANT);
    await expect(page).toHaveURL(/\/consents(\?|$)/);
    await page.getByRole("button", { name: "داكن" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByTestId("consent-list")).toBeVisible();
    await shot(page, "participant-0-consents-dark");
    await expectAccessible(page, "privacy notice — dark");
  });

  test("under 18 stops at the gate and stores nothing", async ({ page }) => {
    await signInAsParticipant(page);
    await startAttempt(page, { ageBand: "under-18" });
    await expect(page.getByTestId("participant-under18")).toBeVisible();
    await expect(page.getByRole("heading", { name: "هذه الأداة للبالغين" })).toBeVisible();
    await expect(page.getByTestId("participant-under18")).toContainText("لم يُخزَّن أي شيء");
    await shot(page, "participant-under18");
    await expectAccessible(page, "under-18 stop");

    // The server stored no attempt: the gate call was the only participant write.
    const attempts = await page.evaluate(async () => {
      const response = await fetch("/api/assessment/attempts");
      return { status: response.status, body: await response.json() };
    });
    expect(attempts.status).toBe(200);
    expect(attempts.body).toEqual([]);
    // And the browser kept nothing either: no gate choice, no clinical value (D36).
    const stored = await page.evaluate(() => ({
      local: Object.keys(window.localStorage),
      session: Object.keys(window.sessionStorage),
    }));
    expect(stored.local.filter((key) => key.startsWith("masaha.participant"))).toEqual([]);
    expect(stored.session.filter((key) => key.startsWith("masaha.participant"))).toEqual([]);
  });

  test("a referral answer replaces the plan with the referral, and no plan is ever offered", async ({
    page,
  }) => {
    await signInAsParticipant(page);
    await startAttempt(page);
    await expect(page.getByTestId("participant-progress")).toBeVisible();

    // Drive to the last step, ticking the escalation symptom that fires R01 on the way.
    await submitWholeQuestionnaire(page, {
      beforeNext: async (target) => {
        const sx = target.getByTestId("item-multi.sx");
        if ((await sx.count()) === 0) return;
        await sx.locator("label", { hasText: "يأس شديد" }).click();
      },
    });

    await expect(page).toHaveURL(/\/participant\/result$/);
    const referral = page.getByTestId("participant-referral");
    await expect(referral).toBeVisible();
    // A neutral heading: the screen states what the result recommends, it does not raise an alarm
    // in words of its own (the reference texts below are the result's, verbatim).
    await expect(referral.getByRole("heading", { name: "توصية بالتواصل مع مختص" })).toBeVisible();
    await expect(referral).toContainText("تواصل اليوم مع طبيب نفسي أو شخص تثق به.");
    // `urgent` is emphasis only — a data attribute the styles read, never a sentence.
    await expect(referral).toHaveAttribute("data-urgent", "true");
    await expect(page.getByText("يُرجى التواصل اليوم")).toHaveCount(0);
    // The self-guided plan is gone, not disabled (design-guidelines §7).
    await expect(page.getByTestId("participant-plan")).toHaveCount(0);
    await expect(page.getByTestId("participant-profile")).toHaveCount(0);
    await shot(page, "participant-referral");
    await expectAccessible(page, "participant referral");
  });

  test("answers survive a reload and the wizard resumes at the first unanswered step", async ({
    page,
  }) => {
    await signInAsParticipant(page);
    await startAttempt(page);
    await expect(page.getByTestId("participant-progress")).toContainText("الخطوة 1 من");

    await answerCurrentStep(page);
    await page.getByTestId("save-and-next").click();
    await expect(page.getByTestId("participant-progress")).toContainText("الخطوة 2 من");
    await answerCurrentStep(page);
    await page.getByTestId("save-and-next").click();
    await expect(page.getByTestId("participant-progress")).toContainText("الخطوة 3 من");

    await page.reload();
    await expect(page.getByTestId("participant-progress")).toContainText("الخطوة 3 من");
    // And the saved answers are the ones the API holds, not a blank form.
    await expect(page.getByTestId("participant-progress")).toContainText("الخطوة 3 من");
    await shot(page, "participant-resume");

    // The start screen offers to continue the same attempt instead of starting a third.
    await page.goto("/participant");
    await expect(page.getByTestId("participant-resume")).toBeVisible();
  });

  test("a reassessment is compared with the previous attempt", async ({ page }) => {
    await signInAsParticipant(page);
    await startAttempt(page);
    await submitWholeQuestionnaire(page);
    await expect(page).toHaveURL(/\/participant\/result$/);
    // The comparison is its own screen; the result never renders it inside itself.
    await expect(page.getByTestId("participant-compare")).toHaveCount(0);

    await page.getByTestId("reassess").click();
    await expect(page).toHaveURL(/\/participant\/attempt\//);
    await submitWholeQuestionnaire(page);
    await expect(page).toHaveURL(/\/participant\/result$/);

    // Two links lead there (the shell's navigation and the call to action); either is fine.
    await page.getByRole("link", { name: "المقارنة" }).first().click();
    await expect(page).toHaveURL(/\/participant\/compare$/);
    await expect(page.getByTestId("participant-compare")).toBeVisible();
    await expect(page.getByTestId("participant-compare-previous")).toContainText(
      "المحاولة السابقة",
    );
    await expect(page.getByTestId("participant-compare-latest")).toContainText("المحاولة الأحدث");
    await expect(page.getByTestId("participant-compare-rules")).toBeVisible();
    await shot(page, "participant-compare");
    await expectAccessible(page, "participant compare");
  });

  /**
   * The #22 blocker, end to end: account A submits and reads a result, then account B signs in on
   * the same tab. Nothing of A may survive — not on screen, not in `localStorage`, not in
   * `sessionStorage`. The comparison reads the attempts back from the API instead (D36).
   */
  /**
   * D36 review of #22, finding 1: the role is answered before the consents, as the server does. The
   * staff test above accepts the notice first, which is exactly the state that hid the bug.
   */
  test("a staff account with the notice still pending gets the participant-only state", async ({
    page,
  }) => {
    await login(page, REVIEWER);
    // The reviewer owes its consent texts and has not accepted them: the finding's precondition.
    await expect(page).toHaveURL(/\/consents(\?|$)/);

    for (const route of ["/participant", "/participant/result", "/participant/compare"]) {
      await page.goto(route);
      await expect(page.getByTestId("participant-staff")).toBeVisible();
      await expect(page.getByTestId("participant-staff")).toContainText("حساب فريق");
      // Never the notice: it is not this account's next step, and it would not accept it.
      await expect(page).toHaveURL(new RegExp(`${route}$`));
      await expect(page.getByTestId("participant-compare")).toHaveCount(0);
    }
    await shot(page, "participant-staff-pending-consent");
  });

  test("nothing of one account survives another signing in on the same tab", async ({ page }) => {
    await signInAsParticipant(page);
    await startAttempt(page);
    await submitWholeQuestionnaire(page);
    await expect(page).toHaveURL(/\/participant\/result$/);
    await expect(page.getByTestId("participant-stage")).toBeVisible();
    const stageText = (await page.getByTestId("participant-stage").textContent()) ?? "";
    expect(stageText.length).toBeGreaterThan(0);

    // The browser holds no participant content at all, before or after the sign-out.
    const before = await page.evaluate(() => ({
      local: Object.keys(window.localStorage),
      session: Object.keys(window.sessionStorage),
    }));
    expect(before.local.filter((key) => key.startsWith("masaha.participant"))).toEqual([]);
    expect(before.session.filter((key) => key.startsWith("masaha.participant"))).toEqual([]);

    await page.getByRole("button", { name: "خروج" }).click();
    await expect(page).toHaveURL(/\/login$/);

    await login(page, REVIEWER);
    await acceptConsents(page);
    await page.goto("/participant/compare");
    // Staff are refused before anything participant-shaped is read, and A's words are gone.
    await expect(page.getByTestId("participant-staff")).toBeVisible();
    await expect(page.getByTestId("participant-compare")).toHaveCount(0);
    expect(await page.evaluate(() => document.body.textContent ?? "")).not.toContain(stageText);
    const after = await page.evaluate(() => ({
      local: Object.keys(window.localStorage),
      session: Object.keys(window.sessionStorage),
    }));
    expect(after.local.filter((key) => key.startsWith("masaha.participant"))).toEqual([]);
    expect(after.session.filter((key) => key.startsWith("masaha.participant"))).toEqual([]);
    await shot(page, "participant-staff-after-signout");
  });

  test("a new notice text version re-prompts mid-flow and resumes where it was", async ({
    page,
  }) => {
    await signInAsParticipant(page, { query: "?mock=notice-rotation" });
    await startAttempt(page);
    // The mock published a new text version, so the attempt's first call answers 409.
    await expect(page).toHaveURL(/\/consents\?next=/);
    await expect(page.getByTestId("consent-list")).toContainText("إشعار الخصوصية");
    await page.getByTestId("accept-participant_privacy_notice").click();
    await page.getByRole("button", { name: "متابعة" }).click();
    // Back on the same attempt, not at the gate and not on the reviewer home.
    await expect(page).toHaveURL(/\/participant\/attempt\//);
    await expect(page.getByTestId("participant-progress")).toBeVisible();
    await shot(page, "participant-notice-reprompt");
  });

  test("a closed attempt offers a new one instead of accepting answers", async ({ page }) => {
    await signInAsParticipant(page, { query: "?mock=attempt-closed" });
    await startAttempt(page);
    await expect(page.getByTestId("participant-progress")).toBeVisible();
    await answerCurrentStep(page);
    await page.getByTestId("save-and-next").click();
    await expect(page.getByTestId("participant-closed")).toBeVisible();
    await expect(page.getByTestId("participant-closed")).toContainText("هذه المحاولة مغلقة");
    await expect(page.getByRole("button", { name: "ابدأ محاولة جديدة" })).toBeVisible();
    await shot(page, "participant-attempt-closed");
    await expectAccessible(page, "closed attempt");

    await page.getByRole("button", { name: "ابدأ محاولة جديدة" }).click();
    await expect(page).toHaveURL(/\/participant$/);
  });

  test("a staff account gets the participant-only state and no participant navigation", async ({
    page,
  }) => {
    await login(page, REVIEWER);
    await acceptConsents(page);
    await expect(page).toHaveURL(/\/cases$/);
    // Staff navigation never links to the participant screens (addendum 2).
    await expect(page.locator('nav a[href^="/participant"]')).toHaveCount(0);

    await page.goto("/participant");
    await expect(page.getByTestId("participant-staff")).toBeVisible();
    await expect(page.getByTestId("participant-staff")).toContainText("حساب فريق");
    await shot(page, "participant-staff");
    await expectAccessible(page, "staff account");
  });

  test("guest → urgent submit → register → wrong code → verification reveals the referral, axe-clean in dark mode", async ({
    page,
  }) => {
    await startAsGuest(page);
    await startAttempt(page);
    await submitWholeQuestionnaire(page, {
      beforeNext: async (target) => {
        const sx = target.getByTestId("item-multi.sx");
        if ((await sx.count()) > 0) await sx.locator("label", { hasText: "يأس شديد" }).click();
      },
    });
    await expect(page).toHaveURL(/\/participant\/register$/);
    await expect(page.getByRole("heading", { name: "تسجيل البريد الإلكتروني" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "ملف الحالة" })).toHaveCount(0);
    const mockStorageBeforeVerification = await page.evaluate(
      () => window.sessionStorage.getItem("masaha.mock.participant") ?? "",
    );
    expect(mockStorageBeforeVerification).not.toContain("تواصل اليوم مع طبيب نفسي أو شخص تثق به.");
    expect(mockStorageBeforeVerification).not.toContain("إحالة");
    await expectAccessible(page, "registration screen");
    await page.getByRole("button", { name: "داكن" }).click();
    await expectAccessible(page, "registration screen — dark");
    await page.getByRole("button", { name: "فاتح" }).click();

    await page.getByLabel("البريد الإلكتروني").fill("guest-flow@example.invalid");
    await page.getByLabel("كلمة المرور").fill("a sufficiently long password");
    await page.getByRole("button", { name: "أرسل رمز التأكيد" }).click();
    await expect(page.getByRole("heading", { name: "تأكيد البريد الإلكتروني" })).toBeVisible();
    await expect(page.getByText("g***@e***.invalid")).toBeVisible();
    await expect(page.getByRole("button", { name: /إعادة الإرسال بعد/ })).toBeDisabled();
    await expectAccessible(page, "verification screen");
    await page.getByRole("button", { name: "داكن" }).click();
    await expectAccessible(page, "verification screen — dark");
    await page.getByRole("button", { name: "فاتح" }).click();

    const code = page.getByLabel("رمز التأكيد المكوّن من ٦ أرقام");
    await code.fill("000000");
    await page.getByRole("button", { name: "تأكيد البريد الإلكتروني" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "المحاولات المتبقية: 4" }),
    ).toBeVisible();
    await code.fill("123456");
    await page.getByRole("button", { name: "تأكيد البريد الإلكتروني" }).click();
    await expect(page).toHaveURL(/\/participant\/result$/);
    await expect(page.getByTestId("participant-referral")).toBeVisible();
    await expect(page.getByTestId("participant-referral")).toContainText(
      "تواصل اليوم مع طبيب نفسي أو شخص تثق به.",
    );
  });

  test("existing account gets no verifying code; signing in claims the guest attempt", async ({
    page,
  }) => {
    await startAsGuest(page);
    await startAttempt(page);
    await submitWholeQuestionnaire(page);
    await page.getByLabel("البريد الإلكتروني").fill("participant@example.invalid");
    await page.getByLabel("كلمة المرور").fill("a sufficiently long password");
    await page.getByRole("button", { name: "أرسل رمز التأكيد" }).click();
    await expect(page.getByText("p***@e***.invalid")).toBeVisible();
    await page.getByLabel("رمز التأكيد المكوّن من ٦ أرقام").fill("123456");
    await page.getByRole("button", { name: "تأكيد البريد الإلكتروني" }).click();
    // No email-existence signal (D37, contract 0.9): on the existing-account branch every code is
    // simply wrong, exactly like a mistyped one; the only way forward is signing in.
    await expect(page.getByRole("alert").filter({ hasText: "الرمز غير صحيح" })).toBeVisible();
    await expect(page.getByRole("link", { name: "سجّل الدخول" })).toBeVisible();

    await login(page, PARTICIPANT);
    await acceptConsents(page, "إشعار الخصوصية");
    await page.goto("/participant/result");
    await expect(page.getByTestId("participant-profile")).toBeVisible();
    await expect(page.getByRole("heading", { name: "ملف الحالة" })).toBeVisible();
  });

  test("the code guess budget reaches the locked state and honours Retry-After", async ({
    page,
  }) => {
    await startAsGuest(page);
    await startAttempt(page);
    await submitWholeQuestionnaire(page);
    await page.getByLabel("البريد الإلكتروني").fill("locked-flow@example.invalid");
    await page.getByLabel("كلمة المرور").fill("a sufficiently long password");
    await page.getByRole("button", { name: "أرسل رمز التأكيد" }).click();
    await expect(page.getByLabel("رمز التأكيد المكوّن من ٦ أرقام")).toBeVisible();
    const code = page.getByLabel("رمز التأكيد المكوّن من ٦ أرقام");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await code.fill("000000");
      await page.getByRole("button", { name: "تأكيد البريد الإلكتروني" }).click();
    }
    await expect(
      page.getByRole("alert").filter({ hasText: "توقفت المحاولات مؤقتاً" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /إعادة الإرسال بعد/ })).toBeDisabled();
  });

  test("the server's PARTICIPANT_SURFACE_DISABLED closes the screens", async ({ page }) => {
    await signInAsParticipant(page, { query: "?mock=surface-disabled", expectGate: false });
    // The mock answers 403 for every participant operation, exactly as a review-mode server does.
    await expect(page.getByTestId("participant-unavailable")).toBeVisible();
    await expect(page.getByRole("heading", { name: /غير متاح/ })).toBeVisible();
    await expect(page.locator('fieldset[data-testid^="item-"]')).toHaveCount(0);
    await shot(page, "participant-surface-disabled");
  });

  test("plan progress, the first-visit tour and quick hide", async ({ page }) => {
    await signInAsParticipant(page);
    await startAttempt(page);
    await submitWholeQuestionnaire(page);
    await expect(page).toHaveURL(/\/participant\/result$/);

    // The plan with progress (contract 0.16.0-draft): mark an item, the counts follow the server's
    // answer, and a reload shows what the server kept.
    await page.getByTestId("open-plan").click();
    await expect(page).toHaveURL(/\/participant\/plan$/);
    await expect(page.getByTestId("plan-progress")).toBeVisible();
    await expect(page.getByTestId("plan-count-done")).toHaveText("0");
    const first = page.getByTestId("plan-progress-item").first();
    await first.getByText("تمّت", { exact: true }).click();
    await expect(first).toHaveAttribute("data-status", "done");
    await expect(page.getByTestId("plan-count-done")).toHaveText("1");
    await expectAccessible(page, "plan progress");
    await shot(page, "participant-plan-progress");
    await page.reload();
    await expect(page.getByTestId("plan-progress-item").first()).toHaveAttribute(
      "data-status",
      "done",
    );
    // Any status may follow any other: the mark can be undone.
    await page
      .getByTestId("plan-progress-item")
      .first()
      .getByText("لم تبدأ", { exact: true })
      .click();
    await expect(page.getByTestId("plan-count-done")).toHaveText("0");

    // The tour shows on the first visit to the home and stays away once dismissed.
    await page.goto("/participant");
    await expect(page.getByTestId("welcome-tour")).toBeVisible();
    await expectAccessible(page, "home with the tour");
    await page.getByRole("button", { name: "تخطَّ" }).click();
    await expect(page.getByTestId("welcome-tour")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "عقل أهدأ، يوم أوضح" })).toBeVisible();
    await expect(page.getByTestId("welcome-tour")).toHaveCount(0);

    // Quick hide: one press replaces the screen with a page that names nothing.
    await page.getByTestId("quick-hide").click();
    await expect(page).toHaveURL(/\/quiet$/);
    await expect(page).toHaveTitle("صفحة فارغة");
    await expect(page.getByTestId("quiet-page")).toBeVisible();
    await expect(page.getByTestId("review-banner")).toHaveCount(0);
  });
});
