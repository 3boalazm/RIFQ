import { readFileSync } from "node:fs";
import { expect, test, type Page } from "./fixtures";
import { expectAccessible } from "./helpers";

/**
 * ARENA-012a — download my data and delete my account, driven through MSW (contract 0.15.1-draft).
 * Deletion is not enabled by default (D51), so the delete shows "not available yet" and keeps the
 * account; `?mock=deletion` enables it to prove the wrong-password and 204 paths.
 */
const PARTICIPANT = {
  email: "participant@example.invalid",
  password: "correct horse battery staple",
};

async function login(page: Page, query = ""): Promise<void> {
  await page.goto(`/login${query}`);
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

test.describe("ARENA-012a — privacy (mocks)", () => {
  test("reachable before accepting the notice; the export downloads a JSON file; delete is not available yet", async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    await login(page);
    await page.getByTestId("consents-privacy").click();
    await expect(page).toHaveURL(/\/participant\/privacy$/);
    await expect(page.getByTestId("privacy-pending")).toBeVisible();
    await expect(page.getByTestId("privacy-delete-warning")).toContainText("نهائي");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("privacy-export-button").click(),
    ]);
    expect(download.suggestedFilename()).toBe("export.json");
    const parsed = JSON.parse(readFileSync((await download.path())!, "utf8")) as Record<
      string,
      unknown
    >;
    for (const key of ["exportedAt", "account", "consents", "attempts", "checkIns", "shares"]) {
      expect(parsed, key).toHaveProperty(key);
    }
    await expect(page.getByTestId("privacy-export-outcome")).toHaveText("نُزّل الملف.");
    // Nothing of the export is left in browser storage.
    const stored = await page.evaluate(
      () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
    );
    expect(stored).not.toContain("exportedAt");

    await page.getByTestId("privacy-delete-start").click();
    await page.getByTestId("privacy-delete-password").fill(PARTICIPANT.password);
    await page.getByTestId("privacy-delete-confirm").click();
    await expect(page.getByTestId("privacy-delete-error")).toHaveText(
      "حذف الحساب غير متاح بعد في هذه النسخة. لم يُحذف شيء.",
    );
    await expect(page.getByTestId("privacy-delete-password")).toHaveValue("");
    await expect(page).toHaveURL(/\/participant\/privacy$/);

    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await expectAccessible(page, `privacy-light-${width}`);
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
      await expectAccessible(page, `privacy-dark-${width}`);
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    }
    expect(problems).toEqual([]);
  });

  test("enabled (mock): a wrong password keeps the account; the right one deletes, logs out and leaves", async ({
    page,
  }) => {
    await login(page, "?mock=deletion");
    await acceptAll(page);
    await page.getByTestId("nav-privacy").click();
    await expect(page).toHaveURL(/\/participant\/privacy$/);
    await page.getByTestId("privacy-delete-start").click();
    await page.getByTestId("privacy-delete-password").fill("not-the-password");
    await page.getByTestId("privacy-delete-confirm").click();
    await expect(page.getByTestId("privacy-delete-error")).toHaveText(
      "كلمة السر غير صحيحة. لم يُحذف شيء.",
    );
    expect(await page.evaluate(async () => (await fetch("/api/me")).status)).toBe(200);

    // A share link made before the deletion.
    const token = await page.evaluate(async () => {
      const res = await fetch("/api/participant/report/shares", {
        method: "POST",
        headers: { "content-type": "application/json", "x-masaha-csrf": "mock-csrf-token" },
        body: JSON.stringify({ expiresInDays: 7 }),
      });
      return ((await res.json()) as { token: string }).token;
    });
    const openShare = (shareToken: string) =>
      page.evaluate(
        async (value) =>
          (
            await fetch("/api/shared/report", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ token: value }),
            })
          ).status,
        shareToken,
      );
    expect(await openShare(token)).toBe(200);

    await page.getByTestId("privacy-delete-password").fill(PARTICIPANT.password);
    await page.getByTestId("privacy-delete-confirm").click();
    // Logged out by a full load of the sign-in page that replaces the privacy page.
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
    expect(await page.evaluate(async () => (await fetch("/api/me")).status)).toBe(401);
    expect(await openShare(token)).toBe(404);
    // The deletion survives the reload: the old credentials no longer sign in.
    await page.getByLabel("البريد الإلكتروني").fill(PARTICIPANT.email);
    await page.getByLabel("كلمة المرور").fill(PARTICIPANT.password);
    await page.getByTestId("login-submit").click();
    await expect(page.getByText("البريد أو كلمة المرور غير صحيحة.")).toBeVisible();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    // Back does not return to the privacy page that was replaced.
    await page.goBack();
    await expect(page).not.toHaveURL(/\/participant\/privacy$/);
  });

  test("the account menu links to the privacy page", async ({ page }) => {
    await login(page);
    await page.goto("/participant/privacy");
    await expect(page.getByTestId("nav-privacy")).toHaveAttribute("aria-current", "page");
    // At 360 px the header wraps: the privacy link and the sign-out button stay inside the viewport.
    await page.setViewportSize({ width: 360, height: 800 });
    for (const target of [
      page.getByTestId("nav-privacy"),
      page.getByRole("button", { name: "خروج" }),
    ]) {
      const box = (await target.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
    }
  });
});
