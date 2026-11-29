import { afterAll, beforeEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { createHandlers, MOCK_INVITE } from "./handlers.js";

/**
 * AT-01 at the HTTP layer: the exact request sequence the reviewer UI makes, driven through the
 * mock API with `msw/node`. This is what the Playwright run exercises in a browser; keeping it in
 * vitest means the contract behaviour is covered in CI even where no browser binary is available.
 */
const CSRF = "mock-csrf-token";
const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
  body: JSON.stringify(body),
});

// Node needs an absolute base; the browser worker uses the relative "/api" same-origin path.
const ORIGIN = "http://localhost";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => server.resetHandlers(...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0 })));
afterAll(() => server.close());

const url = (pathname: string) => `${ORIGIN}/api${pathname}`;

describe("AT-01 through the mock API", () => {
  it("runs invite → consents → attempt → result → comment", async () => {
    // 1. the invite is checkable without leaking account data
    const invite = await fetch(url(`/invites/${MOCK_INVITE.token}`));
    expect(invite.status).toBe(200);
    expect(await invite.json()).toMatchObject({ role: "reviewer" });

    // 2. accepting the invite starts a session; consents are pending
    const accepted = await fetch(
      url(`/invites/${MOCK_INVITE.token}/accept`),
      json({
        name: "مراجع الاختبار",
        email: MOCK_INVITE.email,
        password: "correct horse battery staple",
      }),
    );
    expect(accepted.status).toBe(201);
    expect((await accepted.json()).pendingConsents).toEqual(["mock_data_notice", "reviewer_terms"]);

    // the consent gate blocks review routes with 409 until both texts are accepted
    expect((await fetch(url("/review/mock-cases"))).status).toBe(409);

    for (const consentKey of ["mock_data_notice", "reviewer_terms"]) {
      const response = await fetch(
        url("/consents"),
        json({ consentKey, textVersion: "2026-11-19.1", accepted: true }),
      );
      expect(response.status).toBe(201);
    }

    const cases = await (await fetch(url("/review/mock-cases"))).json();
    expect(cases.length).toBeGreaterThan(0);

    // 3. the attempt is pinned to the version
    const attempt = await (
      await fetch(url("/review/mock-cases/case-1/attempts"), {
        method: "POST",
        headers: { "x-masaha-csrf": CSRF },
      })
    ).json();
    expect(attempt.assessmentVersionId).toBe("assessment-v0");

    const targetResponse = await fetch(url(`/attempts/${attempt.attemptId}/review-targets`));
    expect(targetResponse.status).toBe(200);
    const pinnedTargets = await targetResponse.json();
    expect(pinnedTargets).toMatchObject({
      attemptId: attempt.attemptId,
      assessmentVersionId: "assessment-v0",
      approvalStatus: "experimental",
    });
    for (const [itemKey, itemType, group] of [
      ["item:severity.salience.q1", "item", "items"],
      ["threshold:stage3", "threshold", "thresholds"],
      ["stage:2", "stage", "stages"],
      ["rule:R12", "rule", "rules"],
    ]) {
      expect(pinnedTargets.targets).toContainEqual(
        expect.objectContaining({ itemKey, itemType, group }),
      );
      const comment = await fetch(
        url("/review/comments"),
        json({ attemptId: attempt.attemptId, itemKey, itemType, body: "ملاحظة للمراجعة" }),
      );
      expect(comment.status).toBe(201);
      expect(await comment.json()).toMatchObject({
        itemKey,
        itemType,
        assessmentVersionId: "assessment-v0",
      });
    }

    // 4. the result carries a reason per fired rule
    const result = await (await fetch(url(`/attempts/${attempt.attemptId}/result`))).json();
    const rule = result.matchedRules.find((item: { ruleId: string }) => item.ruleId === "R12");
    expect(rule.reason).toMatchObject({ condition: expect.any(String), logic: expect.any(String) });
    expect(rule.reason.inputs).toBeTypeOf("object");

    // 5. the comment carries the server-derived version and item key
    const comment = await (
      await fetch(
        url("/review/comments"),
        json({
          attemptId: attempt.attemptId,
          itemType: "rule",
          itemKey: "rule:R12",
          body: "توضيح حد الإنفاق",
        }),
      )
    ).json();
    expect(comment).toMatchObject({
      attemptId: attempt.attemptId,
      assessmentVersionId: "assessment-v0",
      itemKey: "rule:R12",
      body: "توضيح حد الإنفاق",
      authorId: "mock-reviewer",
    });

    const mine = await (await fetch(url("/review/comments"))).json();
    expect(mine.map((entry: { commentId: string }) => entry.commentId)).toContain(
      comment.commentId,
    );
  });
});

