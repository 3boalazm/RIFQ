import { expect, test, type Page } from "./fixtures";

/**
 * The review image, in a browser (D36 review of #22, finding 3).
 *
 * The built-image check in CI reads the prerendered HTML, and the participant pages are
 * client-rendered behind the session check — so the strongest statement that script can make is
 * `data-participant-surface="off"` on `<html>`. This spec closes the other half: after hydration, in
 * a build with the flag off, those three routes show the unavailable state, ask the participant API
 * for nothing, and the API does not answer them either (the mock has no participant handler there).
 *
 * It runs against any base URL and is skipped unless the run is aimed at a review image:
 *
 *   E2E_REVIEW_SURFACE=1 \
 *   E2E_BASE_URL=http://127.0.0.1:3100 \
 *   pnpm --filter web exec playwright test review-surface
 *
 * The reviewer account is the review image's own (mock mode); override it with
 * `E2E_REVIEWER_EMAIL` / `E2E_REVIEWER_PASSWORD` when pointing at a different build.
 */
const RUN = process.env.E2E_REVIEW_SURFACE === "1";
const REVIEWER = {
  email: process.env.E2E_REVIEWER_EMAIL ?? "reviewer@example.invalid",
  password: process.env.E2E_REVIEWER_PASSWORD ?? "correct horse battery staple",
};

const ROUTES = ["/participant", "/participant/result", "/participant/compare"] as const;

declare global {
  interface Window {
    /** Every URL the page's own code passed to `fetch`, recorded from the first script on. */
    __fetchedUrls?: string[];
  }
}

/**
 * Record the page's `fetch` calls before any app code runs. A request the service worker answers
 * never reaches Playwright's network events, so counting them from inside the page is the only way
 * to prove the screens asked for nothing.
 */
async function recordFetches(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const urls: string[] = [];
    window.__fetchedUrls = urls;
    const original = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      } catch {
        urls.push("<unreadable request>");
      }
      return original(input as RequestInfo, init);
    };
  });
}

/** The participant operations the review build must never call. */
async function participantCalls(page: Page): Promise<string[]> {
  const urls = await page.evaluate(() => window.__fetchedUrls ?? []);
  return urls.filter((url) => /\/api\/assessment(?:\/|$|\?)/.test(url));
}

test.describe("the review image has no participant surface", () => {
  test.skip(!RUN, "needs E2E_REVIEW_SURFACE=1 and a review image (mock mode, flag off)");

  test("the three participant routes say so, and neither the page nor the API answers for them", async ({
    page,
  }) => {
    await recordFetches(page);

    await page.goto("/login");
    // The build says which side of the switch it was compiled with, before anything else runs.
    await expect(page.locator("html")).toHaveAttribute("data-participant-surface", "off");

    await page.getByLabel("البريد الإلكتروني").fill(REVIEWER.email);
    await page.getByLabel("كلمة المرور").fill(REVIEWER.password);
    await page.getByTestId("login-submit").click();
    await expect(page).not.toHaveURL(/\/login$/);

    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.locator("html")).toHaveAttribute("data-participant-surface", "off");
      // After hydration — the page is client-rendered behind the session check, so this is the
      // state the app settles on, not a prerender artefact.
      await expect(page.getByTestId("participant-unavailable")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("heading", { name: /غير متاح/ })).toBeVisible();

      // Nothing on this route asked the participant API for anything.
      expect(await participantCalls(page), `participant requests on ${route}`).toEqual([]);

      // And the API does not answer it either: no participant handler exists in the review build,
      // so this is not a 200 carrying an `assessmentVersionId`.
      const answer = await page.evaluate(async () => {
        try {
          const response = await fetch("/api/assessment/audience");
          let body: unknown = null;
          try {
            body = await response.json();
          } catch {
            body = null;
          }
          return {
            status: response.status,
            hasVersionId: Boolean(
              body && typeof body === "object" && "assessmentVersionId" in (body as object),
            ),
          };
        } catch {
          // A refused request is also "no participant data": record it as such.
          return { status: 0, hasVersionId: false };
        }
      });
      expect(answer.hasVersionId, `audience data served on ${route}`).toBe(false);
      expect(answer.status === 200 && answer.hasVersionId, `200 with a version on ${route}`).toBe(
        false,
      );
    }
  });
});
