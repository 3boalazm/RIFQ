import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";

/**
 * Every e2e test runs under the served Content-Security-Policy (ARENA-012b) and FAILS on any
 * violation — a blocked script, style or connection anywhere in the suite. Two independent signals,
 * so coverage does not hang on console wording: the browser's `securitypolicyviolation` event
 * (reported through a binding, so it survives navigations) and the console message.
 * Specs import { test, expect } from here; a context a test opens itself (browser.newContext())
 * is guarded with guardContext().
 */
export async function guardContext(context: BrowserContext): Promise<() => string[]> {
  const seen: string[] = [];
  await context.exposeBinding("__masahaCspViolation", (_source, text: string) => {
    seen.push(`event: ${text}`);
  });
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __masahaCspViolation: (t: string) => void }).__masahaCspViolation(
        `${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`,
      );
    });
  });
  const watch = (page: Page) =>
    page.on("console", (message) => {
      if (/Content Security Policy/i.test(message.text())) seen.push(`console: ${message.text()}`);
    });
  context.pages().forEach(watch);
  context.on("page", watch);
  return () => seen;
}

export const test = base.extend<{ cspGuard: void }>({
  cspGuard: [
    async ({ context }, use, testInfo) => {
      const violations = await guardContext(context);
      await use();
      expect(violations(), `CSP violations in "${testInfo.title}"`).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
export type { Page } from "@playwright/test";
