import { expect, test } from "./fixtures";
import type { Locator, Page } from "@playwright/test";

/**
 * ARENA-MASTER 012 (release hardening): web performance budget on mock data, 2.5 s (the "good"
 * Largest Contentful Paint threshold), for a cold document load of the entry screens on the
 * production build the suite already serves. Two numbers per screen, both under the budget:
 *  - LCP, from a buffered PerformanceObserver;
 *  - "content ready": the time from navigation start until the screen's data-bound content (not a
 *    heading or a loading state) is visible — an upper bound, read right after Playwright sees it.
 * The control proves the second number is bound to the data: with every mock answer delayed 3 s
 * (`?mock=slow`) the same measurement is over budget.
 */
const BUDGET_MS = 2_500;

async function measure(page: Page, content: Locator): Promise<{ lcp: number; ready: number }> {
  await expect(content).toBeVisible({ timeout: 15_000 });
  return page.evaluate(
    () =>
      new Promise<{ lcp: number; ready: number }>((resolve) => {
        const ready = performance.now();
        let lcp = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) lcp = Math.max(lcp, entry.startTime);
        }).observe({ type: "largest-contentful-paint", buffered: true });
        // Buffered entries are delivered asynchronously; two frames let them arrive.
        requestAnimationFrame(() => requestAnimationFrame(() => resolve({ lcp, ready })));
      }),
  );
}

function overBudget(label: string, m: { lcp: number; ready: number }): string[] {
  const problems: string[] = [];
  if (m.lcp <= 0) problems.push(`${label}: no largest-contentful-paint entry was recorded`);
  if (m.lcp >= BUDGET_MS) problems.push(`${label}: LCP ${Math.round(m.lcp)} ms`);
  if (m.ready >= BUDGET_MS) problems.push(`${label}: content ready at ${Math.round(m.ready)} ms`);
  return problems;
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("البريد").fill("reviewer@example.invalid");
  await page.getByLabel("كلمة المرور").fill("mock-password");
  await page.getByTestId("login-submit").click();
  // A first sign-in lands on the consents screen (it owes the notice and consents).
  await expect(page).toHaveURL(/\/consents(\?|$)/);
}

const consentItems = (page: Page) => page.getByTestId("consent-list").locator("li").first();

test.describe(`performance budget (${BUDGET_MS} ms, mock data, cold load)`, () => {
  test("sign-in screen", async ({ page }) => {
    await page.goto("/login");
    const m = await measure(page, page.getByTestId("login-submit"));
    expect(overBudget("/login", m)).toEqual([]);
  });

  test("consents screen with its consent list", async ({ page }) => {
    await signIn(page);
    await page.reload();
    const m = await measure(page, consentItems(page));
    expect(overBudget("/consents", m)).toEqual([]);
  });

  test("control: the same measurement fails when the consent data arrives late", async ({
    page,
  }) => {
    await signIn(page);
    // A cold load with every mock answer delayed 3 s.
    await page.goto("/consents?mock=slow");
    const m = await measure(page, consentItems(page));
    expect(overBudget("/consents (slow)", m).join("; ")).toContain("content ready at");
  });
});
