import { expect, test, type Page } from "./fixtures";

/**
 * ARENA-012b — the web's security headers on the served build, one assertion per header, and no
 * Content-Security-Policy violation while the main screens render and hydrate (a blocked script or
 * style would show up here, and the rest of the e2e suite runs under the same policy).
 */
const PARTICIPANT = {
  email: "participant@example.invalid",
  password: "correct horse battery staple",
};

/** Collects every CSP violation the page reports, from the first byte of every document. */
async function watchViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = seen;
    document.addEventListener("securitypolicyviolation", (e) => {
      seen.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
    });
  });
  const console: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to (execute|load|apply)/i.test(message.text())) {
      console.push(message.text());
    }
  });
  return async () => [
    ...console,
    ...((await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])) ?? []),
  ];
}

const policyOf = (header: string | undefined) =>
  new Map(
    (header ?? "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...values] = part.split(/\s+/);
        return [name!, values] as const;
      }),
  );

test.describe("ARENA-012b — web security headers", () => {
  test("every page response carries each header; the CSP nonce is fresh per request", async ({
    page,
  }) => {
    const first = await page.request.get("/login");
    const second = await page.request.get("/login");
    for (const response of [first, second]) {
      const h = response.headers();
      expect(h["x-content-type-options"]).toBe("nosniff");
      expect(h["referrer-policy"]).toBe("no-referrer");
      expect(h["x-frame-options"]).toBe("DENY");
      expect(h["cross-origin-opener-policy"]).toBe("same-origin");
      expect(h["cross-origin-resource-policy"]).toBe("same-origin");
      expect(h["permissions-policy"]).toContain("camera=()");
      expect(h["permissions-policy"]).toContain("geolocation=()");
      // HSTS is the TLS proxy's job.
      expect(h["strict-transport-security"]).toBeUndefined();
      expect(h["x-powered-by"]).toBeUndefined();
    }
    const a = policyOf(first.headers()["content-security-policy"]);
    const b = policyOf(second.headers()["content-security-policy"]);
    expect(a.get("default-src")).toEqual(["'self'"]);
    expect(a.get("frame-ancestors")).toEqual(["'none'"]);
    expect(a.get("connect-src")).toEqual(["'self'"]);
    expect(a.get("object-src")).toEqual(["'none'"]);
    expect(a.get("base-uri")).toEqual(["'none'"]);
    expect(a.get("style-src-attr")).toEqual(["'none'"]);
    const script = a.get("script-src") ?? [];
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    const nonceA = script.find((v) => v.startsWith("'nonce-"));
    const nonceB = (b.get("script-src") ?? []).find((v) => v.startsWith("'nonce-"));
    expect(nonceA).toMatch(/^'nonce-[A-Za-z0-9+/=]{16,}'$/);
    expect(nonceB).not.toBe(nonceA);
    // The rendered scripts carry that request's nonce.
    const html = await first.text();
    const value = nonceA!.slice("'nonce-".length, -1);
    expect(html).toContain(`nonce="${value}"`);
  });

  test("a prefetch request for a page still gets the policy and its nonce", async ({ page }) => {
    const response = await page.request.get("/login", {
      headers: { "next-router-prefetch": "1", rsc: "1" },
    });
    const csp = policyOf(response.headers()["content-security-policy"]);
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
    const nonce = (csp.get("script-src") ?? []).find((v) => v.startsWith("'nonce-"));
    expect(nonce).toBeDefined();
    const plain = await page.request.get("/login", { headers: { "next-router-prefetch": "1" } });
    const plainNonce = policyOf(plain.headers()["content-security-policy"])
      .get("script-src")
      ?.find((v) => v.startsWith("'nonce-"));
    expect(await plain.text()).toContain(`nonce="${plainNonce!.slice(7, -1)}"`);
  });

  test("/api answers written by the web proxy carry the API policy (mock build 503)", async ({
    page,
  }) => {
    const response = await page.request.get("/api/does-not-matter");
    expect(response.status()).toBe(503);
    const h = response.headers();
    expect(h["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    expect(h["cross-origin-resource-policy"]).toBe("same-origin");
    expect(h["permissions-policy"]).toContain("camera=()");
    // A method no route exports: the framework answers before any handler, with the API policy.
    const unsupported = await page.request.fetch("/api/anything", { method: "PROPFIND" });
    expect(unsupported.status()).toBeGreaterThanOrEqual(400);
    expect(unsupported.headers()["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    expect(unsupported.headers()["x-frame-options"]).toBe("DENY");
  });

  test("the main screens render and hydrate with no CSP violation", async ({ page }) => {
    const violations = await watchViolations(page);
    for (const path of ["/login", "/shared", "/cases"]) {
      await page.goto(path);
      await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
    }
    // A signed-in participant: consents, home, the questionnaire's progress bar, privacy.
    await page.goto("/login");
    await page.getByLabel("البريد الإلكتروني").fill(PARTICIPANT.email);
    await page.getByLabel("كلمة المرور").fill(PARTICIPANT.password);
    await page.getByTestId("login-submit").click();
    await expect(page).toHaveURL(/\/consents(\?|$)/);
    await page.goto("/participant/privacy");
    await expect(page.getByTestId("privacy-export")).toBeVisible();
    expect(await violations()).toEqual([]);
  });
});
