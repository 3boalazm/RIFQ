import { afterAll, beforeAll, expect, it } from "vitest";
import { setupServer } from "msw/node";
import type { AssessmentVersionData } from "@masaha/assessment";
import { assessmentV1Data } from "./fixtures.js";
import { createLibraryHandlers, createLibraryStore, MOCK_LIBRARY_ARTICLES } from "./library.js";

/**
 * GPT on #39: the mock daily pick must not be stored after a referral activates while the pick is
 * being computed. The hash is held open (an injected digest) while the referral flag flips.
 */
const ORIGIN = "http://localhost";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

it("a referral activated while the daily pick is hashing answers 409 and stores no pick", async () => {
  const store = createLibraryStore();
  let referral = false;
  let release: (value: bigint) => void = () => undefined;
  let hashing: () => void = () => undefined;
  const started = new Promise<void>((resolve) => (hashing = resolve));
  const doc = {
    ...assessmentV1Data,
    articles: MOCK_LIBRARY_ARTICLES,
  } as unknown as AssessmentVersionData;
  server.resetHandlers(
    ...createLibraryHandlers(store, {
      baseUrl: `${ORIGIN}/api`,
      latency: 0,
      actor: () => ({
        accountId: "p1",
        roles: ["user"],
        pendingConsents: [],
        guest: false,
        emailVerified: true,
      }),
      activeVersionId: () => "assessment-v1-lib",
      document: () => doc,
      csrfValid: () => true,
      pathwayReferralActive: () => referral,
      trackingSettings: () => ({ timeZone: "Asia/Riyadh", startedOn: "2026-11-01" }),
      digest: () =>
        new Promise<bigint>((resolve) => {
          release = resolve;
          hashing();
        }),
    }),
  );
  const pending = fetch(`${ORIGIN}/api/library/daily`);
  await started; // the gates passed; the handler is waiting on the hash
  referral = true;
  release(0n);
  const response = await pending;
  expect(response.status).toBe(409);
  expect(((await response.json()) as { code: string }).code).toBe("PATHWAY_REFERRAL_ACTIVE");
  expect(Object.keys(store.accounts.p1?.dailyPicks ?? {})).toEqual([]);

  // Without the referral the same flow stores exactly one pick and returns it again.
  referral = false;
  const first = fetch(`${ORIGIN}/api/library/daily`);
  await new Promise((resolve) => setTimeout(resolve, 0));
  release(1n);
  const body = (await (await first).json()) as { article: { key: string } };
  expect(Object.values(store.accounts.p1!.dailyPicks)).toEqual([body.article.key]);
});