describe("AT-01 negative checks", () => {
  const auth = async () => {
    await fetch(
      url(`/invites/${MOCK_INVITE.token}/accept`),
      json({ name: "مراجع", email: MOCK_INVITE.email, password: "correct horse battery staple" }),
    );
    for (const consentKey of ["mock_data_notice", "reviewer_terms"]) {
      await fetch(
        url("/consents"),
        json({ consentKey, textVersion: "2026-11-19.1", accepted: true }),
      );
    }
    const attempt = await (
      await fetch(url("/review/mock-cases/case-1/attempts"), {
        method: "POST",
        headers: { "x-masaha-csrf": CSRF },
      })
    ).json();
    return attempt as { attemptId: string };
  };

  it("checks session then review.comment before any target lookup", async () => {
    const targets = url("/attempts/missing/review-targets");
    expect((await fetch(targets)).status).toBe(401);
    await fetch(
      url("/auth/login"),
      json({ email: "admin@example.invalid", password: "mock-password" }),
    );
    expect((await fetch(targets)).status).toBe(403);
    await auth();
    expect((await fetch(targets)).status).toBe(404);
  });

  it("refuses a client-sent assessmentVersionId instead of trusting it", async () => {
    const attempt = await auth();
    const response = await fetch(
      url("/review/comments"),
      json({
        attemptId: attempt.attemptId,
        itemType: "rule",
        itemKey: "rule:R12",
        body: "x",
        assessmentVersionId: "assessment-v1",
      }),
    );
    expect(response.status).toBe(400);
  });

  it("rejects an itemKey outside the pinned version with 422", async () => {
    const attempt = await auth();
    const response = await fetch(
      url("/review/comments"),
      json({ attemptId: attempt.attemptId, itemType: "rule", itemKey: "rule:R99", body: "x" }),
    );
    expect(response.status).toBe(422);
  });

  it("rejects admin-only config items with 400", async () => {
    const attempt = await auth();
    const response = await fetch(
      url("/review/comments"),
      json({
        attemptId: attempt.attemptId,
        itemType: "config",
        itemKey: "config:pathway.referralRules",
        body: "x",
      }),
    );
    expect(response.status).toBe(400);
  });

  it("gives a reviewer 403 on approvals", async () => {
    await auth();
    expect(
      (await fetch(url("/admin/approvals"), { method: "POST", headers: { "x-masaha-csrf": CSRF } }))
        .status,
    ).toBe(403);
    expect((await fetch(url("/admin/invites"))).status).toBe(403);
  });

  it("binds the invite to its email (403) and never honours a foreign token (410)", async () => {
    const mismatch = await fetch(
      url(`/invites/${MOCK_INVITE.token}/accept`),
      json({
        name: "آخر",
        email: "someone-else@example.invalid",
        password: "correct horse battery staple",
      }),
    );
    expect(mismatch.status).toBe(403);
    expect((await fetch(url("/invites/not-a-real-token"))).status).toBe(410);
  });

  it("refuses a mutating call without the CSRF header", async () => {
    const noCsrf = await fetch(url(`/invites/${MOCK_INVITE.token}/accept`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "x", email: MOCK_INVITE.email, password: "y" }),
    });
    expect(noCsrf.status).toBe(403);
  });
});

