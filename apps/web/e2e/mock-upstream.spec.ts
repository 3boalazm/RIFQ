import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";
import { expect, test } from "./fixtures";

test("a built mock app never forwards unhandled API requests to a configured upstream", async ({}, info) => {
  test.skip(
    // E2E_LOCAL_BUILD: the server at E2E_BASE_URL is this checkout's own mock build
    // (scripts/ci/web-e2e.sh), so the built bundle this check starts is on disk.
    info.project.name !== "chromium" ||
      (Boolean(process.env.E2E_BASE_URL) && process.env.E2E_LOCAL_BUILD !== "1"),
    "Server-only check; requires the local Playwright mock build",
  );

  let upstreamRequests = 0;
  const upstream = createServer((_req, res) => {
    upstreamRequests++;
    res.end("upstream reached");
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");

  // Start the already-built bundle with an origin supplied only at runtime (like Compose).
  const child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--port", "0", "--hostname", "127.0.0.1"],
    {
      cwd: path.resolve(__dirname, ".."),
      env: {
        ...process.env,
        NEXT_DIST_DIR: process.env.E2E_DIST_DIR ?? ".next-e2e",
        NEXT_PUBLIC_API_MODE: "api", // The compiled mock mode must win over the runtime environment.
        API_INTERNAL_URL: `http://127.0.0.1:${address.port}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const closed = once(child, "close");
  let logs = "";
  child.stdout.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    logs += chunk.toString();
  });
  try {
    await expect
      .poll(() => /Ready in/.test(logs), { message: "The second Next server should start" })
      .toBe(true);
    const base = logs.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (!base) throw new Error(`Could not determine the Next server URL:\n${logs}`);
    // No browser/service worker here: the server must fail closed on its own.
    const response = await fetch(`${base}/api/not-handled-by-msw`, {
      signal: AbortSignal.timeout(5000),
    });
    expect.soft(upstreamRequests).toBe(0);
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect(await response.json()).toMatchObject({ code: "MOCK_BUILD_NO_UPSTREAM", status: 503 });
  } finally {
    child.kill();
    await closed;
    upstream.close();
  }
});

test("the mock worker rejects unhandled API fetches instead of sending them to Next", async ({
  page,
}) => {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-mocks", "ready");
  const outcome = await page.evaluate(async () => {
    const response = await fetch("/api/not-handled-by-msw");
    return { status: response.status, body: await response.json() };
  });
  // MSW turns the strict-strategy exception into a synthetic 500, not the server's 503.
  expect(outcome.status).toBe(500);
  expect(outcome.body.message).toContain('"error" strategy');
});
