import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const SHOTS = path.join(__dirname, "..", "test-results", "at01");

/** One screenshot per step, named by step number so the evidence is reviewable in order. */
export async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({
    path: path.join(SHOTS, test.info().project.name, `${name}.png`),
    fullPage: true,
  });
}

/** WCAG 2.2 A/AA gate for the screens AT-01 requires (design-guidelines §12). */
export async function expectAccessible(page: Page, label: string): Promise<void> {
  // Colour transitions (a theme switch, a chip turning selected) must have settled: axe measures
  // computed colours, and mid-transition values are neither theme's (seen on #47: a chip read
  // #9f9be9 on #39385b, between the light and dark tokens). Only RUNNING, FINITE CSS transitions
  // are awaited (never looping or paused animations), with a short deadline and a clear failure.
  const settled = await page.evaluate(async () => {
    const running = document
      .getAnimations()
      .filter(
        (animation) =>
          animation instanceof CSSTransition &&
          animation.playState === "running" &&
          Number.isFinite(animation.effect?.getComputedTiming().endTime ?? Infinity),
      );
    const deadline = new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), 2_000),
    );
    const done = Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
    return (await Promise.race([done.then(() => "settled" as const), deadline])) === "settled";
  });
  expect(settled, `${label}: CSS transitions did not settle within 2 s before the axe check`).toBe(
    true,
  );
  // After a client-side navigation Next.js sets the new document title a moment after the new
  // screen renders (seen on #63: axe "document-title" on the guest gate, first project only). Wait
  // for a non-empty title; a page that never gets one still fails here, with its label.
  await expect(page, `${label}: the document has no title`).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations, `${label}: ${results.violations.map((v) => v.id).join(", ")}`).toEqual(
    [],
  );
}

/** The Arabic UI is RTL and the review banner is on every screen (ARENA-003). */
export async function expectReviewChrome(page: Page): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByTestId("review-banner")).toContainText("نسخة مراجعة");
  await expect(page.getByTestId("review-banner")).toContainText("بيانات افتراضية");
  await expect(page.getByTestId("review-banner")).toContainText("غير معتمد");
}
