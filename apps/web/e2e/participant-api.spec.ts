import { execFileSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { connect } from "node:net";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type Page, guardContext } from "./fixtures";
import { middleChoiceIndex } from "../src/lib/answer-choice";
import { expectAccessible, expectReviewChrome } from "./helpers";

/**
 * ARENA-006b against the real API (contract 0.9.0-draft). The lead-owned runner supplies the API,
 * web bundle, a throwaway Postgres database and a harness-created participant as a run guard.
 * This spec starts a separate guest, completes the assessment, registers it, reads the dev-only
 * verification code from the API log, verifies it, and only then reads the result.
 *
 * The log contains the code but no email address. It is read only by this local e2e process; the
 * browser receives it solely through the test's code input. No real mailbox/account is used.
 */
const email = process.env.E2E_PARTICIPANT_EMAIL;
const passValue = process.env.E2E_PARTICIPANT_PASSWORD;
const apiLog = process.env.E2E_PARTICIPANT_API_LOG ?? "/tmp/run_participant_e2e.api.log";

test.describe("ARENA-006b against the real API", () => {
  test.skip(!email || !passValue, "run through the lead's participant API harness");

  test("guest → 202 submit → register → wrong code → verification → result", async ({ page }) => {
    await page.goto("/participant");
    await expect(page).toHaveURL(/\/consents(\?|$)/);
    await page.getByTestId("accept-participant_privacy_notice").click();
    await page.getByRole("button", { name: "متابعة" }).click();
    await expect(page.getByRole("heading", { name: "قبل أن نبدأ" })).toBeVisible();
    await expectReviewChrome(page);
    await expectAccessible(page, "guest audience — real API");

    const audience = await page.evaluate(async () => {
      const response = await fetch("/api/assessment/audience");
      return {
        cacheControl: response.headers.get("cache-control"),
        status: response.status,
        body: await response.json(),
      };
    });
    expect(audience.status).toBe(200);
    expect(audience.cacheControl).toContain("no-store");
    await page.getByTestId(`gate-age-${audience.body.ageBands[0].value}`).click({ force: true });
    await page.getByTestId(`gate-sex-${audience.body.sex[0].value}`).click({ force: true });
    await page.getByTestId("gate-start").click();
    await expect(page).toHaveURL(/\/participant\/attempt\//);

    const attemptId = page.url().split("/participant/attempt/")[1]!;
    const pinned = await page.evaluate(async (id) => {
      const response = await fetch("/api/assessment/attempts");
      const attempts = (await response.json()) as {
        attemptId: string;
        assessmentVersionId: string;
      }[];
      return attempts.find((attempt) => attempt.attemptId === id)?.assessmentVersionId ?? null;
    }, attemptId);
    expect(pinned).toBe(audience.body.assessmentVersionId);

    for (let step = 0; step < 20; step += 1) {
      const progress = page.getByTestId("participant-progress");
      await expect(progress).toBeVisible();
      const fields = page.locator("fieldset[data-testid^='item-']");
      for (let index = 0; index < (await fields.count()); index += 1) {
        const labels = fields.nth(index).locator("label");
        await labels.nth(middleChoiceIndex(await labels.count())).click();
      }
      const submit = page.getByTestId("submit-answers");
      if (await submit.count()) {
        await submit.click();
        break;
      }
      await page.getByTestId("save-and-next").click();
      await expect(progress).toContainText(`الخطوة ${step + 2} من`);
    }

    await expect(page).toHaveURL(/\/participant\/register$/);
    await expect(page.getByRole("heading", { name: "تسجيل البريد الإلكتروني" })).toBeVisible();
    const gated = await page.evaluate(async () => {
      const response = await fetch("/api/assessment/result");
      return { status: response.status, body: await response.json() };
    });
    expect(gated.status).toBe(403);
    expect(gated.body).toMatchObject({ code: "EMAIL_VERIFICATION_REQUIRED" });
    await expect(page.getByRole("heading", { name: "ملف الحالة" })).toHaveCount(0);
    const storageBeforeVerification = await page.evaluate(() => ({
      local: JSON.stringify(window.localStorage),
      session: JSON.stringify(window.sessionStorage),
    }));
    expect(storageBeforeVerification.local).not.toContain("referral");
    expect(storageBeforeVerification.session).not.toContain(
      "تواصل اليوم مع طبيب نفسي أو شخص تثق به.",
    );

    const registrationEmail = `participant-web-${randomUUID()}@example.invalid`;
    let logOffset = 0;
    try {
      logOffset = readFileSync(apiLog, "utf8").length;
    } catch {
      // The API log is created when the runner starts its local server.
    }
    await page.getByLabel("البريد الإلكتروني").fill(registrationEmail);
    await page.getByLabel("كلمة المرور").fill(`e2e-${randomUUID()}-secure-password`);
    await page.getByRole("button", { name: "أرسل رمز التأكيد" }).click();
    await expect(page.getByRole("heading", { name: "تأكيد البريد الإلكتروني" })).toBeVisible();
    await expectAccessible(page, "verification — real API");

    const readCode = async (): Promise<string | null> => {
      try {
        const contents = readFileSync(apiLog, "utf8").slice(logOffset);
        const matches = [
          ...contents.matchAll(/participant email verification code issued: code=(\d{6})/g),
        ];
        return matches.at(-1)?.[1] ?? null;
      } catch {
        return null;
      }
    };
    let verificationCode: string | null = null;
    for (let retry = 0; retry < 60 && !verificationCode; retry += 1) {
      verificationCode = await readCode();
      if (!verificationCode) await delay(200);
    }
    expect(verificationCode, "the non-production log transport emitted the code").toMatch(
      /^\d{6}$/,
    );

    const codeInput = page.getByLabel("رمز التأكيد المكوّن من ٦ أرقام");
    await codeInput.fill("000000");
    await page.getByRole("button", { name: "تأكيد البريد الإلكتروني" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "المحاولات المتبقية: 4" }),
    ).toBeVisible();
    await codeInput.fill(verificationCode!);
    await page.getByRole("button", { name: "تأكيد البريد الإلكتروني" }).click();
    await expect(page).toHaveURL(/\/participant\/result$/);

    const result = await page.evaluate(async (id) => {
      const response = await fetch(`/api/assessment/attempts/${id}/result`);
      return {
        status: response.status,
        cacheControl: response.headers.get("cache-control"),
        body: await response.json(),
      };
    }, attemptId);
    expect(result.status).toBe(200);
    expect(result.cacheControl).toContain("no-store");
    if (result.body.pathwayState === "REFERRAL_ACTIVE") {
      await expect(page.getByTestId("participant-referral")).toBeVisible();
      for (const text of result.body.referral.texts as string[])
        await expect(page.getByTestId("participant-referral")).toContainText(text);
    } else {
      await expect(page.getByTestId("participant-stage")).toHaveText(result.body.labels.stage);
      for (const title of Object.values(result.body.labels.scores as Record<string, string>)) {
        await expect(page.getByTestId("participant-profile")).toContainText(title);
      }
    }
    await expectAccessible(page, "verified result — real API");
  });

  test("ARENA-011: a share link read in another context, a notice change, revoke without accepting", async ({
    page,
    browser,
  }) => {
    // The notice change is a database edit (as apps/api/test/integration/report.test.ts does it):
    // the harness account's consent rows go, so it owes the notice again on its next request.
    const databaseUrl = process.env.DATABASE_URL?.split("?")[0];
    test.skip(!databaseUrl, "needs the harness database to change the notice");

    await page.goto("/login");
    await page.getByLabel("البريد الإلكتروني").fill(email!);
    await page.getByLabel("كلمة المرور").fill(passValue!);
    await page.getByTestId("login-submit").click();
    await expect(page).toHaveURL(/\/consents(\?|$)/);
    await acceptAll(page);

    await page.goto("/participant/report");
    await expect(page.getByTestId("report-view")).toBeVisible();
    await page.getByTestId("share-create").click();
    const link = (await page.getByTestId("share-link").textContent())!.trim();
    expect(link).toMatch(/\/shared#[A-Za-z0-9_-]{43}$/);
    const item = page.getByTestId("share-item");
    await expect(item).toHaveAttribute("data-state", "active");
    await expect(page.getByTestId("share-last-opened")).toHaveText("لم يُفتح بعد");

    // A separate browser context: no cookie, no session — only the link. Through the built web
    // proxy, the body streams to the API and the page renders the live report.
    const reader = await browser.newContext();
    const readerCsp = await guardContext(reader);
    const readerPage = await reader.newPage();
    await readerPage.goto(link);
    await expect(readerPage.getByTestId("shared-expires")).toBeVisible();
    expect(new URL(readerPage.url()).hash).toBe("");
    const download = readerPage.waitForEvent("download");
    await readerPage.getByTestId("shared-pdf").click();
    const pdf = await download;
    expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
    await expectAccessible(readerPage, "shared report — real API");

    await page.reload();
    await expect(page.getByTestId("share-item").first()).toContainText("فُتح 2 مرة");
    await expect(page.getByTestId("share-last-opened")).toContainText("آخر فتح");

    // psql expands :'email' (quoted, injection-safe) only in statements read from stdin, not -c.
    // The stored email is a field envelope (ARENA-012b): the account is found by its keyed lookup,
    // computed by the runner with this run's key. A missed row would leave the notice accepted.
    const lookup = process.env.E2E_PARTICIPANT_EMAIL_LOOKUP;
    expect(lookup, "E2E_PARTICIPANT_EMAIL_LOOKUP (set by run_participant_e2e.sh)").toBeTruthy();
    const deleted = execFileSync(
      "psql",
      ["-q", "-tA", "-v", "ON_ERROR_STOP=1", "-v", `lookup=${lookup}`, databaseUrl!],
      {
        input:
          "WITH d AS (DELETE FROM identity.consent WHERE account_id = (SELECT id FROM identity.account WHERE email_lookup = :'lookup') RETURNING 1) SELECT count(*) FROM d;\n",
        stdio: ["pipe", "pipe", "pipe"],
      },
    )
      .toString()
      .trim();
    expect(Number(deleted)).toBeGreaterThan(0);
    await page.goto("/participant/report");
    await expect(page).toHaveURL(/\/consents(\?|$)/);
    await page.getByTestId("consents-shares").click();
    await expect(page).toHaveURL(/\/participant\/shares$/);
    await expect(page.getByTestId("shares-pending")).toBeVisible();
    await page.getByTestId("share-revoke").click();
    await page.getByRole("button", { name: "نعم، ألغِ" }).click();
    await expect(page.getByTestId("share-item").first()).toHaveAttribute("data-state", "inactive");
    await expect(page).toHaveURL(/\/participant\/shares$/); // still not accepted

    const again = await reader.newPage();
    await again.goto(link);
    await expect(again.getByTestId("shared-unavailable")).toBeVisible();
    // After the reader's last page (the revoked link's unavailable state): none in its context.
    expect(readerCsp(), "CSP violations in the reader's context").toEqual([]);
    await reader.close();
  });

  test("ARENA-012a: the export downloads a JSON file; delete is not enabled (503) and keeps the account", async ({
    page,
  }) => {
    await page.goto("/login");
    await page.getByLabel("البريد الإلكتروني").fill(email!);
    await page.getByLabel("كلمة المرور").fill(passValue!);
    await page.getByTestId("login-submit").click();
    // Wait for the sign-in to land before navigating (a goto would abort the login request).
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    await page.goto("/participant/privacy");
    await expect(page).toHaveURL(/\/participant\/privacy$/);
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
    expect((parsed.account as { email: string }).email).toBe(email);

    await page.getByTestId("privacy-delete-start").click();
    await page.getByTestId("privacy-delete-password").fill(passValue!);
    await page.getByTestId("privacy-delete-confirm").click();
    await expect(page.getByTestId("privacy-delete-error")).toHaveText(
      "حذف الحساب غير متاح بعد في هذه النسخة. لم يُحذف شيء.",
    );
    expect(await page.evaluate(async () => (await fetch("/api/me")).status)).toBe(200);
    // ARENA-012b: an answer the real API wrote, forwarded by the built web proxy, carries the API
    // policy exactly once (the proxy sets, never appends).
    const forwarded = await page.request.get("/api/me");
    expect(forwarded.headers()["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    expect(forwarded.headers()["x-content-type-options"]).toBe("nosniff");
    expect(forwarded.headers()["cross-origin-resource-policy"]).toBe("same-origin");
    await expectAccessible(page, "privacy — real API");
  });
});

test.describe("ARENA-011 shared reads through the web bundle", () => {
  test.skip(!email || !passValue, "run through the lead's participant API harness");

  test("the address limit answers 429 while the request body is still open", async ({
    request,
  }) => {
    const base = new URL(process.env.E2E_BASE_URL ?? "http://127.0.0.1:3302");
    // A bucket of its own (a documentation address, RFC 5737): the API keys the limit by the
    // client address the proxy chain reports, so this test cannot starve the others.
    const address = `198.51.100.${randomInt(1, 255)}`;
    const dead = JSON.stringify({ token: "A".repeat(43) });
    for (let i = 0; i < 30; i += 1) {
      const response = await request.post("/api/shared/report", {
        headers: { "content-type": "application/json", "x-forwarded-for": address },
        data: dead,
      });
      expect(response.status()).toBe(404);
    }

    // The 31st read: headers and a first part of the body only. If anything on the way (the
    // built web server, its route handler, the proxy) waited for the whole body, no answer could
    // arrive before the body ends, and the socket would sit until the timeout.
    const answer = await new Promise<{ head: string; bodyOpen: boolean }>((resolve, reject) => {
      const socket = connect(Number(base.port), base.hostname);
      let bodyOpen = true;
      let received = "";
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("no answer while the body was open (buffered somewhere)"));
      }, 8_000);
      socket.on("connect", () => {
        socket.write(
          [
            "POST /api/shared/report HTTP/1.1",
            `Host: ${base.host}`,
            "Content-Type: application/json",
            `X-Forwarded-For: ${address}`,
            "Content-Length: 4096",
            "",
            '{"token":"',
          ].join("\r\n"),
        );
      });
      socket.on("data", (chunk) => {
        received += chunk.toString("latin1");
        if (received.includes("\r\n\r\n")) {
          clearTimeout(timer);
          resolve({ head: received.split("\r\n\r\n")[0]!, bodyOpen });
          bodyOpen = false;
          socket.destroy();
        }
      });
      socket.on("error", reject);
    });
    expect(answer.bodyOpen).toBe(true);
    expect(answer.head).toMatch(/^HTTP\/1\.1 429 /);
    expect(answer.head.toLowerCase()).toContain("retry-after:");
  });
});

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
