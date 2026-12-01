import { CSRF_COOKIE, CSRF_HEADER, type Me } from "@masaha/contracts";
import { api, clearSession } from "../api";
import { entryRoute, isParticipantAccount } from "../account";
import { participantApi, participantHalt, ParticipantRequestError } from "../participant";
import { resumeStep, stepsOf } from "../questionnaire";
import { getState, resetStore, transitionAccount } from "../store";

const guest: Me = {
  accountId: "guest-fixture",
  name: "Fixture",
  roles: [],
  permissions: [],
  pendingConsents: [],
  guest: true,
  emailVerified: false,
};

function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(JSON.stringify(body), init);
}

const session = (name: string) =>
  `masaha_session=${name}; Expires=Fri, 20 Nov 2026 12:00:00 GMT; HttpOnly, ${CSRF_COOKIE}=${name}-csrf; Path=/`;

beforeEach(() => {
  resetStore();
  clearSession();
});
afterEach(() => {
  clearSession();
  jest.restoreAllMocks();
});

it("keeps the guest session's cookies and echoes its CSRF token on a save", async () => {
  const network = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      json(guest, { status: 201, headers: { "set-cookie": session("guest") } }),
    )
    .mockResolvedValueOnce(
      json({ attemptId: "a", assessmentVersionId: "v", items: [], answers: [] }),
    );
  transitionAccount(await participantApi.startGuestSession());
  await participantApi.saveAnswers("a b", [{ itemKey: "q1", value: 2 }]);
  expect(network.mock.calls[0]?.[0]).toBe("/api/auth/participant/guest");
  expect(network.mock.calls[0]?.[1]?.headers).not.toHaveProperty("cookie");
  expect(network.mock.calls[1]?.[0]).toBe("/api/assessment/attempts/a%20b/items");
  expect(network.mock.calls[1]?.[1]).toMatchObject({
    method: "PUT",
    credentials: "omit",
    body: JSON.stringify({ answers: [{ itemKey: "q1", value: 2 }] }),
    headers: {
      cookie: `masaha_session=guest; ${CSRF_COOKIE}=guest-csrf`,
      [CSRF_HEADER]: "guest-csrf",
    },
  });
});

it("keeps the session it has when the guest operation answers that one already exists", async () => {
  const network = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      json(guest, { status: 201, headers: { "set-cookie": session("guest") } }),
    )
    .mockResolvedValueOnce(json(guest, { status: 200 }))
    .mockResolvedValueOnce(json([]));
  transitionAccount(await participantApi.startGuestSession());
  await expect(participantApi.startGuestSession()).resolves.toEqual(guest);
  await participantApi.attempts();
  expect(network.mock.calls[2]?.[1]?.headers).toMatchObject({
    cookie: `masaha_session=guest; ${CSRF_COOKIE}=guest-csrf`,
  });
});

it("uses the rotated session after the email is verified", async () => {
  const verified = { ...guest, guest: false, emailVerified: true };
  const network = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      json(guest, { status: 201, headers: { "set-cookie": session("guest") } }),
    )
    .mockResolvedValueOnce(json(verified, { headers: { "set-cookie": session("rotated") } }))
    .mockResolvedValueOnce(json({}));
  transitionAccount(await participantApi.startGuestSession());
  await expect(participantApi.verify("123456")).resolves.toEqual(verified);
  await participantApi.result();
  expect(network.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ code: "123456" }));
  expect(network.mock.calls[2]?.[1]?.headers).toMatchObject({
    cookie: `masaha_session=rotated; ${CSRF_COOKIE}=rotated-csrf`,
  });
});

