import { expect, test } from "./fixtures";
test("approve and publish a review draft", async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  await page.getByLabel("البريد").fill("owner@example.invalid");
  await page.getByLabel("كلمة المرور").fill("mock-password");
  await page.getByTestId("login-submit").click();
  await page.getByRole("link", { name: "إصدارات التقييم" }).click();
  await page.getByRole("button", { name: /assessment-v0/ }).click();
  await page.getByLabel("معرّف المسودة الجديدة").fill("review-draft");
  await page.getByRole("button", { name: "إنشاء مسودة من الإصدار" }).click();
  await expect(page.getByRole("heading", { name: /review-draft/ })).toBeVisible();
  // A second editor saves after this screen loaded. Its save must not be overwritten.
  const editor = page.getByLabel("المحتوى بصيغة JSON");
  const mine = JSON.parse(await editor.inputValue());
  mine.meta.note += ".";
  const local = JSON.stringify(mine, null, 2);
  await editor.fill(local);
  const competingSave = await page.evaluate(async () => {
    const path = "/api/admin/versions/review-draft/payload";
    const current = await (await fetch(path)).json();
    current.payload.rules[0].logic = "(" + current.payload.rules[0].logic + ")";
    const csrf = document.cookie
      .split("; ")
      .find((c) => c.startsWith("masaha_csrf="))!
      .split("=")[1]!;
    return (
      await fetch(path, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "if-match": current.contentHash,
          "x-masaha-csrf": csrf,
        },
        body: JSON.stringify({ payload: current.payload }),
      })
    ).status;
  });
  expect(competingSave).toBe(200);
  await page.getByRole("button", { name: "حفظ المسودة" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "VERSION_CHANGED" })).toContainText(
    "VERSION_CHANGED",
  );
  await expect(editor).toHaveValue(local);
  await page.getByRole("button", { name: "إعادة تحميل الإصدار" }).click();
  await page.getByRole("button", { name: "عرض الفروق" }).click();
  await page.getByText("تعديل ·").click();
  await expect(page.getByText("logic", { exact: true })).toBeVisible();
  const item = page.locator('[data-item="config:meta"]');
  await item.locator("summary").click();
  await item.getByRole("button", { name: "اعتماد العنصر" }).click();
  await expect(item.locator("summary")).toContainText("معتمد");
  await page.getByRole("button", { name: "فحص الإصدار" }).click();
  await expect(page.getByText("اكتمل الفحص دون أخطاء")).toBeVisible();
  await page.getByRole("button", { name: "نشر الإصدار" }).click();
  await expect(page.getByRole("heading", { name: /review-draft · منشور/ })).toBeVisible();
  await expect(page.getByText(/تم النشر · عناصر تجريبية/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
