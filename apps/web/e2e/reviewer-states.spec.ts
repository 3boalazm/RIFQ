import { expect, test, type Page } from "./fixtures";

async function logIn(page: Page, email: string) {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  await page.getByLabel("البريد").fill(email);
  await page.getByLabel("كلمة المرور").fill("correct horse battery staple");
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/consents$/);
}

test("protected navigation goes back to pending consents without rendering comments", async ({
  page,
}) => {
  await logIn(page, "reviewer@example.invalid");
  await expect(page.getByTestId("consent-list")).toBeVisible();
  await page.getByRole("link", { name: "تعليقاتي" }).click();
  await expect(page.getByTestId("consent-list")).toBeVisible();
  await expect(page).toHaveURL(/\/consents$/);
  await expect(page.getByTestId("my-comments")).toHaveCount(0);
});

test("an invite manager can copy a newly issued link and revoke its invite", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await logIn(page, "admin@example.invalid");
  await page.getByTestId("accept-mock_data_notice").click();
  await page.getByTestId("accept-admin_terms").click();
  await page.getByRole("button", { name: "متابعة" }).click();
  await page.getByRole("link", { name: "الدعوات" }).click();
  await page.getByLabel("البريد المدعو").fill("new-reviewer@example.invalid");
  await page.getByTestId("create-invite").click();
  const url = await page.getByTestId("invite-url").innerText();
  await page.getByTestId("copy-invite").click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  const createdRow = page
    .getByTestId("invite-list")
    .getByRole("listitem")
    .filter({ hasText: "n***@example.invalid" });
  await createdRow.getByTestId("revoke-invite").click();
  await expect(page.getByTestId("invite-list")).toContainText("ملغاة");
  await expect(page.getByTestId("invite-url")).toHaveCount(0);
  await expect(createdRow.getByTestId("revoke-invite")).toHaveCount(0);
  const status = await page.evaluate(
    (inviteUrl) =>
      fetch(`/api/invites/${new URL(inviteUrl).pathname.split("/").at(-1)}`).then(
        (res) => res.status,
      ),
    url,
  );
  expect(status).toBe(410);
});

test("a published optional flag cannot make a policy-required consent skippable", async ({
  page,
}) => {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  await page.evaluate(async () => {
    const csrf = document.cookie
      .split("; ")
      .find((c) => c.startsWith("masaha_csrf="))!
      .slice(12);
    async function post(path: string, body: unknown, match?: string) {
      const response = await fetch(`/api/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-masaha-csrf": csrf,
          ...(match ? { "if-match": match } : {}),
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`${path}: ${response.status}`);
      return response;
    }
    await post("auth/login", { email: "owner@example.invalid", password: "mock-password" });
    const root = "admin/versions";
    const { payload } = await (await fetch(`/api/${root}/assessment-v0/payload`)).json();
    payload.consents.find(
      (c: { consentKey: string }) => c.consentKey === "reviewer_terms",
    ).required = false;
    const draft = await (
      await post(root, { versionId: "optional-flag", basedOnVersionId: "assessment-v0", payload })
    ).json();
    await post(`${root}/optional-flag/publish`, {}, draft.contentHash);
    await post("auth/logout", {});
  });
  // Stay in the same mock build so the reviewer sees the version just published.
  await page.getByLabel("البريد").fill("reviewer@example.invalid");
  await page.getByLabel("كلمة المرور").fill("mock-password");
  await page.getByTestId("login-submit").click();
  await page.getByTestId("accept-mock_data_notice").click();
  const terms = page.getByTestId("accept-reviewer_terms");
  await expect(terms).toBeEnabled(); // wait for the first acceptance to finish
  const next = page.getByRole("button", { name: "متابعة" });
  await expect(next).toBeDisabled();
  await terms.click();
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page).toHaveURL(/\/cases$/);
});