it("reports everything the API says about a refusal", async () => {
  transitionAccount(guest);
  jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      json(
        { code: "ATTEMPT_INCOMPLETE", title: "fixture", items: ["q1", 7, "q3"] },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(
      json({ code: "VERIFICATION_CODE_INVALID", attemptsLeft: 2 }, { status: 422 }),
    )
    .mockResolvedValueOnce(
      json({ code: "VERIFICATION_LOCKED" }, { status: 429, headers: { "retry-after": "45" } }),
    );
  const incomplete = await participantApi.submit("a").catch((error: unknown) => error);
  expect(incomplete).toBeInstanceOf(ParticipantRequestError);
  expect((incomplete as ParticipantRequestError).problem).toMatchObject({
    status: 409,
    code: "ATTEMPT_INCOMPLETE",
    items: ["q1", "q3"],
  });
  await expect(participantApi.verify("000000")).rejects.toMatchObject({
    status: 422,
    attemptsLeft: 2,
    retryAfter: null,
  });
  await expect(participantApi.resend()).rejects.toMatchObject({ status: 429, retryAfter: 45 });
});

it("drops a participant response that arrives after the account changed", async () => {
  transitionAccount(guest);
  let finish!: (value: Response) => void;
  jest.spyOn(global, "fetch").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = participantApi.result();
  transitionAccount({ ...guest, accountId: "other-fixture" });
  finish(json({ attemptId: "old" }));
  await expect(pending).rejects.toThrow("Session changed");
});

it("leaves a guest session as it was when a sign-in is refused", async () => {
  transitionAccount(guest);
  jest.spyOn(global, "fetch").mockResolvedValueOnce(json({}, { status: 401 }));
  await expect(api.auth.login("fixture@example.invalid", "wrong fixture")).rejects.toMatchObject({
    status: 401,
  });
  expect(getState().me).toEqual(guest);
});

it("ends the account when a participant request finds the session gone", async () => {
  transitionAccount(guest);
  jest.spyOn(global, "fetch").mockResolvedValueOnce(json({}, { status: 401 }));
  await expect(participantApi.attempts()).rejects.toMatchObject({ status: 401 });
  expect(getState().me).toBeNull();
});

it("raises the consent gate when a participant operation finds the notice stale", async () => {
  transitionAccount(guest);
  const refreshed = { ...guest, pendingConsents: ["participant_privacy"] };
  jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(json({ code: "CONSENT_VERSION_STALE" }, { status: 409 }))
    .mockResolvedValueOnce(json(refreshed));
  const refused = await participantApi.audience().catch((error: unknown) => error);
  expect(participantHalt((refused as ParticipantRequestError).problem)).toBe("consent");
  expect(getState()).toMatchObject({ consentRecovery: true, me: refreshed });
});

it("separates the two surfaces by role, whatever consents are pending", () => {
  const staff = (role: Me["roles"][number]): Me => ({ ...guest, guest: false, roles: [role] });
  expect(isParticipantAccount(guest)).toBe(true);
  expect(isParticipantAccount({ ...guest, roles: ["user"] })).toBe(true);
  for (const role of ["owner", "admin", "clinical_approver", "reviewer"] as const)
    expect(isParticipantAccount(staff(role))).toBe(false);
  expect(isParticipantAccount(null)).toBe(false);
  expect(entryRoute(guest)).toBe("/participant");
  expect(entryRoute({ ...guest, pendingConsents: ["x"] })).toBe("/participant/consents");
  expect(entryRoute(staff("reviewer"))).toBe("/home");
  expect(entryRoute({ ...staff("reviewer"), pendingConsents: ["x"] })).toBe("/consents");
});

it("groups the items into the version's own sections and resumes at the first gap", () => {
  const item = (itemKey: string, section: string, required = true) => ({
    itemKey,
    itemType: "item" as const,
    section,
    kind: "scale" as const,
    text: "fixture",
    required,
    scale: { min: 0, max: 3 },
  });
  const all = [item("a", "one"), item("b", "one", false), item("c", "two"), item("d", "one")];
  expect(stepsOf(all).map((step) => step.items.map((entry) => entry.itemKey))).toEqual([
    ["a", "b"],
    ["c"],
    ["d"],
  ]);
  const bundle = { attemptId: "a", assessmentVersionId: "v", items: all };
  expect(resumeStep({ ...bundle, answers: [] })).toBe(0);
  expect(resumeStep({ ...bundle, answers: [{ itemKey: "a", value: 1 }] })).toBe(1);
  expect(
    resumeStep({
      ...bundle,
      answers: ["a", "c", "d"].map((itemKey) => ({ itemKey, value: 1 })),
    }),
  ).toBe(2);
});
