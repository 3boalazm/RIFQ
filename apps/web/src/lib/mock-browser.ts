"use client";

/**
 * Starts MSW in the browser when the review build runs in mock mode. The worker file is generated
 * into `public/` by `pnpm --filter web mocks:init` (msw CLI) and served from the same origin — no
 * third-party request is ever made.
 */
import { API_MODE } from "./api";
import { PARTICIPANT_SURFACE_ENABLED } from "./participant-flag";
import { MOCK_DEMO_ENABLED } from "./mock-demo-flag";

let started: Promise<void> | null = null;

/**
 * Mock-only scenario switches, read once when the worker boots (`?mock=...` on the first page).
 *
 * They exist so the e2e can reach the states the server produces without a real server: a
 * review-mode surface (`surface-disabled`), a closed attempt (`attempt-closed`, the 409
 * ATTEMPT_CLOSED path), a new privacy-notice text version mid-flow (`notice-rotation`, D35) and the
 * published assessment-v1 content (`content-v1`, contract 0.11.0-draft).
 * None of them is a route: they only change which in-memory answers the handlers give.
 */
function scenarioFromLocation(): {
  surfaceDisabled?: boolean;
  closedAttempts?: boolean;
  rotateNoticeAfterAttempts?: number;
  contentV1?: boolean;
  contentLibrary?: boolean;
  insightsRecords?: boolean;
  deletionEnabled?: boolean;
  slowReads?: boolean;
  demo?: boolean;
} {
  if (typeof location === "undefined") return {};
  const mock = new URLSearchParams(location.search).get("mock");
  switch (mock) {
    case "reset":
      // Demo only: forget everything this browser kept (accounts registered in the demo included)
      // and start again from the clean demo. The parameter is dropped so a reload does not repeat it.
      for (const area of [localStorage, sessionStorage]) {
        for (const key of Object.keys(area)) if (key.startsWith("masaha.mock.")) area.removeItem(key);
      }
      history.replaceState(null, "", location.pathname);
      return MOCK_DEMO_ENABLED ? { demo: true } : {};
    case "demo":
      // The populated demo (packages/mocks/src/demo.ts): every screen starts with linked records.
      return { demo: true };
    case "surface-disabled":
      return { surfaceDisabled: true };
    case "attempt-closed":
      return { closedAttempts: true };
    case "notice-rotation":
      return { rotateNoticeAfterAttempts: 1 };
    case "content-v1":
      // assessment-v1 (exercises + emergency) published over v0, as the review-mode seed does.
      return { contentV1: true };
    case "content-library":
      // Experimental fixture version with placeholder articles published over v1 (ARENA-009).
      return { contentLibrary: true };
    case "deletion":
      // Mock-only: deleteMyAccount enabled, to show the 204 path (off in every real build, D51).
      return { deletionEnabled: true };
    case "insights":
      // Deterministic tracking rows planted yesterday evening, so the insights card's numbers do
      // not depend on the hour the browser runs at (ARENA-010).
      return { insightsRecords: true };
    case "slow":
      // Every mock answer takes 3 s: the performance budget's control (e2e/performance.spec.ts)
      // proves the measurement waits for the data-bound content, not just the first paint.
      return { slowReads: true };
    default:
      // A demo deployment (NEXT_PUBLIC_MOCK_DEMO=on, inlined at build time) opens on the populated
      // demo when no other scenario is asked for. Every other build, the e2e ones included, starts
      // empty as before.
      return mock === null && MOCK_DEMO_ENABLED ? { demo: true } : {};
  }
}

export function startMocks(): Promise<void> {
  if (started) return started;
  started = (async () => {
    if (API_MODE !== "mock") return;
    const [{ worker }, { createHandlers }, { delay, http, passthrough }] = await Promise.all([
      import("@/mocks/worker"),
      import("@masaha/mocks"),
      import("msw"),
    ]);
    // A deterministic CSRF cookie so the double-submit header the client sends is readable.
    if (!document.cookie.includes("masaha_csrf=")) {
      document.cookie = "masaha_csrf=mock-csrf-token; Path=/; SameSite=Lax";
    }
    const { slowReads, ...scenario } = scenarioFromLocation();
    worker.use(
      // `?mock=slow`: every /api answer waits 3 s first, then falls through to its handler.
      ...(slowReads
        ? [
            http.all(/\/api\//, async () => {
              await delay(3_000);
            }),
          ]
        : []),
      ...createHandlers({
        latency: 120,
        ...scenario,
        // The participant surface is compiled in only when the build asked for it: with the flag
        // off (every review image) no participant route exists in the mock either, so the screens
        // and the API behind them disappear together (D36 review of #22).
        participant: PARTICIPANT_SURFACE_ENABLED,
      }),
      // Next app-router navigations fetch same-origin server components, not mock API data.
      http.get(
        ({ request }) => {
          const url = new URL(request.url);
          return (
            url.origin === location.origin &&
            request.headers.get("RSC") === "1" &&
            !/^\/api(?:\/|$)/i.test(url.pathname)
          );
        },
        () => passthrough(),
      ),
    );
    await worker.start({
      onUnhandledRequest: "error",
      serviceWorker: { url: "/mockServiceWorker.js" },
    });
  })();
  return started;
}
