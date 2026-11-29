import { expect, test, type Page } from "./fixtures";
import { expectAccessible, expectReviewChrome } from "./helpers";

/**
 * ARENA-011 — the therapist report and share links, driven through MSW (contract 0.14.0-draft).
 *
 * The mock keeps share grants in the page's memory, so a link cannot be opened in another tab or
 * context here; the shared read's success path is proved against the real API
 * (apps/api/test/integration/report.test.ts) and the wired mock (packages/mocks/src/report-wired.test.ts).
 */
test.use({ timezoneId: "Asia/Riyadh" });

const PARTICIPANT = {
  email: "participant@example.invalid",
  password: "correct horse battery staple",
};

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  await page.getByLabel("البريد الإلكتروني").fill(PARTICIPANT.email);
  await page.getByLabel("كلمة المرور").fill(PARTICIPANT.password);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/consents(\?|$)/);
}

async function acceptAll(page: Page): Promise<void> {
  const next = page.getByRole("button", { name: "متابعة" });
  for (let guard = 0; guard < 8; guard += 1) {
    if (await next.isEnabled()) break;
    const pending = page.locator('[data-testid^="accept-"]');
    const count = await pending.count();
    if (count === 0) break;
    await pending.first().click();
    await expect(pending).toHaveCount(count - 1);
  }
  await next.click();
  await expect(page).toHaveURL(/\/participant(\?|$)/);
}

async function bothThemesAndWidths(page: Page, name: string): Promise<void> {
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expectAccessible(page, `${name}-light-${width}`);
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await expectAccessible(page, `${name}-dark-${width}`);
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.describe("ARENA-011 — therapist report and sharing (mocks)", () => {
  test("the report, a link shown once, its listing and a confirmed revoke", async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    await login(page);
    await acceptAll(page);
    await page.getByRole("link", { name: "ملخص للمختص" }).first().click();
    await expect(page).toHaveURL(/\/participant\/report$/);
    await expectReviewChrome(page);
    await expect(page.getByTestId("report-view")).toBeVisible();
    await expect(page.getByTestId("report-no-attempt")).toBeVisible();
    await expect(page.getByTestId("share-notice")).toContainText("حتى تنتهي مدته أو تلغيه");
    await expect(page.locator('input[name="share-lifetime"][value="7"]')).toBeChecked();
    await bothThemesAndWidths(page, "report");

    await page.getByTestId("share-create").click();
    const link = page.getByTestId("share-link");
    await expect(link).toContainText("/shared#");
    expect(await link.textContent()).toMatch(/\/shared#[A-Za-z0-9_-]{43}$/);
    const item = page.getByTestId("share-item");
    await expect(item).toHaveCount(1);
    await expect(item).toHaveAttribute("data-state", "active");
    await expect(item).not.toContainText("#");
    await expect(page.getByTestId("share-last-opened")).toHaveText("لم يُفتح بعد");
    await bothThemesAndWidths(page, "report-shared");

    await page.getByTestId("share-revoke").click();
    await page.getByRole("button", { name: "نعم، ألغِ" }).click();
    await expect(item).toHaveAttribute("data-state", "inactive");
    await expect(item).toContainText("أُلغي");
    expect(problems).toEqual([]);
  });

  test("share management stays reachable with the notice pending, without accepting it", async ({
    page,
  }) => {
    await login(page);
    await page.getByTestId("consents-shares").click();
    await expect(page).toHaveURL(/\/participant\/shares$/);
    await expect(page.getByTestId("shares-pending")).toBeVisible();
    await expect(page.getByTestId("share-list")).toBeVisible();
    await bothThemesAndWidths(page, "shares-pending");
  });

  test("the shared page drops the fragment at once and answers one neutral state for a dead link", async ({
    page,
  }) => {
    await page.goto(`/shared#${"A".repeat(43)}`);
    await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
    await expect(page.getByTestId("shared-unavailable")).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
    const response = await page.request.get("/shared");
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    await bothThemesAndWidths(page, "shared-unavailable");
  });
});
