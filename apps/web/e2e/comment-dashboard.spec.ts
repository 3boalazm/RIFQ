import { expect, test } from "./fixtures";
test("approver filters exported comments; reviewer cannot access the export or its navigation", async ({
  page,
}) => {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  await page.getByLabel("البريد").fill("reviewer@example.invalid");
  await page.getByLabel("كلمة المرور").fill("mock-password");
  await page.getByTestId("login-submit").click();
  for (const k of ["mock_data_notice", "reviewer_terms"])
    await page.getByTestId("accept-" + k).click();
  await page.getByRole("button", { name: "متابعة" }).click();
  await expect(page).toHaveURL(/\/cases$/);
  await expect(page.getByRole("link", { name: "تعليقات المراجعين" })).toHaveCount(0);
  const statuses = await page.evaluate(async () => {
    const headers = {
      "content-type": "application/json",
      "x-masaha-csrf": document.cookie
        .split("; ")
        .find((c) => c.startsWith("masaha_csrf="))!
        .slice(12),
    };
    const post = (p: string, b: unknown) =>
      fetch("/api/" + p, { method: "POST", headers, body: JSON.stringify(b) });
    const attempt = await (await post("review/mock-cases/case-0/attempts", {})).json();
    const results = [];
    for (const key of ["rule:R01", "rule:R02"])
      results.push(
        (
          await post("review/comments", {
            attemptId: attempt.attemptId,
            itemType: "rule",
            itemKey: key,
            body: key,
          })
        ).status,
      );
    results.push((await fetch("/api/admin/comments/export")).status);
    const me = await (
      await post("auth/login", { email: "approver@example.invalid", password: "mock-password" })
    ).json();
    for (const key of me.pendingConsents)
      await post("consents", { consentKey: key, textVersion: "2026-11-19.1", accepted: true });
    return results;
  });
  expect(statuses).toEqual([201, 201, 403]);
  await page.getByRole("navigation").getByRole("link", { name: "تعليقاتي" }).click();
  await page.getByRole("link", { name: "تعليقات المراجعين", exact: true }).click();
  const rows = page.getByTestId("export-comment");
  await expect(rows).toHaveCount(2);
  for (const [label, value] of [
    ["الإصدار", "assessment-v0"],
    ["المراجع", "mock-reviewer"],
    ["العنصر", "rule:R01"],
  ] as const) {
    const filter = page.getByLabel(label, { exact: true });
    await filter.fill("no-match");
    await expect(rows).toHaveCount(0);
    await filter.fill(value!);
  }
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("rule:R01");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
