import type { Me } from "@masaha/contracts";
import { getState, setState, transitionAccount } from "../store";
afterEach(() => jest.restoreAllMocks());
import { CSRF_COOKIE, CSRF_HEADER } from "@masaha/contracts";
import { api, clearSession } from "../api";

it("forwards the two issued cookies and echoes CSRF through the shared client", async () => {
  const fetchMock = jest
    .spyOn(global, "fetch")
    .mockImplementationOnce(async () =>
      response(
        `masaha_session=fixture-session; Expires=Fri, 20 Nov 2026 12:00:00 GMT; HttpOnly, ${CSRF_COOKIE}=fixture-csrf; Path=/`,
      ),
    )
    .mockImplementation(async () => response(null));
  try {
    await api.auth.acceptInvite("fixture", {
      name: "Fixture",
      email: "fixture@example.invalid",
      password: "synthetic fixture",
    });
    await api.consents.accept({
      consentKey: "reviewer_terms",
      textVersion: "fixture-v1",
      accepted: true,
    });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({
      cookie: `masaha_session=fixture-session; ${CSRF_COOKIE}=fixture-csrf`,
      [CSRF_HEADER]: "fixture-csrf",
    });
    clearSession();
    await api.auth.me();
    expect(fetchMock.mock.calls[2]?.[1]?.headers).not.toHaveProperty("cookie");
  } finally {
    clearSession();
    fetchMock.mockRestore();
  }
});

function response(setCookie: string | null): Response {
  return new Response("{}", { headers: setCookie ? { "set-cookie": setCookie } : undefined });
}

it("discards an old reviewer response and cache after switching accounts", async () => {
  transitionAccount(reviewer("A"));
  setState({
    result: {
      attemptId: "old",
      assessmentVersionId: "v",
      stage: 1,
      scores: {},
      pathwayState: "SELF_GUIDED",
      approvalStatus: "experimental",
    },
    attempt: { attemptId: "old", assessmentVersionId: "v", startedAt: "fixture", isMock: true },
  });
  let finish!: (value: Response) => void;
  jest.spyOn(global, "fetch").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = api.review.result("old");
  transitionAccount(reviewer("B"));
  finish(response(null));
  await expect(pending).rejects.toThrow();
  expect(getState()).toMatchObject({ me: reviewer("B"), attempt: null, result: null });
});

it("refreshes me once on stale consent without replaying the blocked operation", async () => {
  transitionAccount(reviewer("A"));
  const refreshed = { ...reviewer("A"), pendingConsents: ["reviewer_terms"] };
  const request = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "CONSENT_VERSION_STALE" }), { status: 409 }),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify(refreshed)));
  await expect(api.review.startAttempt("fixture")).rejects.toMatchObject({ status: 409 });
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "/api/review/mock-cases/fixture/attempts",
    "/api/me",
  ]);
  expect(getState().me).toEqual(refreshed);
  expect(getState().consentRecovery).toBe(true);
});

it("discards the current account and result on 401", async () => {
  transitionAccount(reviewer("A"));
  jest.spyOn(global, "fetch").mockResolvedValueOnce(new Response("{}", { status: 401 }));
  await expect(api.review.mockCases()).rejects.toMatchObject({ status: 401 });
  expect(getState()).toMatchObject({ me: null, attempt: null, result: null });
});

function reviewer(accountId: string): Me {
  return {
    accountId,
    name: "Fixture",
    roles: ["reviewer"],
    permissions: ["review.comment"],
    pendingConsents: [],
    guest: false,
    emailVerified: true,
  };
}

it("uses only the selected reviewer's cookies after an overlapping login and invite", async () => {
  let finishOld!: (value: Response) => void;
  const oldResponse = new Promise<Response>((resolve) => {
    finishOld = resolve;
  });
  const network = jest
    .spyOn(global, "fetch")
    .mockReturnValueOnce(oldResponse)
    .mockResolvedValueOnce(
      new Response(JSON.stringify(reviewer("B")), {
        headers: {
          "set-cookie": `masaha_session=selected; HttpOnly, ${CSRF_COOKIE}=selected-csrf`,
        },
      }),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify(reviewer("B"))))
    .mockResolvedValueOnce(new Response("[]"));
  clearSession();
  transitionAccount(null);
  try {
    const old = api.auth.login("a@example.invalid", "fixture-password");
    const selected = await api.auth.acceptInvite("fixture", {
      name: "Fixture",
      email: "b@example.invalid",
      password: "fixture-password",
    });
    transitionAccount(selected);
    finishOld(response(`masaha_session=old; HttpOnly, ${CSRF_COOKIE}=old-csrf`));
    await expect(old).rejects.toThrow();
    await expect(api.auth.me()).resolves.toEqual(reviewer("B"));
    await expect(api.review.mockCases()).resolves.toEqual([]);
    expect(network.mock.calls.map(([, init]) => init?.credentials)).toEqual(Array(4).fill("omit"));
    for (const [, init] of network.mock.calls.slice(2)) {
      expect(init?.headers).toMatchObject({
        cookie: `masaha_session=selected; ${CSRF_COOKIE}=selected-csrf`,
      });
    }
  } finally {
    clearSession();
    transitionAccount(null);
  }
});
