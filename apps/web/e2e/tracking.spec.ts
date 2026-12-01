import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./fixtures";
import { expectAccessible, expectReviewChrome } from "./helpers";

/**
 * ARENA-007 daily tracking screens, driven through MSW (contract shapes and codes are asserted in
 * packages/mocks/src/tracking.test.ts and against the real API in apps/api tracking.test.ts).
 */
test.use({ timezoneId: "Asia/Riyadh" });

const PARTICIPANT = { email: "participant@example.invalid", password: "correct horse battery staple" };
const seed = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../data/assessment-v0.json"), "utf8"),
) as { triggers: { key: string; title: string }[]; channels: { key: string; title: string; counterAction: string }[] };

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  await page.getByLabel("البريد الإلكتروني").fill(PARTICIPANT.email);
  await page.getByLabel("كلمة المرور").fill(PARTICIPANT.password);
  await page.getByTestId("login-submit").click();
  await expect(page).not.toHaveURL(/\/login$/);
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
  await expect(page).toHaveURL(/\/participant$/);
}

async function bothThemesAccessible(page: Page, label: string): Promise<void> {
  await expectAccessible(page, label);
  await page.getByRole("button", { name: "داكن" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expectAccessible(page, `${label} — dark`);
  await page.getByRole("button", { name: "فاتح" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
}

test.describe("ARENA-007 — daily tracking", () => {
  test("zone once → check-in → lapse with its one action → history delete, axe-clean in both themes", async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    await signIn(page);
    await page.getByRole("link", { name: "المتابعة اليومية" }).first().click();
    await expect(page).toHaveURL(/\/participant\/tracking$/);
    await expectReviewChrome(page);

    // First use: the browser's zone is proposed and the copy says it cannot change.
    await expect(page.getByLabel("المنطقة الزمنية")).toHaveValue("Asia/Riyadh");
    await expect(page.getByText("لا يمكن تغييرها لاحقاً")).toBeVisible();
    await bothThemesAccessible(page, "tracking time zone");
    await page.getByRole("button", { name: "احفظ" }).click();

    // Streak (digits through the shared formatNumber).
    const streak = page.getByTestId("streak");
    await expect(streak.locator("dd").first()).toHaveText("1");
    await bothThemesAccessible(page, "tracking streak");

    // Check-in: scales with digits only (no clinical wording), trigger chips from the options.
    await page.getByRole("tab", { name: "تسجيل اليوم" }).click();
    await page.locator('input[name="craving"][value="6"]').check({ force: true });
    await page.locator('input[name="mood"][value="2"]').check({ force: true });
    await page.getByText(seed.triggers[0]!.title, { exact: true }).click();
    await bothThemesAccessible(page, "tracking check-in");
    await page.getByRole("button", { name: "سجّل", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "تم تسجيل اليوم" })).toBeVisible();

    // Lapse: the ONE action is the chosen channel's counterAction, verbatim.
    await page.getByRole("tab", { name: "تسجيل زلّة" }).click();
    const channel = seed.channels[0]!;
    await page.getByText(channel.title, { exact: true }).click();
    await page.getByText(seed.triggers[1]!.title, { exact: true }).click();
    await expect(page.getByTestId("lapse-action")).toContainText(channel.counterAction);
    await bothThemesAccessible(page, "tracking lapse");
    await page.getByRole("button", { name: "سجّل الزلّة" }).click();
    await expect(page.getByRole("status").filter({ hasText: "تم تسجيل الزلّة" })).toBeVisible();

    await page.getByRole("tab", { name: "سلسلتك" }).click();
    await expect(streak.locator("dd").first()).toHaveText("0");

    // History: both records; a lapse inside 24 h can be removed after a confirmation.
    await page.getByRole("tab", { name: "السجل" }).click();
    await expect(page.getByTestId("history-lapse")).toHaveCount(1);
    await expect(page.getByTestId("history-checkin")).toHaveCount(1);
    await expect(page.getByTestId("history-checkin")).toContainText(seed.triggers[0]!.title);
    await bothThemesAccessible(page, "tracking history");
    await page.getByRole("button", { name: "احذف" }).click();
    await page.getByRole("button", { name: "نعم، احذف" }).click();
    await expect(page.getByTestId("history-lapse")).toHaveCount(0);
    // A check-in inside 24 h can be removed too (0.18.0-draft, D63), after a confirmation.
    await page.getByTestId("history-checkin-delete").click();
    await page.getByRole("button", { name: "نعم، أزله" }).click();
    await expect(page.getByTestId("history-checkin")).toHaveCount(0);
    await page.getByRole("tab", { name: "سلسلتك" }).click();
    await expect(streak.locator("dd").first()).toHaveText("1");

    // Narrow viewport: no horizontal overflow.
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await expectAccessible(page, "tracking streak at 360");

    // No tracking record in browser storage: no key names tracking, and no stored value carries a
    // record's fields or the titles/keys it was written with.
    const stored = await page.evaluate(() =>
      [localStorage, sessionStorage].flatMap((area) => Object.keys(area).map((k) => `${k}=${area.getItem(k)}`)),
    );
    for (const entry of stored) {
      expect(entry).not.toMatch(/track|lapse|craving|check-?in|occurredAt|triggerKey|channelKey/i);
      expect(entry).not.toContain(seed.channels[0]!.key);
    }
    expect(problems, problems.join("; ")).toEqual([]);
  });

  test.describe("the browser is in another zone than the tracking zone", () => {
    test.use({ timezoneId: "America/New_York" });

    test("the lapse time is entered in the tracking zone and dated there", async ({ page }) => {
      await signIn(page);
      await page.goto("/participant/tracking");
      const zone = page.getByLabel("المنطقة الزمنية");
      await expect(zone).toHaveValue("America/New_York");
      await zone.fill("Asia/Riyadh");
      await page.getByRole("button", { name: "احفظ" }).click();
      await page.getByRole("tab", { name: "تسجيل زلّة" }).click();
      const riyadh = (ms: number) =>
        new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
          .format(ms)
          .replace(", ", "T");
      const now = Date.now();
      const time = page.getByTestId("lapse-time");
      expect((await time.inputValue()).slice(0, 13)).toBe(riyadh(now).slice(0, 13));
      await expect(page.getByText("بتوقيت Asia/Riyadh")).toBeVisible();
      await page.getByText(seed.channels[0]!.title, { exact: true }).click();
      await page.getByText(seed.triggers[0]!.title, { exact: true }).click();
      await page.getByRole("button", { name: "سجّل الزلّة" }).click();
      await expect(page.getByRole("status").filter({ hasText: "تم تسجيل الزلّة" })).toBeVisible();
      await page.getByRole("tab", { name: "السجل" }).click();
      await expect(page.getByTestId("history-lapse")).toContainText(riyadh(now).slice(0, 10));
    });
  });
});
