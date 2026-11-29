import { expect, test, type Page } from "./fixtures";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expectAccessible, expectReviewChrome } from "./helpers";

const seed = JSON.parse(
  readFileSync(path.join(__dirname, "..", "..", "..", "data", "assessment-v0.json"), "utf8"),
) as { triggers: { key: string; title: string }[]; channels: { key: string; title: string }[] };

/**
 * ARENA-010 — pattern insights and in-app reminders, driven through MSW.
 *
 * The mock can plant deterministic rows (`?mock=insights`): three check-ins yesterday at 20:10,
 * 20:20 and 20:40 in Asia/Riyadh, all naming the version's first trigger. That is three risk events
 * (sufficient), one peak hour (20, three events) and a top trigger with three mentions, whatever the
 * hour the browser runs at — the contract's numbers are asserted in packages/mocks/src/insights.test.ts
 * and against the real API in apps/api/test/integration/insights.test.ts.
 */
test.use({ timezoneId: "Asia/Riyadh" });

const PARTICIPANT = {
  email: "participant@example.invalid",
  password: "correct horse battery staple",
};

async function signIn(page: Page, query = "?mock=insights"): Promise<void> {
  await page.goto(`/login${query}`);
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  await page.getByLabel("البريد الإلكتروني").fill(PARTICIPANT.email);
  await page.getByLabel("كلمة المرور").fill(PARTICIPANT.password);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/consents(\?|$)/);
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
  await expect(page).toHaveURL(/\/participant(\?|$)/);
}

/** axe in light and dark at 1280 and 360 on whatever is on screen now; leaves 1280 + light. */
async function scanBothThemesAndWidths(page: Page, name: string): Promise<void> {
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expectAccessible(page, `${name}-light-${width}`);
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await expectAccessible(page, `${name}-dark-${width}`);
    await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.describe("ARENA-010 — insights and reminders (mocks)", () => {
  test("both switches are off, so the home screen carries no reminder banner", async ({ page }) => {
    await signIn(page);
    await expectReviewChrome(page);
    // Nothing is due while both settings are off (D47 default), so the banner is not there at all.
    await expect(page.getByTestId("reminder-banner")).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await scanBothThemesAndWidths(page, "participant-home");
  });

  test("enough records: the card shows the peak hour and the trigger, and a switch saves", async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    await signIn(page);
    await page.getByRole("link", { name: "المتابعة اليومية" }).first().click();
    await expect(page).toHaveURL(/\/participant\/tracking$/);

    const card = page.getByTestId("insights-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText("الساعات الأكثر تكراراً");
    await expect(page.getByTestId("insights-peak-hours")).toContainText("20:00");
    await expect(page.getByTestId("insights-trigger")).toBeVisible();
    await expect(page.getByTestId("insights-trigger")).toContainText("تكرر 3 مرات");
    await scanBothThemesAndWidths(page, "tracking-insights");

    const settings = page.getByTestId("reminder-settings");
    await expect(settings).toBeVisible();
    const risk = page.getByTestId("reminder-risk");
    const checkIn = page.getByTestId("reminder-checkin");
    await expect(risk).toHaveAttribute("aria-checked", "false");
    await expect(checkIn).toHaveAttribute("aria-checked", "false");

    await risk.click();
    await expect(risk).toHaveAttribute("aria-checked", "true");
    await expect(settings).toContainText("تم حفظ الإعدادات");
    await scanBothThemesAndWidths(page, "tracking-reminder-settings");
    expect(problems).toEqual([]);
  });

  test("without enough records the card says so instead of inventing a peak hour", async ({
    page,
  }) => {
    // The default mock has no rows: setting the zone is all it takes to reach the empty state.
    await signIn(page, "");
    await page.getByRole("link", { name: "المتابعة اليومية" }).first().click();
    await page.getByRole("button", { name: "احفظ" }).click();
    await expect(page.getByTestId("streak")).toBeVisible();
    await expect(page.getByTestId("insights-empty")).toBeVisible();
    await expect(page.getByTestId("insights-empty")).toContainText("لا توجد بيانات كافية بعد");
    await expect(page.getByTestId("insights-no-peak")).toHaveCount(0);
  });

  test("the two switches save before the tracking zone is set (GPT on #43)", async ({ page }) => {
    await signIn(page, "");
    await page.getByRole("link", { name: "المتابعة اليومية" }).first().click();
    await expect(page.getByLabel("المنطقة الزمنية")).toBeVisible();
    const settings = page.getByTestId("reminder-settings");
    await expect(settings).toBeVisible();
    const risk = page.getByTestId("reminder-risk");
    const checkIn = page.getByTestId("reminder-checkin");
    await risk.click();
    await expect(risk).toHaveAttribute("aria-checked", "true");
    await checkIn.click();
    await expect(checkIn).toHaveAttribute("aria-checked", "true");
    await expect(settings).toContainText("تم حفظ الإعدادات");
    // Setting the zone afterwards keeps both. Leave the page (client-side: the mock keeps its
    // state in memory) and come back, so the card mounts afresh and its switches come from a new
    // GET, not from the old card's state.
    await page.getByRole("button", { name: "احفظ" }).click();
    await expect(page.getByTestId("streak")).toBeVisible();
    await page.getByRole("link", { name: "البداية", exact: true }).first().click();
    await expect(page).toHaveURL(/\/participant$/);
    await expect(page.getByTestId("reminder-settings")).toHaveCount(0);
    await page.getByRole("link", { name: "المتابعة اليومية" }).first().click();
    await expect(page.getByTestId("reminder-settings")).toBeVisible();
    await expect(page.getByTestId("reminder-risk")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("reminder-checkin")).toHaveAttribute("aria-checked", "true");
  });

  test("the card follows saved changes across the threshold, both ways, on the same page (GPT on #43)", async ({
    page,
  }) => {
    await signIn(page, "");
    await page.getByRole("link", { name: "المتابعة اليومية" }).first().click();
    await page.getByRole("button", { name: "احفظ" }).click();
    const empty = page.getByTestId("insights-empty");
    await expect(empty).toBeVisible();

    // One risk event: a check-in with craving 9.
    await page.getByRole("tab", { name: "تسجيل اليوم" }).click();
    await page.locator('input[name="craving"][value="9"]').check({ force: true });
    await page.locator('input[name="mood"][value="2"]').check({ force: true });
    await page.getByRole("button", { name: "سجّل", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "تم تسجيل اليوم" })).toBeVisible();
    await expect(empty).toBeVisible();

    // Two lapses: three risk events, so the card leaves the "not enough data" state.
    await page.getByRole("tab", { name: "تسجيل زلّة" }).click();
    await page.getByText(seed.channels[0]!.title, { exact: true }).click();
    await page.getByText(seed.triggers[1]!.title, { exact: true }).click();
    const saveLapse = page.getByRole("button", { name: "سجّل الزلّة" });
    await saveLapse.click();
    await expect(page.getByRole("status").filter({ hasText: "تم تسجيل الزلّة" })).toBeVisible();
    await expect(empty).toBeVisible();
    await saveLapse.click();
    await expect(empty).toHaveCount(0);
    await expect(page.getByTestId("insights-card")).toBeVisible();

    // Deleting one lapse drops back below the limit, without leaving the page.
    await page.getByRole("tab", { name: "السجل" }).click();
    await expect(page.getByTestId("history-lapse")).toHaveCount(2);
    await page.getByRole("button", { name: "احذف" }).first().click();
    await page.getByRole("button", { name: "نعم، احذف" }).click();
    await expect(page.getByTestId("history-lapse")).toHaveCount(1);
    await expect(empty).toBeVisible();
  });
});
