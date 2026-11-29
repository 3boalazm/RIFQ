import { expect, test, type Page } from "./fixtures";
import { expectAccessible, expectReviewChrome } from "./helpers";

const PARTICIPANT = {
  email: "participant@example.invalid",
  password: "correct horse battery staple",
};

async function signIn(page: Page, query = "?mock=content-library") {
  await page.goto(`/login${query}`);
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  await page.getByLabel("البريد الإلكتروني").fill(PARTICIPANT.email);
  await page.getByLabel("كلمة المرور").fill(PARTICIPANT.password);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/consents(\?|$)/);
  const next = page.getByRole("button", { name: "متابعة" });
  for (let i = 0; i < 8; i += 1) {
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
async function scanBothThemesAndWidths(page: Page, name: string) {
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expectAccessible(page, `${name}-light-${width}`);
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await expectAccessible(page, `${name}-dark-${width}`);
    await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.describe("ARENA-009 library and daily article (mocks)", () => {
  test("shows empty state when the active version has no articles", async ({ page }) => {
    await signIn(page, "?mock=content-v1");
    await page.getByRole("link", { name: "المكتبة" }).first().click();
    await expect(page).toHaveURL(/\/participant\/library$/);
    await expectReviewChrome(page);
    await expect(page.getByTestId("library-empty")).toBeVisible();
  });

  test("daily article card stays the same before and after opening, reader records read once, and axe is clean light/dark at 1280 and 360", async ({
    page,
  }) => {
    await signIn(page, "?mock=content-library");

    // The daily article needs the tracking zone. The mock keeps it in memory only, so it is set
    // through the screen and the rest of the flow stays client-side (no reload).
    await page.getByRole("link", { name: "المتابعة اليومية" }).first().click();
    await page.getByRole("button", { name: "احفظ" }).click();
    await expect(page.getByTestId("streak")).toBeVisible();
    await page.getByRole("link", { name: "البداية" }).first().click();
    await expect(page.getByTestId("daily-article-card")).toBeVisible();
    await expect(page.getByTestId("daily-article-title")).toBeVisible();
    await scanBothThemesAndWidths(page, "daily-card");
    const titleBefore = await page.getByTestId("daily-article-title").textContent();
    expect(titleBefore).toBeTruthy();

    // Open daily article from the home card
    await page.getByRole("link", { name: "اقرأ مقال اليوم" }).click();
    await expect(page).toHaveURL(/\/participant\/library\//);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("read-recorded")).toBeVisible();
    await expect(page.getByTestId("article-reader")).toContainText("نص تجريبي للاختبار");
    await scanBothThemesAndWidths(page, "article-reader");

    // Return to participant home: daily card shows the SAME article
    await page.getByRole("link", { name: "البداية" }).first().click();
    await expect(page.getByTestId("daily-article-title")).toHaveText(titleBefore!);

    // Library list shows awaiting review for unavailable article
    await page.getByRole("link", { name: "المكتبة" }).first().click();
    await expect(page.getByTestId("library-list")).toBeVisible();
    await expect(page.getByTestId("library-list")).toContainText("بانتظار المراجعة");

    await scanBothThemesAndWidths(page, "library-list");
  });
});
