import { expect, test } from "./fixtures";
import { expectAccessible, expectReviewChrome, shot } from "./helpers";

/**
 * AT-01 — «مراجع مدعو يعلّق على توصية» (docs/delivery/acceptance/AT-01.md).
 *
 * Runs the five positive steps and the browser-observable negative checks against the mock API
 * (same shapes and rules as the NestJS service). Screenshots go to `test-results/at01/` and
 * axe runs on the reviewer home, the case result and the comment drawer.
 */
const INVITE_TOKEN = "mock-invite-token-for-review-build";
const INVITE_EMAIL = "reviewer@example.invalid";

test.describe("AT-01 — invited reviewer comments on a recommendation", () => {
  test.beforeEach(async ({ page }) => {
    // The served build must be a mock build: `NEXT_PUBLIC_API_MODE` is inlined at build time, so a
    // run against a normal build would 404 every `/api/*` call and fail four times over with
    // timeouts instead of naming the cause (review finding 1). `/login` is a real page under the
    // root layout, which is where the mode is stamped on `<html>`.
    await page.goto("/login");
    await expect(
      page.locator("html"),
      "the e2e server must be built with NEXT_PUBLIC_API_MODE=mock (see scripts/e2e-server.mjs)",
    ).toHaveAttribute("data-api-mode", "mock");
    await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  });

  test("steps 1-5 with screenshots and axe on the reviewer screens", async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));

    // --- step 1: the invite link opens a form (no account data leaked) ------------------
    await page.goto(`/invite/${INVITE_TOKEN}`);
    await expect(page.getByRole("heading", { name: "قبول الدعوة" })).toBeVisible();
    await expectReviewChrome(page);
    await shot(page, "step-1-invite");
    await expectAccessible(page, "step 1 — invite accept");

    // --- step 2: accepting binds the account to the invited email, then consents gate ---
    await page.getByLabel("الاسم").fill("مراجع الاختبار");
    await page.getByLabel("البريد").fill(INVITE_EMAIL);
    await page.getByLabel("كلمة المرور").fill("correct horse battery staple");
    await page.getByTestId("accept-invite").click();

    await expect(page).toHaveURL(/\/consents$/);
    await expect(page.getByRole("heading", { name: "الموافقات" })).toBeVisible();
    await shot(page, "step-2-consents");

    // every required text of the current version is accepted before any other screen
    await page.getByTestId("accept-mock_data_notice").click();
    await page.getByTestId("accept-reviewer_terms").click();
    await expect(page.getByTestId("consent-list")).toContainText("بيانات افتراضية فقط");

    // --- step 2b: the reviewer home, axe-checked --------------------------------------
    await page.getByRole("button", { name: "متابعة" }).click();
    await expect(page).toHaveURL(/\/cases$/);
    await expect(page.getByRole("heading", { name: "الحالات الافتراضية" })).toBeVisible();
    await expect(page.getByTestId("case-list")).toBeVisible();
    await shot(page, "step-2-reviewer-home");
    await expectAccessible(page, "step 2b — reviewer home");

    // no approve affordance anywhere for a reviewer (permissions are separate, never implied)
    await expect(page.getByRole("button", { name: /اعتماد|موافقة/ })).toHaveCount(0);

    // --- step 3: choosing a case pins an attempt to assessment-v0 ----------------------
    await page.getByTestId("open-case-1").click();
    await expect(page).toHaveURL(/\/cases\/case-1\?attempt=/);
    await expect(page.getByRole("heading", { name: "نتيجة الحالة" })).toBeVisible();
    await expect(page.getByTestId("result-grid")).toContainText("assessment-v0");
    await expect(page.getByText("تجريبي").first()).toBeVisible();
    await shot(page, "step-3-case-result");
    await expectAccessible(page, "step 3 — case result");

    // design-guidelines §3: the approved faces are self-hosted and actually load (no system fallback)
    const loadedFamilies = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts]
        .filter((face) => face.status === "loaded")
        .map((face) => face.family.replace(/["']/g, ""));
    });
    expect(loadedFamilies).toEqual(
      expect.arrayContaining(["Noto Naskh Arabic", "IBM Plex Sans Arabic"]),
    );
    const fontRequests = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .filter((name) => name.endsWith(".woff2")),
    );
    expect(fontRequests.length).toBeGreaterThan(0);
    for (const url of fontRequests) expect(new URL(url).origin).toBe(new URL(page.url()).origin);

    // --- step 4: a recommendation shows condition + expression + inputs ---------------
    const rule = page.getByTestId("rule-R12");
    await expect(rule).toBeVisible();
    // design-guidelines §7: the line reads «ظهرت لأن:» followed by the readable condition itself.
    await expect(rule.getByTestId("why-condition-R12")).toHaveText(/^\s*ظهرت لأن:\s*\S/);
    await expect(rule.getByTestId("why-inputs-R12")).toContainText("=");
    await rule.getByRole("button", { name: "تفاصيل للمراجع" }).click();
    await expect(rule.getByTestId("why-expression-R12")).not.toBeEmpty();
    await shot(page, "step-4-why");

    // case-1 is REFERRAL_ACTIVE: the self-guided plan is replaced and the raw list stays visible
    await expect(page.getByTestId("referral-card")).toBeVisible();
    await expect(page.getByTestId("referral-card")).toContainText("إحالة");
    await expect(page.getByTestId("raw-matched-list")).toBeVisible();
    await shot(page, "step-4-referral");

    // --- step 5: commenting stores itemKey + the server-derived version ---------------
    const opener = rule.getByRole("button", { name: /أضف تعليقاً/ });
    await opener.click();
    const drawer = page.getByTestId("comment-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId("comment-item-key")).toHaveText("rule:R12");
    await expect(drawer.getByTestId("comment-version")).toHaveText("assessment-v0");
    await shot(page, "step-5-comment-drawer");
    await expectAccessible(page, "step 5 — comment drawer");

    await drawer.getByTestId("comment-body").fill("الشرط واضح، لكن أود توضيح حد الإنفاق.");
    const body = drawer.getByTestId("comment-body");
    const submit = drawer.getByTestId("comment-submit");
    const close = drawer.getByRole("button", { name: "إغلاق" });
    await expect(body).toBeFocused();
    await expect(submit).toBeEnabled();
    await page.keyboard.press("Tab");
    await expect(submit).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(submit).toBeFocused();
    await page.locator('nav a[href="/comments"]').evaluate((link) => link.focus());
    await expect(submit).toBeFocused();
    await submit.click();
    await expect(drawer.getByTestId("comment-list")).toContainText("توضيح حد الإنفاق");

    // the drawer is modal: close it the way a reviewer would (Escape) before using the nav
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(page.getByTestId("referral-card").locator("li").first()).toContainText("تجريبي");
    await expect(page.getByTestId("raw-matched-list").locator("li").first()).toContainText(
      "تجريبي",
    );

    // Finding 2: comment on the verbatim item and threshold from the pinned target groups.
    const reviewTargets = page.getByTestId("review-targets");
    await expect(reviewTargets).toBeVisible();
    await expect(reviewTargets.getByTestId("review-targets-stages")).toBeVisible();
    await expect(reviewTargets.getByTestId("review-targets-rules")).toBeVisible();
    const currentAttempt = new URL(page.url()).searchParams.get("attempt");
    const postedTargets = [];
    for (const [group, key, text, message, itemType] of [
      [
        "items",
        "item:severity.salience.q1",
        "أجد نفسي أفكر في مشاهدة المواد الإباحية وأنا منشغل بأمور أخرى.",
        "ملاحظة على البند",
        "item",
      ],
      ["thresholds", "threshold:stage3", "total>=76 OR icd", "ملاحظة على العتبة", "threshold"],
    ] as const) {
      const targetGroup = reviewTargets.getByTestId(`review-targets-${group}`);
      await targetGroup.locator("summary").click();
      const entry = targetGroup.getByTestId(key);
      await expect(entry).toContainText(text);
      await expect(entry.getByText("تجريبي", { exact: true })).toBeVisible();
      const trigger = entry.getByRole("button", { name: /أضف تعليقاً/ });
      await trigger.click();
      await expect(drawer.getByTestId("comment-item-key")).toHaveText(key);
      await expect(drawer.getByTestId("comment-version")).toHaveText("assessment-v0");
      await drawer.getByTestId("comment-body").fill(message);
      const posted = page.waitForRequest(
        (request) =>
          request.method() === "POST" && new URL(request.url()).pathname === "/api/review/comments",
      );
      await drawer.getByTestId("comment-submit").click();
      expect((await posted).postDataJSON()).toEqual({
        attemptId: currentAttempt,
        itemKey: key,
        itemType,
        body: message,
      });
      await expect(drawer.getByTestId("comment-list")).toContainText(message);
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      postedTargets.push(key);
    }
    await expectAccessible(page, "step 5 — expanded pinned targets");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );

    // the comment survives navigation and keeps its item key + pinned version
    await page.getByRole("link", { name: "تعليقاتي" }).click();
    await expect(page).toHaveURL(/\/comments$/);
    await expect(page.getByTestId("my-comments")).toContainText("rule:R12");
    await expect(page.getByTestId("my-comments")).toContainText("assessment-v0");
    for (const key of postedTargets)
      await expect(page.getByTestId("my-comments")).toContainText(key);
    await shot(page, "step-5-my-comments");
    await expectAccessible(page, "step 5b — my comments");

    await page.getByRole("navigation").getByRole("link", { name: "الرئيسية" }).click();
    await page.getByTestId("open-case-0").click();
    const planItems = page.getByTestId("plan-item");
    await expect(planItems.first()).toBeVisible();
    for (const item of await planItems.all()) await expect(item).toContainText("تجريبي");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );

    expect(problems, `uncaught page errors: ${problems.join("; ")}`).toEqual([]);
  });

  test("negative: a client-sent assessmentVersionId never changes the recorded one", async ({
    page,
  }) => {
    // Driven from inside the page (`page.evaluate`), because MSW only intercepts requests made by
    // the browser: Playwright's `page.request` never sees the worker and would 404.
    await page.goto(`/invite/${INVITE_TOKEN}`);
    // The worker must be intercepting before the first in-page fetch, or `/api/*` reaches the real
    // proxy route (503, no API_INTERNAL_URL in the mock build). MockProvider sets this marker.
    // Not page.waitForFunction: its polling evaluates a string, which the CSP (no unsafe-eval) refuses.
    await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
    const accepted = await page.evaluate(async (email) => {
      const csrf = document.cookie.match(/masaha_csrf=([^;]+)/)?.[1] ?? "";
      const accept = await fetch(`/api/invites/${location.pathname.split("/").pop()}/accept`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-masaha-csrf": csrf },
        body: JSON.stringify({ name: "مراجع", email, password: "correct horse battery staple" }),
      });
      return accept.status;
    }, INVITE_EMAIL);
    expect(accepted).toBe(201);

    const result = await page.evaluate(async () => {
      const csrf = document.cookie.match(/masaha_csrf=([^;]+)/)?.[1] ?? "";
      const headers = { "content-type": "application/json", "x-masaha-csrf": csrf };
      for (const key of ["mock_data_notice", "reviewer_terms"]) {
        await fetch("/api/consents", {
          method: "POST",
          headers,
          body: JSON.stringify({ consentKey: key, textVersion: "2026-11-19.1", accepted: true }),
        });
      }
      const attempt = await (
        await fetch("/api/review/mock-cases/case-1/attempts", { method: "POST", headers })
      ).json();
      const tampered = await fetch("/api/review/comments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          attemptId: attempt.attemptId,
          itemType: "rule",
          itemKey: "rule:R12",
          body: "محاولة تغيير الإصدار",
          assessmentVersionId: "assessment-v1",
        }),
      });
      const unknownItem = await fetch("/api/review/comments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          attemptId: attempt.attemptId,
          itemType: "rule",
          itemKey: "rule:R99",
          body: "عنصر غير موجود",
        }),
      });
      const approve = await fetch("/api/admin/approvals", { method: "POST", headers });
      return {
        tampered: tampered.status,
        unknownItem: unknownItem.status,
        approve: approve.status,
      };
    });

    expect(result.tampered).toBe(400);
    expect(result.unknownItem).toBe(422);
    expect(result.approve).toBe(403);
  });

  test("negative: an expired or reused invite is 410 and a foreign email is 403", async ({
    page,
  }) => {
    await page.goto("/invite/expired-token");
    await expect(page.getByRole("heading", { name: "انتهت هذه الدعوة" })).toBeVisible();
    await shot(page, "negative-expired-invite");

    await page.goto(`/invite/${INVITE_TOKEN}`);
    await page.getByLabel("الاسم").fill("شخص آخر");
    await page.getByLabel("البريد").fill("someone-else@example.invalid");
    await page.getByLabel("كلمة المرور").fill("correct horse battery staple");
    await page.getByTestId("accept-invite").click();
    // Exactly one alert inside our own UI (review finding 4): the email field's error. Next's route
    // announcer is also `role=alert`, so an unqualified `getByRole("alert")` resolves to two
    // elements — the app's notices are scoped by id here, and the persistent review banner is
    // `role=status` so it never competes with an error.
    const visibleAlerts = page.locator("[role=alert]:visible");
    await expect(visibleAlerts).toHaveCount(1);
    await expect(page.locator("#email-error")).toHaveAttribute("role", "alert");
    await expect(page.locator("#email-error")).toContainText("هذه الدعوة صادرة لبريد آخر");
    await expect(page.getByTestId("review-banner")).toHaveAttribute("role", "status");
    await shot(page, "negative-email-mismatch");
  });

  test("negative: no session on the reviewer home is 401, not an empty list", async ({ page }) => {
    await page.goto("/cases");
    await expect(page.getByRole("heading", { name: "انتهت الجلسة" })).toBeVisible();
    await shot(page, "negative-session-expired");
  });
});