it("separates mock read, approval and publication permissions and rejects stale writes", async () => {
  const root = "/admin/versions";
  const get = (p: string) => fetch(url(p));
  async function login(email: string) {
    await fetch(url("/auth/login"), json({ email, password: "mock-password" }));
    for (const { consentKey: c } of await (await get("/consents/current")).json())
      await fetch(
        url("/consents"),
        json({ consentKey: c, textVersion: "2026-11-19.1", accepted: true }),
      );
  }
  expect((await get(root)).status).toBe(401);
  await login("reviewer@example.invalid");
  expect((await get(root)).status).toBe(403);
  await login("admin@example.invalid");
  const { payload } = await (await get(root + "/assessment-v0/payload")).json();
  const body = { versionId: "draft", basedOnVersionId: "assessment-v0", payload };
  expect((await fetch(url(root), json(body))).status).toBe(403);
  await login("approver@example.invalid");
  const draft = await (await fetch(url(root), json(body))).json();
  const doc = url(root + "/draft/payload");
  expect((await fetch(doc, { ...json({ payload }), method: "PUT" })).status).toBe(428);
  const put = (path: string, body: unknown, match: string) =>
    fetch(path, {
      ...json(body),
      method: "PUT",
      headers: { ...json(body).headers, "if-match": match },
    });
  expect((await put(doc, { payload }, "wrong")).status).toBe(412);
  expect(
    (
      await put(
        url(root + "/draft/approvals/config:meta"),
        { itemHash: "wrong", approved: true },
        draft.contentHash,
      )
    ).status,
  ).toBe(409);
  expect((await fetch(url(root + "/draft/publish"), json({}))).status).toBe(403);
  await login("admin@example.invalid");
  expect((await put(doc, { payload }, draft.contentHash)).status).toBe(403);
  expect((await get("/admin/comments/export")).status).toBe(403);
});

it("never revives approval after restoring mock content and rechecks acceptance on publish", async () => {
  const login = async (name: string) => {
    await fetch(
      url("/auth/login"),
      json({ email: name + "@example.invalid", password: "mock-password" }),
    );
  };
  const accept = async () => {
    for (const c of await (await fetch(url("/consents/current"))).json())
      await fetch(url("/consents"), json({ ...c, accepted: true }));
  };
  await login("reviewer");
  await accept();
  await login("owner");
  await accept();
  const root = "/admin/versions";
  const { payload } = await (await fetch(url(root + "/assessment-v0/payload"))).json();
  let doc = await (
    await fetch(url(root), json({ versionId: "draft", basedOnVersionId: "assessment-v0", payload }))
  ).json();
  const path = root + "/draft";
  const put = async (p: string, b: unknown) =>
    await (
      await fetch(url(path + p), {
        ...json(b),
        method: "PUT",
        headers: { ...json(b).headers, "if-match": doc.contentHash },
      })
    ).json();
  const item = async () =>
    ((await (await fetch(url(path))).json()).items as { itemKey: string; itemHash: string }[]).find(
      (i) => i.itemKey === "config:meta",
    )!;
  const original = await item();
  await put("/approvals/config:meta", { approved: true, itemHash: original.itemHash });
  doc = await put("/payload", { payload: { ...payload, meta: { ...payload.meta, note: "mock" } } });
  doc = await put("/payload", { payload });
  expect(await item()).toMatchObject({
    staleApproval: true,
    approvalStatus: "experimental",
    approvedItemHash: original.itemHash,
  });
  const c = payload.consents.find((c: { consentKey: string }) => c.consentKey === "reviewer_terms");
  c.textVersion = "revision-2";
  c.body += ".";
  doc = await put("/payload", { payload });
  expect(
    (
      await fetch(url(path + "/publish"), {
        ...json({}),
        headers: { ...json({}).headers, "if-match": doc.contentHash },
      })
    ).status,
  ).toBe(200);
  await login("reviewer");
  expect((await fetch(url("/review/mock-cases"))).status).toBe(409);
  expect(await (await fetch(url("/me"))).json()).toMatchObject({
    pendingConsents: ["reviewer_terms"],
  });
  await accept();
  expect((await fetch(url("/review/mock-cases"))).status).toBe(200);
});
