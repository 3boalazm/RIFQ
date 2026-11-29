import { expect, test, type Page } from "./fixtures";
import { expectAccessible, expectReviewChrome } from "./helpers";

const PARTICIPANT = {
  email: "participant@example.invalid",
  password: "correct horse battery staple",
};
/** assessment-v1 published over v0 in the mock (the review-mode seed); read at every worker boot. */
const V1 = "?mock=content-v1";

/** The device record, read straight from IndexedDB (never from the API). */
async function storedReminder(page: Page): Promise<unknown> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("masaha-device-tools", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("personal-reminder");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return new Promise<unknown>((resolve, reject) => {
      const req = db
        .transaction("personal-reminder", "readonly")
        .objectStore("personal-reminder")
        .get("reminder");
      req.onsuccess = () => {
        db.close();
        resolve(req.result ?? null);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

async function signIn(page: Page) {
  await page.goto(`/login${V1}`);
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
}

test.describe("ARENA-008 exercise library and emergency button", () => {
  test("placeholder library and guest-readable emergency tools; reminder stays in IndexedDB", async ({
    page,
  }) => {
    const outbound: string[] = [];
    page.on("request", (request) => {
      if (request.postData()) outbound.push(request.postData()!);
    });
    await signIn(page);
    await page.goto(`/participant/exercises${V1}`);
    await expect(page.getByRole("heading", { name: "مكتبة التمارين" })).toBeVisible();
    await expect(
      page.getByText("تمرين الدفع والاقتراب (إعادة التدريب التخيلي)", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("بانتظار المراجعة").first()).toBeVisible();
    await expectReviewChrome(page);
    await expectAccessible(page, "exercise library light");
    await page.getByRole("button", { name: "داكن" }).click();
    await expectAccessible(page, "exercise library dark");

    await page.goto(`/participant/emergency${V1}`);
    await expect(page.getByRole("heading", { name: "زر الطوارئ" })).toBeVisible();
    await expect(page.getByText("تنفس واسترخاء", { exact: true })).toBeVisible();
    await expect(page.getByText("تذكير شخصي", { exact: true })).toBeVisible();
    await expect(page.getByText("محتوى ديني حسب التفضيل", { exact: true })).toBeVisible();
    await page.getByLabel("تذكير شخصي على هذا الجهاز").fill("local-only reminder string");
    await page.getByRole("button", { name: "احفظ على هذا الجهاز" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "تم الحفظ على هذا الجهاز فقط" }),
    ).toBeVisible();
    expect(outbound.join(" ")).not.toContain("local-only reminder string");
    const stored = (await storedReminder(page)) as { owner: string; text: string };
    // Bound to the signed-in identity, so another account on this browser never sees it.
    expect(stored.text).toBe("local-only reminder string");
    expect(stored.owner).toBeTruthy();

    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await expectAccessible(page, "emergency at 360");
    expect(outbound.join(" ")).not.toContain("local-only reminder string");
  });

  test("a reminder left by another identity on this browser is deleted, never shown", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto(`/participant/emergency${V1}`);
    await expect(page.getByRole("heading", { name: "زر الطوارئ" })).toBeVisible();
    // What the previous account (or a pre-binding build) left on this device.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open("masaha-device-tools", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("personal-reminder");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("personal-reminder", "readwrite");
        tx.objectStore("personal-reminder").put(
          { owner: "another-account", text: "another account's reminder" },
          "reminder",
        );
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      });
    });
    await page.goto(`/participant/emergency${V1}`);
    await expect(page.getByRole("heading", { name: "زر الطوارئ" })).toBeVisible();
    await expect(page.getByLabel("تذكير شخصي على هذا الجهاز")).toHaveValue("");
    await expect(page.getByText("another account's reminder")).toHaveCount(0);
    await expect.poll(() => storedReminder(page)).toBeNull();
  });

  test("using the personal reminder logs the use and its craving — never the reminder text", async ({
    page,
  }) => {
    const uses: string[] = [];
    const outbound: string[] = [];
    page.on("request", (request) => {
      const body = request.postData();
      if (!body) return;
      outbound.push(body);
      if (new URL(request.url()).pathname === "/api/emergency/uses") uses.push(body);
    });
    await signIn(page);
    // Uses are dated in the tracking zone, so it is set first (client-side from here on).
    await page.goto(`/participant/tracking${V1}`);
    await page.getByRole("button", { name: "احفظ" }).click();
    await expect(page.getByTestId("streak")).toBeVisible();
    await page.getByRole("link", { name: "الطوارئ" }).first().click();
    await expect(page.getByRole("heading", { name: "زر الطوارئ" })).toBeVisible();

    await page.getByLabel("تذكير شخصي على هذا الجهاز").fill("my private reminder words");
    await page.getByRole("button", { name: "احفظ على هذا الجهاز" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "تم الحفظ على هذا الجهاز فقط" }),
    ).toBeVisible();
    const card = page
      .locator("section, article, div")
      .filter({ has: page.getByLabel("تذكير شخصي على هذا الجهاز") })
      .last();
    await card.getByRole("button", { name: "استخدم هذه الأداة" }).click();
    await page
      .getByRole("group", { name: "الرغبة قبل الاستخدام" })
      .getByText("7", { exact: true })
      .click();
    await page.getByRole("button", { name: "سجّل الاستخدام" }).click();
    await expect(page.getByRole("status").filter({ hasText: "تم تسجيل الاستخدام." })).toBeVisible();

    expect(uses).toHaveLength(1);
    const body = JSON.parse(uses[0]!) as Record<string, unknown>;
    expect(body).toMatchObject({
      versionId: "assessment-v1",
      cravingBefore: 7,
      cravingAfter: null,
    });
    expect(typeof body.toolKey).toBe("string");
    expect(outbound.join(" ")).not.toContain("my private reminder words");
    await expectAccessible(page, "emergency after logging a reminder use");
  });
});
