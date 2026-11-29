/**
 * MSW handler set for the review build (ARENA-003: the web builds against mocks first and only
 * switches to the real API with an env flag). The handlers keep in-memory state so the AT-01
 * scenario runs end to end: accept invite → consents → open a case → read the "why" → comment.
 *
 * Deliberate behaviours copied from the API so the UI cannot drift from the contract:
 *  - consent gate: any review/auth route answers 409 CONSENT_VERSION_STALE while consents are pending;
 *  - invite bound to its email (403) and single-use (410);
 *  - comments derive assessmentVersionId from the attempt; a client-sent one is rejected (400);
 *  - an itemKey outside the pinned version is 422;
 *  - reviewers only see their own attempts and comments (404 otherwise);
 *  - a reviewer is not allowed to approve (403) and never gets an approval control.
 */
import { lifecycle } from "./lifecycle.js";
import { delay, http, HttpResponse, type RequestHandler } from "msw";
import {
  pendingConsentsFor,
  requiredConsentKeys,
  STAFF_ROLES,
  type ConsentDefinition,
  type ConsentRow,
  reviewTargetsFromPayload,
} from "@masaha/assessment";
import type { InviteSummary, ReviewTargets, Problem } from "@masaha/contracts";
import { CSRF_COOKIE } from "@masaha/contracts";
import {
  createSession,
  resultFor,
  assessmentV1Data,
  MOCK_EXERCISE_VERSION,
  type MockSession,
} from "./fixtures.js";
import {
  claimGuestParticipantData,
  createParticipantHandlers,
  createParticipantStore,
  hydrateParticipantStore,
  participantResultFor,
  scoresOf,
  serializeParticipantStore,
  type ParticipantStore,
} from "./participant.js";
import { createReportHandlers, createReportStore } from "./report.js";
import { createPrivacyHandlers, createPrivacyStore } from "./privacy.js";
import {
  createTrackingHandlers,
  createTrackingStore,
  type AccountTracking,
  type TrackingStore,
} from "./tracking.js";
import { createInsightStore, createInsightsHandlers, seedInsightsScenario } from "./insights.js";
import { createExercisesHandlers, createExerciseStore } from "./exercises.js";
import { createLibraryHandlers, createLibraryStore, MOCK_LIBRARY_ARTICLES } from "./library.js";
import { DEMO_VERSION_ID, demoVersionData, seedDemo, seedDemoParticipant } from "./demo.js";

export interface HandlerOptions {
  publishMode?: "review" | "participants";
  /**
   * Mock-only: assessment-v1 (v0 + exercises + emergency) is published over v0, as the review-mode
   * seed does (contract 0.11.0-draft, Upgrades). Off by default: the mock serves v0, whose empty
   * exercise and emergency lists the screens must also handle.
   */
  contentV1?: boolean;
  /** Publish an experimental fixture version with placeholder articles over v1 (ARENA-009). */
  contentLibrary?: boolean;
  /**
   * Mock-only: plant the deterministic tracking rows the insights e2e asserts on (`?mock=insights`,
   * ARENA-010). Three check-ins yesterday at 20:10/20:20/20:40 in Asia/Riyadh, so the card's peak
   * hour, its trigger and the sufficiency flag never depend on the hour the browser runs at.
   */
  insightsRecords?: boolean;
  baseUrl?: string;
  /** Per-response latency in ms (0 in tests so the e2e run stays fast). */
  latency?: number;
  /** Simulate a failing/unauthorised backend for the error-state screens. */
  scenario?: "happy" | "unauthenticated" | "forbidden" | "server-error";
  /** The invite token the mock accepts (mirrors an issued invite). */
  inviteToken?: string;
  inviteEmail?: string;
  /**
   * The mock stands in for a `review` publish-mode server (contract 005 block rules): every
   * participant operation answers 403 PARTICIPANT_SURFACE_DISABLED before anything else.
   */
  surfaceDisabled?: boolean;
  /** Mock-only: attempts start closed (`abandoned`), so save and submit answer 409 ATTEMPT_CLOSED. */
  closedAttempts?: boolean;
  /**
   * Mock-only: the privacy notice gains a new text version after this many attempts have started,
   * which re-opens the consent gate mid-flow exactly as D35 says a new text version does.
   */
  rotateNoticeAfterAttempts?: number;
  /** Simulate a server with no configured mail transport (D37). */
  emailUnavailable?: boolean;
  /**
   * Serve the participant surface (contract 005) or not. **Off by default**: the review build is the
   * one the whole team opens, and it must not carry a participant API at all — `mock-browser.ts`
   * passes `NEXT_PUBLIC_PARTICIPANT_SURFACE`, which is a build-time literal, so a review image
   * compiles the branch away and registers no participant route (D36 review of #22).
   */
  participant?: boolean;
  /**
   * Mock-only (`?mock=deletion`): deleteMyAccount is enabled, so the screen's 204 path can be shown.
   * Off by default, like every real build until the owner's off-host deletion ledger exists (D51).
   */
  deletionEnabled?: boolean;
  /**
   * Mock-only populated demo (`demo.ts`): the demo version (v1 + placeholder steps + placeholder
   * articles) is published, the staff and participant accounts have accepted their consents, and
   * the reviewer and participant start with linked records. In the browser the demo's state is kept
   * in sessionStorage until the tab closes. Off by default; the tests never turn it on.
   */
  demo?: boolean;
}

const MOCK_INVITE_TOKEN = "mock-invite-token-for-review-build";

const problem = (status: number, title: string, code?: string): Problem => ({
  type: "about:blank",
  title,
  status,
  ...(code ? { code } : {}),
});

const problemResponse = (status: number, title: string, code?: string) =>
  HttpResponse.json(problem(status, title, code), {
    status,
    headers: { "content-type": "application/problem+json" },
  });

const CSRF_VALUE = "mock-csrf-token";

/**
 * What the browser mock remembers across a page reload.
 *
 * A real server does not forget a session, an accepted consent or an attempt because a tab was
 * refreshed; the mock must not either, or the "resume after reload" part of the flow could only be
 * tested by cheating. `msw/node` (the CI tests) has no `sessionStorage`, so nothing is persisted
 * there and every test starts clean.
 */
const SESSION_KEY = "masaha.mock.session";
const CONSENTS_KEY = "masaha.mock.consents";
const PARTICIPANT_KEY = "masaha.mock.participant";
/**
 * Accounts deleted through the mock's deleteMyAccount (only with `?mock=deletion`): the opaque
 * account ids, nothing else. Seeded fixture accounts are rebuilt on every page load, so without
 * this marker a full reload would bring a deleted account (and its password) back.
 */
const DELETED_KEY = "masaha.mock.deleted";
/** The populated demo's state (`demo: true` only), so it survives a reload until the tab closes. */
const DEMO_KEY = "masaha.mock.demo";

/**
 * Browser storage for the mock. sessionStorage everywhere, except the populated demo, which uses
 * localStorage so an account registered in the demo survives closing the tab, as a real account
 * would (D57). `msw/node` has neither, so the tests never persist anything.
 */
const browserStoreFor = (kind: "sessionStorage" | "localStorage") => {
  const area = (): Storage | undefined => {
    try {
      return typeof globalThis[kind] === "undefined" ? undefined : globalThis[kind];
    } catch {
      return undefined;
    }
  };
  return {
    read<T>(key: string): T | undefined {
      try {
        const raw = area()?.getItem(key);
        return raw ? (JSON.parse(raw) as T) : undefined;
      } catch {
        return undefined;
      }
    },
    write(key: string, value: unknown): void {
      try {
        area()?.setItem(key, JSON.stringify(value));
      } catch {
        // Storage disabled: the mock simply behaves like a server that dropped the session.
      }
    },
    remove(key: string): void {
      try {
        area()?.removeItem(key);
      } catch {
        // Nothing to do.
      }
    },
  };
};

/** Same gate as the API middleware: every non-GET needs the double-submit header. */
const hasCsrf = (request: Request): boolean =>
  request.method === "GET" || request.headers.get("x-masaha-csrf") === CSRF_VALUE;

export function createHandlers({
  baseUrl = "/api",
  latency = 0,
  publishMode = "review",
  scenario = "happy",
  inviteToken = MOCK_INVITE_TOKEN,
  inviteEmail = "reviewer@example.invalid",
  surfaceDisabled = false,
  closedAttempts = false,
  rotateNoticeAfterAttempts = 0,
  emailUnavailable = false,
  participant: serveParticipant = false,
  contentV1 = false,
  contentLibrary = false,
  insightsRecords = false,
  deletionEnabled = false,
  demo = false,
}: HandlerOptions = {}): RequestHandler[] {
  const browserStore = browserStoreFor(demo ? "localStorage" : "sessionStorage");
  const reviewer = createSession();
  const admin = createSession();
  admin.me = {
    ...admin.me,
    accountId: "mock-admin",
    name: "مدير تجريبي",
    roles: ["admin"],
    permissions: ["invite.manage", "content.publish"],
  };
  const accounts = new Map<string, MockSession>([
    [inviteEmail, reviewer],
    ["admin@example.invalid", admin],
  ]);
  // The participant account (D35): no staff role, so its only required consent is the privacy
  // notice. `user` is not invitable in the review build and there is no registration route; the
  // mock exposes it the same way the API's test harness creates one.
  const participant = createSession();
  participant.me = {
    ...participant.me,
    accountId: "mock-participant",
    name: "مشارك تجريبي",
    roles: ["user"],
    permissions: [],
    pendingConsents: requiredConsentKeys(["user"]),
    guest: false,
    emailVerified: true,
  };
  accounts.set(MOCK_PARTICIPANT_EMAIL, participant);
  let pendingRegistration: {
    email: string;
    password: string;
    code: string | null;
    existing: boolean;
    expiresAt: string;
    resendAfter: string;
    wrong: number;
    guestAccountId: string;
  } | null = null;
  const loginPasswordByEmail = new Map<string, string>([
    [MOCK_PARTICIPANT_EMAIL, MOCK_PARTICIPANT.password],
  ]);
  const guestIssuances = new Map<string, number[]>();
  const guestWrongEntries = new Map<string, number[]>();
  const addressIssuances = new Map<string, number[]>();
  // Collision-resistant: a reload restores an id from storage while any counter would restart, so
  // a counter could hand a restored id to a different person (and with it their mock history).
  const opaqueId = (): string =>
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let nextVerificationCode = 123456;
  const issueVerificationCode = () => String(nextVerificationCode++ % 1_000_000).padStart(6, "0");
  for (const [name, role, permissions] of [
    ["approver", "clinical_approver", ["content.approve"]],
    ["owner", "owner", ["content.approve", "content.publish"]],
  ] as const) {
    const account = createSession();
    account.me = {
      ...account.me,
      accountId: `mock-${name}`,
      roles: [role],
      permissions: [...permissions],
    };
    accounts.set(`${name}@example.invalid`, account);
  }
  // A seeded account deleted earlier in this tab stays deleted across a reload.
  const deletedAccountIds = new Set(browserStore.read<string[]>(DELETED_KEY) ?? []);
  for (const [email, account] of [...accounts.entries()]) {
    if (deletedAccountIds.has(account.me.accountId)) {
      accounts.delete(email);
      loginPasswordByEmail.delete(email);
    }
  }
  let session = reviewer;
  const seedInvite = {
    inviteId: "mock-seed-invite",
    email: inviteEmail,
    role: "reviewer" as const,
    expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    status: "pending" as InviteSummary["status"],
  };
  const issuedInvites = new Map<string, typeof seedInvite>([[inviteToken, seedInvite]]);
  let nextAttempt = 0;
  let nextInvite = 0;
  const activeInvite = (token: string) => {
    const invite = issuedInvites.get(token);
    return invite?.status === "pending" && Date.parse(invite.expiresAt) > Date.now()
      ? invite
      : undefined;
  };
  let authenticated = false;
  /**
   * Advances whenever the session is replaced or revoked (sign-in, guest start, registration,
   * restore, sign-out), even back into the same account. A request that awaits (a body still
   * arriving) compares it before writing, so it can only write in the session that sent it.
   */
  let sessionGeneration = 0;
  const accepted = new Map<MockSession, ConsentRow[]>();
  const guestMe = (): typeof participant.me => ({
    ...participant.me,
    accountId: `mock-guest-${opaqueId()}`,
    name: "مشارك",
    pendingConsents: requiredConsentKeys(["user"]),
    guest: true,
    emailVerified: false,
  });
  type SessionRecord = {
    accountId: string;
    kind: "guest" | "participant" | "staff";
    emailVerified: boolean;
  };
  // The session record carries identity kind explicitly. Account IDs are opaque, not role markers.
  const remembered = browserStore.read<SessionRecord>(SESSION_KEY);
  const rememberedSession = remembered
    ? [...new Set(accounts.values())].find(
        (account) => account.me.accountId === remembered.accountId,
      )
    : undefined;
  if (
    remembered &&
    ["guest", "participant", "staff"].includes(remembered.kind) &&
    !deletedAccountIds.has(remembered.accountId)
  ) {
    const restored = rememberedSession ?? createSession();
    const base =
      remembered.kind === "guest" ? guestMe() : (rememberedSession?.me ?? participant.me);
    restored.me = {
      ...base,
      accountId: remembered.accountId,
      guest: remembered.kind === "guest",
      emailVerified: remembered.emailVerified,
    };
    session = restored;
    sessionGeneration += 1;
    authenticated = true;
    if (remembered.kind === "guest") accounts.set("__guest__", restored);
    const rows =
      browserStore.read<Record<string, ConsentRow[]>>(CONSENTS_KEY)?.[remembered.accountId];
    if (rows) accepted.set(restored, rows);
  }
  const persistSession = () => {
    const accountId = session.me.accountId;
    const kind: SessionRecord["kind"] = session.me.guest
      ? "guest"
      : session.me.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))
        ? "staff"
        : "participant";
    if (authenticated)
      browserStore.write(SESSION_KEY, { accountId, kind, emailVerified: session.me.emailVerified });
    else browserStore.remove(SESSION_KEY);
    if (accountId) {
      browserStore.write(CONSENTS_KEY, {
        ...(browserStore.read<Record<string, ConsentRow[]>>(CONSENTS_KEY) ?? {}),
        [accountId]: accepted.get(session) ?? [],
      });
    }
  };
  const persistParticipantStore = () =>
    browserStore.write(
      PARTICIPANT_KEY,
      // Only a verified participant's referral choice is written to the browser (D37).
      serializeParticipantStore(participantStoreFor(), (subjectId) =>
        [...new Set([...accounts.values(), session])].some(
          (account) =>
            account.me.accountId === subjectId && !account.me.guest && account.me.emailVerified,
        ),
      ),
    );
  /**
   * The mock's published consent texts. `noticeRevision` is the mock-only way to publish a NEW text
   * version of the participant privacy notice mid-flow (D35): the acceptance row is keyed by version,
   * so the gate re-opens by itself, exactly as on the server.
   */
  let noticeRevision = 0;
  const rotateNotice = () => {
    noticeRevision += 1;
  };
  const definitions = (): ConsentDefinition[] =>
    (versions.document(versions.active()).consents as ConsentDefinition[]).map((consent) =>
      consent.consentKey === "participant_privacy_notice" && noticeRevision > 0
        ? { ...consent, textVersion: `${consent.textVersion}+${noticeRevision}` }
        : consent,
    );
  const current = () => {
    const required = new Set(requiredConsentKeys(session.me.roles));
    // Like ConsentsService.current, the role policy overrides the version document's flag.
    return definitions()
      .filter((c) => required.has(c.consentKey))
      .map((c) => ({ ...c, required: true }));
  };
  const me = () => ({
    ...session.me,
    pendingConsents: pendingConsentsFor(
      session.me.roles,
      accepted.get(session) ?? [],
      definitions(),
    ),
  });
  const pending = (): boolean => me().pendingConsents.length > 0;

  const pause = () => (latency > 0 ? delay(latency) : Promise.resolve());
  const unauthenticated = () => !authenticated || scenario === "unauthenticated";
  const inviteAccess = (request: Request) => {
    if (!hasCsrf(request)) return problemResponse(403, "csrf token missing");
    if (unauthenticated()) return problemResponse(401, "no session");
    if (pending()) return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
    if (!session.me.permissions.includes("invite.manage"))
      return problemResponse(403, "permission denied", "PERMISSION_DENIED");
    return undefined;
  };
  const sessionCookie = () => `masaha_session=mock; Path=/; HttpOnly; SameSite=Lax`;
  const participantCookieHeaders = (): [string, string][] => [
    ["set-cookie", sessionCookie()],
    ["set-cookie", `${CSRF_COOKIE}=${CSRF_VALUE}; Path=/; SameSite=Lax`],
  ];
  const maskedEmail = (email: string) => {
    const [local = "", domain = ""] = email.split("@");
    const [host = "", ...suffix] = domain.split(".");
    return `${local.slice(0, 1)}***@${host.slice(0, 1)}***.${suffix.join(".")}`;
  };
  const pendingBody = () => ({
    emailMasked: maskedEmail(pendingRegistration!.email),
    expiresAt: pendingRegistration!.expiresAt,
    resendAfter: pendingRegistration!.resendAfter,
  });
  const lockedResponse = (seconds: number) =>
    HttpResponse.json(
      {
        type: "about:blank",
        title: "verification locked",
        status: 429,
        code: "VERIFICATION_LOCKED",
      },
      {
        status: 429,
        headers: {
          "content-type": "application/problem+json",
          "retry-after": String(Math.max(1, seconds)),
        },
      },
    );
  const withinDay = (history: Map<string, number[]>, key: string, now = Date.now()) => {
    const recent = (history.get(key) ?? []).filter((timestamp) => timestamp > now - 86_400_000);
    history.set(key, recent);
    return recent;
  };
  const retryAfterFor = (timestamps: number[], now = Date.now()) =>
    Math.max(1, Math.ceil(((timestamps[0] ?? now) + 86_400_000 - now) / 1000));
  const burnedRetryAfter = (expiresAt: string, guestWrong: number[], now = Date.now()) =>
    Math.max(
      1,
      Math.ceil((Date.parse(expiresAt) - now) / 1000),
      guestWrong.length >= 10 ? retryAfterFor(guestWrong, now) : 1,
    );

  const withGuards = (handler: () => Response | Promise<Response>) => async () => {
    await pause();
    if (scenario === "server-error") return problemResponse(500, "server error");
    if (scenario === "forbidden")
      return problemResponse(403, "permission denied", "PERMISSION_DENIED");
    if (unauthenticated()) return problemResponse(401, "no session");
    return handler();
  };

  const versions = lifecycle(
    baseUrl,
    (request) => {
      if (unauthenticated()) return problemResponse(401, "no session");
      if (!hasCsrf(request) || scenario === "forbidden")
        return problemResponse(403, "permission denied", "PERMISSION_DENIED");
      if (pending()) return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
      return me();
    },
    () => [...accounts.values()].flatMap((a) => a.comments),
    publishMode,
    demo
      ? { id: DEMO_VERSION_ID, data: demoVersionData(assessmentV1Data), published: true }
      : contentLibrary
      ? {
          id: "assessment-v2-library",
          data: {
            ...assessmentV1Data,
            articles: MOCK_LIBRARY_ARTICLES,
          } as unknown as typeof assessmentV1Data,
          published: true,
        }
      : contentV1
        ? { id: MOCK_EXERCISE_VERSION, data: assessmentV1Data, published: true }
        : undefined,
  );
  const cases = () =>
    (versions.document(versions.active()).demoCases ?? []).map((c, index) => ({
      caseId: `case-${index}`,
      label: c.n,
      isMock: true,
    }));
  const targets = (id: string) => reviewTargetsFromPayload(versions.document(id));
  /**
   * The participant store is created on first use, and only when the surface is served: a review
   * build must not even read the participant storage key, let alone restore an attempt from it.
   */
  let participantStore: ParticipantStore | null = null;
  const participantStoreFor = (): ParticipantStore => {
    participantStore ??=
      hydrateParticipantStore(browserStore.read(PARTICIPANT_KEY), (id) =>
        versions.document(id ?? versions.active()),
      ) ?? createParticipantStore();
    return participantStore;
  };
  // Daily tracking (ARENA-007): records live in this mock's memory only. Nothing of them is ever
  // written to browser storage (ticket: no tracking data in the browser beyond the session), so a
  // reload starts the mock's tracking afresh.
  const trackingStore: TrackingStore = createTrackingStore();
  const exerciseStore = createExerciseStore();
  const libraryStore = createLibraryStore();
  // Pattern insights and in-app reminders (ARENA-010): the two switches live here, in memory only.
  const insightStore = createInsightStore();
  // Therapist report shares (ARENA-011): in memory only, token hashes, never in browser storage.
  const reportStore = createReportStore();
  // The privacy block (0.15.1-draft): rate and password budgets only, in memory.
  const privacyStore = createPrivacyStore();
  /** The e2e scenario's rows, planted once when an account's tracking record first appears. */
  const seedOnCreate = (account: AccountTracking) => {
    if (!insightsRecords) return;
    const document = versions.document(versions.active()) as unknown as {
      triggers?: { key: string }[];
    };
    seedInsightsScenario(
      account,
      { triggers: document.triggers ?? [], versionId: versions.active() },
      Date.now(),
    );
  };
  if (demo) {
    type DemoSnapshot = {
      v: 1;
      tracking: TrackingStore["accounts"];
      exercise: typeof exerciseStore.accounts;
      library: typeof libraryStore.accounts;
      insights: typeof insightStore.settings;
      grants: typeof reportStore.grants;
      staff: Record<string, Pick<MockSession, "attempts" | "comments">>;
      invites: [string, typeof seedInvite][];
      participant?: unknown;
      /** Accounts registered in the demo (the D37 flow), so their owner can sign in again later. */
      users?: { email: string; me: MockSession["me"]; password: string; consents: ConsentRow[] }[];
      nextAttempt: number;
      nextInvite: number;
    };
    const registeredEntries = () =>
      [...accounts.entries()].filter(
        ([key, account]) => key !== "__guest__" && account.me.accountId.startsWith("mock-account-"),
      );
    const staffEntries = () =>
      [...accounts.entries()].filter(
        ([key, account]) =>
          key !== "__guest__" &&
          account.me.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role)),
      );
    const saved = browserStore.read<DemoSnapshot>(DEMO_KEY);
    if (saved?.v === 1) {
      trackingStore.accounts = saved.tracking;
      exerciseStore.accounts = saved.exercise;
      libraryStore.accounts = saved.library;
      insightStore.settings = saved.insights;
      reportStore.grants = saved.grants;
      for (const [email, account] of staffEntries()) {
        const kept = saved.staff[email];
        if (kept) {
          account.attempts = kept.attempts;
          account.comments = kept.comments;
        }
      }
      issuedInvites.clear();
      for (const [token, invite] of saved.invites) issuedInvites.set(token, invite);
      nextAttempt = saved.nextAttempt;
      nextInvite = saved.nextInvite;
      for (const user of saved.users ?? []) {
        if (deletedAccountIds.has(user.me.accountId)) continue;
        // The tab that registered may still be signed in: keep that session object as the account.
        const account = session.me.accountId === user.me.accountId ? session : createSession();
        account.me = { ...user.me };
        accounts.set(user.email, account);
        loginPasswordByEmail.set(user.email, user.password);
        if (!accepted.has(account)) accepted.set(account, user.consents);
      }
    } else {
      const seeded = seedDemo({
        now: Date.now(),
        document: (versionId) => versions.document(versionId ?? versions.active()),
        reviewer,
        trackingStore,
        exerciseStore,
        libraryStore,
        insightStore,
        reportStore,
        ...(serveParticipant ? { participantAccountId: participant.me.accountId } : {}),
        reviewTargetKeys: (versionId) => targets(versionId) ?? [],
      });
      nextAttempt = seeded.nextAttempt;
      for (const { token, invite } of seeded.invites) issuedInvites.set(token, invite);
    }
    // The participant's attempts: what this tab already saved, else the demo's two attempts. Only
    // when the participant surface is served — a review build never reads participant storage.
    if (serveParticipant) {
      const document = (versionId?: string) => versions.document(versionId ?? versions.active());
      participantStore =
        hydrateParticipantStore(browserStore.read(PARTICIPANT_KEY), document) ??
        hydrateParticipantStore(saved?.participant, document) ??
        seedDemoParticipant(participant.me.accountId, document, Date.now());
    }
    // Every seeded account has already accepted the consents its roles need, so the demo opens
    // straight on its data (the invite and registration flows still ask a new account as usual).
    for (const account of new Set([...accounts.values()])) {
      if (account.me.guest || accepted.has(account)) continue;
      const required = new Set(requiredConsentKeys(account.me.roles));
      accepted.set(
        account,
        definitions()
          .filter((consent) => required.has(consent.consentKey))
          .map((consent) => ({
            consentKey: consent.consentKey,
            textVersion: consent.textVersion,
            accepted: true,
          })),
      );
    }
    if (typeof addEventListener === "function") {
      addEventListener("pagehide", () => {
        browserStore.write(DEMO_KEY, {
          v: 1,
          tracking: trackingStore.accounts,
          exercise: exerciseStore.accounts,
          library: libraryStore.accounts,
          insights: insightStore.settings,
          grants: reportStore.grants,
          staff: Object.fromEntries(
            staffEntries().map(([email, account]) => [
              email,
              { attempts: account.attempts, comments: account.comments },
            ]),
          ),
          invites: [...issuedInvites.entries()],
          ...(participantStore
            ? { participant: serializeParticipantStore(participantStore) }
            : {}),
          users: registeredEntries().map(([email, account]) => ({
            email,
            me: account.me,
            password: loginPasswordByEmail.get(email) ?? "",
            consents: accepted.get(account) ?? [],
          })),
          nextAttempt,
          nextInvite,
        } satisfies DemoSnapshot);
      });
    }
  }
  const trackingFor = (accountId: string): AccountTracking | null => {
    const existing = trackingStore.accounts[accountId];
    if (existing) return existing;
    if (!insightsRecords) return null;
    const created: AccountTracking = { settings: null, checkIns: [], lapses: [] };
    trackingStore.accounts[accountId] = created;
    seedOnCreate(created);
    return created;
  };
  return [
    // Demo only (D57): the demo sends no email, so the code screen reads the pending code here.
    // Never registered outside the demo; the real API has no such route.
    ...(demo && serveParticipant
      ? [
          http.get(`${baseUrl}/mock/demo-code`, async () => {
            await pause();
            if (
              unauthenticated() ||
              !pendingRegistration ||
              pendingRegistration.guestAccountId !== session.me.accountId
            )
              return problemResponse(404, "no pending registration", "NO_PENDING_REGISTRATION");
            return HttpResponse.json({
              code: pendingRegistration.code,
              existing: pendingRegistration.existing,
            });
          }),
        ]
      : []),
    ...versions.handlers,
    http.get(`${baseUrl}/health/live`, () => HttpResponse.json({ status: "ok", version: "mock" })),
    http.get(`${baseUrl}/health/ready`, () =>
      HttpResponse.json({ status: "ok", version: "mock", migrations: "match" }),
    ),

    // ---- invite -------------------------------------------------------------
    http.get(`${baseUrl}/invites/:token`, async ({ params }) => {
      await pause();
      const invite = activeInvite(String(params.token));
      if (!invite) return problemResponse(410, "invite expired", "INVITE_EXPIRED");
      return HttpResponse.json({ role: invite.role, expiresAt: invite.expiresAt });
    }),

    http.post(`${baseUrl}/invites/:token/accept`, async ({ params, request }) => {
      await pause();
      if (!hasCsrf(request)) return problemResponse(403, "csrf token missing");
      const invite = activeInvite(String(params.token));
      if (!invite) return problemResponse(410, "invite expired", "INVITE_EXPIRED");
      const body = (await request.json()) as { email?: string; name?: string };
      if ((body.email ?? "").toLowerCase() !== invite.email) {
        return problemResponse(403, "invite belongs to another email");
      }
      invite.status = "accepted";
      session = accounts.get(invite.email) ?? createSession();
      sessionGeneration += 1;
      session.me = { ...session.me, name: body.name ?? session.me.name };
      accounts.set(invite.email, session);
      authenticated = true;
      persistSession();
      return HttpResponse.json(me(), {
        status: 201,
        headers: [["set-cookie", sessionCookie()]],
      });
    }),

    // ---- auth and D37 guest registration -----------------------------------
    ...(serveParticipant
      ? [
          http.post(`${baseUrl}/auth/participant/guest`, async ({ request: _request }) => {
            await pause();
            if (surfaceDisabled)
              return problemResponse(
                403,
                "participant surface disabled",
                "PARTICIPANT_SURFACE_DISABLED",
              );
            if (!authenticated || scenario === "unauthenticated") {
              session = createSession();
              sessionGeneration += 1;
              session.me = guestMe();
              accounts.set("__guest__", session);
              authenticated = true;
              persistSession();
              return HttpResponse.json(me(), { status: 201, headers: participantCookieHeaders() });
            }
            return HttpResponse.json(me(), { status: 200 });
          }),
          http.post(`${baseUrl}/auth/participant/register`, async ({ request }) => {
            await pause();
            if (unauthenticated()) return problemResponse(401, "no session");
            if (!hasCsrf(request))
              return problemResponse(403, "csrf token missing", "PERMISSION_DENIED");
            if (surfaceDisabled)
              return problemResponse(
                403,
                "participant surface disabled",
                "PARTICIPANT_SURFACE_DISABLED",
              );
            if (!session.me.guest) return problemResponse(403, "not guest", "NOT_GUEST");
            if (pendingRegistration && pendingRegistration.guestAccountId !== session.me.accountId)
              pendingRegistration = null;
            if (pendingRegistration && Date.parse(pendingRegistration.expiresAt) <= Date.now())
              pendingRegistration = null;
            const body = (await request.json().catch(() => ({}))) as {
              email?: unknown;
              password?: unknown;
            };
            const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
            const password = typeof body.password === "string" ? body.password : "";
            if (
              !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
              email.length > 254 ||
              password.length < 12 ||
              password.length > 256
            ) {
              return problemResponse(422, "invalid participant registration");
            }
            const now = Date.now();
            const guestKey = session.me.accountId;
            const guestIssues = withinDay(guestIssuances, guestKey, now);
            const guestWrong = withinDay(guestWrongEntries, guestKey, now);
            const addressIssues = withinDay(addressIssuances, email, now);
            if (guestIssues.length >= 5 || guestWrong.length >= 10 || addressIssues.length >= 5) {
              return lockedResponse(
                Math.max(
                  guestIssues.length >= 5 ? retryAfterFor(guestIssues, now) : 1,
                  guestWrong.length >= 10 ? retryAfterFor(guestWrong, now) : 1,
                  addressIssues.length >= 5 ? retryAfterFor(addressIssues, now) : 1,
                ),
              );
            }
            // A burned code blocks verify and resend only (server parity): a fresh registration is
            // allowed once the cooldown has passed, within the rolling budgets checked above.
            const cooldown = pendingRegistration
              ? Math.ceil((Date.parse(pendingRegistration.resendAfter) - now) / 1000)
              : 0;
            if (cooldown > 0) return lockedResponse(cooldown);
            if (emailUnavailable)
              return problemResponse(503, "email unavailable", "EMAIL_UNAVAILABLE");
            guestIssues.push(now);
            addressIssues.push(now);
            const existing = accounts.has(email);
            pendingRegistration = {
              email,
              password,
              code: existing ? null : issueVerificationCode(),
              existing,
              wrong: 0,
              guestAccountId: session.me.accountId,
              expiresAt: new Date(now + 15 * 60_000).toISOString(),
              resendAfter: new Date(now + 60_000).toISOString(),
            };
            return HttpResponse.json(pendingBody(), { status: 202 });
          }),
          http.post(`${baseUrl}/auth/participant/verify`, async ({ request }) => {
            await pause();
            if (unauthenticated()) return problemResponse(401, "no session");
            if (!hasCsrf(request))
              return problemResponse(403, "csrf token missing", "PERMISSION_DENIED");
            if (surfaceDisabled)
              return problemResponse(
                403,
                "participant surface disabled",
                "PARTICIPANT_SURFACE_DISABLED",
              );
            if (!session.me.guest) return problemResponse(403, "not guest", "NOT_GUEST");
            if (!pendingRegistration || pendingRegistration.guestAccountId !== session.me.accountId)
              return problemResponse(404, "no pending registration", "NO_PENDING_REGISTRATION");
            const guestWrong = withinDay(guestWrongEntries, session.me.accountId);
            if (pendingRegistration.wrong >= 5)
              return lockedResponse(burnedRetryAfter(pendingRegistration.expiresAt, guestWrong));
            if (guestWrong.length >= 10) return lockedResponse(retryAfterFor(guestWrong));
            if (Date.parse(pendingRegistration.expiresAt) <= Date.now())
              return problemResponse(410, "code expired", "VERIFICATION_CODE_EXPIRED");
            const body = (await request.json().catch(() => ({}))) as { code?: unknown };
            if (!pendingRegistration.code || body.code !== pendingRegistration.code) {
              pendingRegistration.wrong += 1;
              guestWrong.push(Date.now());
              if (pendingRegistration.wrong >= 5)
                return lockedResponse(burnedRetryAfter(pendingRegistration.expiresAt, guestWrong));
              const attemptsLeft = 5 - pendingRegistration.wrong;
              return HttpResponse.json(
                {
                  type: "about:blank",
                  title: "invalid code",
                  status: 422,
                  code: "VERIFICATION_CODE_INVALID",
                  attemptsLeft,
                },
                { status: 422, headers: { "content-type": "application/problem+json" } },
              );
            }
            const registered = createSession();
            registered.me = {
              ...participant.me,
              accountId: `mock-account-${opaqueId()}`,
              guest: false,
              emailVerified: true,
              pendingConsents: requiredConsentKeys(["user"]),
            };
            accepted.set(registered, accepted.get(session) ?? []);
            claimGuestParticipantData(
              participantStoreFor(),
              session.me.accountId,
              registered.me.accountId,
              (versionId) => versions.document(versionId ?? versions.active()),
            );
            accounts.delete("__guest__");
            session = registered;
            sessionGeneration += 1;
            accounts.set(pendingRegistration.email, registered);
            loginPasswordByEmail.set(pendingRegistration.email, pendingRegistration.password);
            pendingRegistration = null;
            persistParticipantStore();
            persistSession();
            return HttpResponse.json(me(), { status: 200, headers: participantCookieHeaders() });
          }),
          http.post(`${baseUrl}/auth/participant/resend`, async ({ request }) => {
            await pause();
            if (unauthenticated()) return problemResponse(401, "no session");
            if (!hasCsrf(request))
              return problemResponse(403, "csrf token missing", "PERMISSION_DENIED");
            if (surfaceDisabled)
              return problemResponse(
                403,
                "participant surface disabled",
                "PARTICIPANT_SURFACE_DISABLED",
              );
            if (!session.me.guest) return problemResponse(403, "not guest", "NOT_GUEST");
            if (!pendingRegistration || pendingRegistration.guestAccountId !== session.me.accountId)
              return problemResponse(404, "no pending registration", "NO_PENDING_REGISTRATION");
            const now = Date.now();
            const guestKey = session.me.accountId;
            const guestIssues = withinDay(guestIssuances, guestKey, now);
            const guestWrong = withinDay(guestWrongEntries, guestKey, now);
            const addressIssues = withinDay(addressIssuances, pendingRegistration.email, now);
            if (guestIssues.length >= 5 || guestWrong.length >= 10 || addressIssues.length >= 5) {
              return lockedResponse(
                Math.max(
                  guestIssues.length >= 5 ? retryAfterFor(guestIssues, now) : 1,
                  guestWrong.length >= 10 ? retryAfterFor(guestWrong, now) : 1,
                  addressIssues.length >= 5 ? retryAfterFor(addressIssues, now) : 1,
                ),
              );
            }
            if (pendingRegistration.wrong >= 5) {
              return lockedResponse(
                Math.max(1, Math.ceil((Date.parse(pendingRegistration.expiresAt) - now) / 1000)),
              );
            }
            const cooldown = Math.ceil((Date.parse(pendingRegistration.resendAfter) - now) / 1000);
            if (cooldown > 0) return lockedResponse(cooldown);
            if (emailUnavailable)
              return problemResponse(503, "email unavailable", "EMAIL_UNAVAILABLE");
            guestIssues.push(now);
            addressIssues.push(now);
            pendingRegistration.code = pendingRegistration.existing
              ? null
              : issueVerificationCode();
            pendingRegistration.expiresAt = new Date(now + 15 * 60_000).toISOString();
            pendingRegistration.resendAfter = new Date(now + 60_000).toISOString();
            return HttpResponse.json(pendingBody(), { status: 202 });
          }),
        ]
      : []),
    http.post(`${baseUrl}/auth/login`, async ({ request }) => {
      await pause();
      if (!hasCsrf(request)) return problemResponse(403, "csrf token missing");
      const body = (await request.json()) as { email?: string; password?: string };
      // Identical response for unknown email and wrong password (no account enumeration).
      const email = body.email?.toLowerCase() ?? "";
      const account = accounts.get(email);
      if (
        !account ||
        !body.password ||
        (loginPasswordByEmail.has(email) && loginPasswordByEmail.get(email) !== body.password)
      )
        return problemResponse(401, "invalid credentials");

      const guestSession = !unauthenticated() && session.me.guest ? session : null;
      const targetIsStaff = account.me.roles.some((role) =>
        (STAFF_ROLES as readonly string[]).includes(role),
      );
      if (guestSession && !targetIsStaff) {
        const store = participantStoreFor();
        claimGuestParticipantData(
          store,
          guestSession.me.accountId,
          account.me.accountId,
          (versionId) => versions.document(versionId ?? versions.active()),
        );
        accounts.delete("__guest__");
        pendingRegistration = null;
        persistParticipantStore();
      }
      // A staff login succeeds but deliberately leaves the guest account, attempts, pathway and
      // pending registration untouched; only valid participant credentials claim guest data.
      session = account;
      sessionGeneration += 1;
      authenticated = true;
      persistSession();
      return HttpResponse.json(me(), { headers: [["set-cookie", sessionCookie()]] });
    }),

    http.post(`${baseUrl}/auth/logout`, async ({ request }) => {
      await pause();
      if (!hasCsrf(request)) return problemResponse(403, "csrf token missing");
      authenticated = false;
      sessionGeneration += 1;
      pendingRegistration = null;
      persistSession();
      browserStore.remove(PARTICIPANT_KEY);
      return new HttpResponse(null, { status: 204 });
    }),

    http.get(
      `${baseUrl}/me`,
      withGuards(() => HttpResponse.json(me())),
    ),

    // ---- consents -----------------------------------------------------------
    http.get(
      `${baseUrl}/consents/current`,
      withGuards(() => HttpResponse.json(current())),
    ),

    http.post(`${baseUrl}/consents`, async ({ request }) => {
      await pause();
      if (!hasCsrf(request)) return problemResponse(403, "csrf token missing");
      if (unauthenticated()) return problemResponse(401, "no session");
      const body = (await request.json()) as {
        consentKey?: string;
        textVersion?: string;
        accepted?: boolean;
      };
      if (typeof body.accepted !== "boolean")
        return problemResponse(400, "accepted must be boolean");
      const text = current().find((consent) => consent.consentKey === body.consentKey);
      if (!text) return problemResponse(422, "unknown consent");
      if (body.textVersion !== text.textVersion) {
        return problemResponse(409, "consent text version is stale", "CONSENT_VERSION_STALE");
      }
      const rows = accepted.get(session) ?? [];
      accepted.set(session, [
        ...rows.filter(
          (c) => c.consentKey !== text.consentKey || c.textVersion !== text.textVersion,
        ),
        { consentKey: text.consentKey, textVersion: text.textVersion, accepted: body.accepted },
      ]);
      persistSession();
      return HttpResponse.json({ recorded: true }, { status: 201 });
    }),

    // ---- review -------------------------------------------------------------
    http.get(`${baseUrl}/review/mock-cases`, async () => {
      await pause();
      if (unauthenticated()) return problemResponse(401, "no session");
      if (pending()) return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
      return HttpResponse.json(cases());
    }),

    http.post(`${baseUrl}/review/mock-cases/:caseId/attempts`, async ({ params, request }) => {
      await pause();
      if (!hasCsrf(request)) return problemResponse(403, "csrf token missing");
      if (unauthenticated()) return problemResponse(401, "no session");
      if (pending()) return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
      const caseId = String(params.caseId);
      if (!cases().some((mockCase) => mockCase.caseId === caseId)) {
        return problemResponse(404, "mock case");
      }
      const existing = session.attempts.find(
        (attempt) =>
          attempt.mockCaseId === caseId && attempt.assessmentVersionId === versions.active(),
      );
      if (existing) return HttpResponse.json(existing, { status: 201 });
      const attempt = {
        attemptId: `attempt-${++nextAttempt}`,
        assessmentVersionId: versions.active(),
        startedAt: new Date().toISOString(),
        isMock: true,
        mockCaseId: caseId,
      };
      session.attempts.push(attempt);
      return HttpResponse.json(attempt, { status: 201 });
    }),

    http.get(`${baseUrl}/attempts/:attemptId/result`, async ({ params }) => {
      await pause();
      if (unauthenticated()) return problemResponse(401, "no session");
      if (pending()) return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
      const attempt = session.attempts.find(
        (candidate) => candidate.attemptId === params.attemptId,
      );
      // Another reviewer's attempt is indistinguishable from a missing one.
      if (!attempt) return problemResponse(404, "attempt");
      return HttpResponse.json(resultFor(attempt, versions.document(attempt.assessmentVersionId)));
    }),

    http.get(`${baseUrl}/attempts/:attemptId/review-targets`, async ({ params }) => {
      await pause();
      if (unauthenticated()) return problemResponse(401, "no session");
      if (scenario === "forbidden" || !session.me.permissions.includes("review.comment")) {
        return problemResponse(403, "permission denied", "PERMISSION_DENIED");
      }
      if (pending()) return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
      if (scenario === "server-error") return problemResponse(500, "server error");
      const attempt = session.attempts.find(
        (candidate) => candidate.attemptId === params.attemptId && candidate.isMock,
      );
      if (!attempt) return problemResponse(404, "attempt");
      return HttpResponse.json<ReviewTargets>({
        attemptId: attempt.attemptId,
        assessmentVersionId: attempt.assessmentVersionId,
        approvalStatus: "experimental",
        targets: targets(attempt.assessmentVersionId),
      });
    }),

    http.get(`${baseUrl}/review/comments`, async ({ request }) => {
      await pause();
      if (unauthenticated()) return problemResponse(401, "no session");
      if (pending()) return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
      const url = new URL(request.url);
      const attemptId = url.searchParams.get("attemptId");
      const itemKey = url.searchParams.get("itemKey");
      // Reviewers only ever see their own comments.
      const mine = session.comments.filter(
        (comment) =>
          (!attemptId || comment.attemptId === attemptId) &&
          (!itemKey || comment.itemKey === itemKey),
      );
      return HttpResponse.json(mine);
    }),

    http.post(`${baseUrl}/review/comments`, async ({ request }) => {
      await pause();
      if (!hasCsrf(request)) return problemResponse(403, "csrf token missing");
      if (unauthenticated()) return problemResponse(401, "no session");
      if (pending()) return problemResponse(409, "consents pending", "CONSENT_VERSION_STALE");
      if (!session.me.permissions.includes("review.comment")) {
        return problemResponse(403, "permission denied", "PERMISSION_DENIED");
      }
      const body = (await request.json()) as {
        attemptId?: string;
        itemType?: string;
        itemKey?: string;
        body?: string;
        assessmentVersionId?: string;
      };
      // The server derives the version; a client that sends one is refused, never trusted.
      if (body.assessmentVersionId !== undefined) {
        return problemResponse(400, "assessmentVersionId is derived by the server");
      }
      if (!["item", "rule", "stage", "threshold", "text", "advice"].includes(body.itemType ?? ""))
        return problemResponse(400, "invalid comment itemType");
      const attempt = session.attempts.find((candidate) => candidate.attemptId === body.attemptId);
      if (!attempt) return problemResponse(404, "attempt");
      if (!body.itemKey || !body.itemType || !body.body) {
        return problemResponse(422, "itemKey, itemType and body are required");
      }
      const target = targets(attempt.assessmentVersionId)?.find(
        ({ itemKey }) => itemKey === body.itemKey,
      );
      if (!target) {
        return problemResponse(422, "itemKey is not in the attempt's pinned version");
      }
      if (target.itemType !== body.itemType) {
        return problemResponse(422, "itemType does not match itemKey");
      }
      const comment = {
        commentId: `comment-${session.comments.length + 1}`,
        attemptId: attempt.attemptId,
        assessmentVersionId: attempt.assessmentVersionId,
        itemType: target.itemType,
        itemKey: body.itemKey,
        body: body.body,
        authorId: session.me.accountId,
        createdAt: new Date().toISOString(),
      };
      session.comments.push(comment);
      return HttpResponse.json(comment, { status: 201 });
    }),

    // ---- admin invites ------------------------------------------------------
    http.get(`${baseUrl}/admin/invites`, async ({ request }) => {
      await pause();
      const denied = inviteAccess(request);
      if (denied) return denied;
      const summaries: InviteSummary[] = [...issuedInvites.values()].map(
        ({ email, ...invite }) => ({
          ...invite,
          emailMasked: `${email[0]}***@${email.split("@")[1]}`,
          status:
            invite.status === "pending" && Date.parse(invite.expiresAt) <= Date.now()
              ? "expired"
              : invite.status,
        }),
      );
      return HttpResponse.json(summaries);
    }),

    http.post(`${baseUrl}/admin/invites`, async ({ request }) => {
      await pause();
      const denied = inviteAccess(request);
      if (denied) return denied;
      const {
        email,
        role,
        expiresInDays = 7,
      } = (await request.json()) as { email?: string; role?: string; expiresInDays?: number };
      if (role !== "reviewer")
        return problemResponse(403, "permission denied", "PERMISSION_DENIED");
      if (
        !email ||
        !/^[^@\s]+@[^@\s]+$/.test(email) ||
        !Number.isInteger(expiresInDays) ||
        expiresInDays < 1 ||
        expiresInDays > 30
      ) {
        return problemResponse(400, "invalid invite");
      }
      const inviteId = `mock-invite-${++nextInvite}`;
      const token = `mock-issued-token-${nextInvite}`;
      const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000).toISOString();
      issuedInvites.set(token, {
        inviteId,
        email: email.toLowerCase(),
        role,
        status: "pending",
        expiresAt,
      });
      return HttpResponse.json(
        { inviteId, inviteUrl: new URL(`/invite/${token}`, request.url).href, expiresAt },
        { status: 201 },
      );
    }),

    http.delete(`${baseUrl}/admin/invites/:inviteId`, async ({ request, params }) => {
      await pause();
      const denied = inviteAccess(request);
      if (denied) return denied;
      const invite = [...issuedInvites.values()].find(
        (candidate) => candidate.inviteId === params.inviteId,
      );
      if (!invite) return problemResponse(404, "invite");
      if (invite.status === "pending") invite.status = "revoked";
      return new HttpResponse(null, { status: 204 });
    }),

    http.post(`${baseUrl}/admin/approvals`, async () => {
      await pause();
      if (unauthenticated()) return problemResponse(401, "no session");
      return problemResponse(403, "permission denied", "PERMISSION_DENIED");
    }),

    // ---- participant self-assessment (005, contract 0.8.0-draft) --------------
    // Opt-in (see `participant` in HandlerOptions): with the flag off — every review build — no
    // participant route is registered and the mock never reads the participant storage key.
    ...(serveParticipant
      ? createParticipantHandlers(
          {
            baseUrl,
            latency,
            surfaceDisabled,
            closedAttempts,
            rotateNoticeAfterAttempts,
            actor: () => (unauthenticated() ? null : me()),
            document: (versionId) => versions.document(versionId ?? versions.active()),
            activeVersionId: () => versions.active(),
            rotateNotice,
            csrfValid: (request) => hasCsrf(request),
            persist: persistParticipantStore,
          },
          participantStoreFor(),
        )
      : []),

    // ---- daily tracking (ARENA-007, contract 0.10.0-draft) -------------------
    ...(serveParticipant
      ? createTrackingHandlers(trackingStore, {
          baseUrl,
          latency,
          surfaceDisabled,
          actor: () => (unauthenticated() ? null : me()),
          document: (versionId) => versions.document(versionId ?? versions.active()),
          activeVersionId: () => versions.active(),
          csrfValid: (request) => hasCsrf(request),
          onAccountCreated: seedOnCreate,
        })
      : []),
    ...(serveParticipant
      ? createExercisesHandlers(exerciseStore, {
          baseUrl,
          latency,
          surfaceDisabled,
          actor: () => (unauthenticated() ? null : me()),
          activeVersionId: () => versions.active(),
          document: (versionId) => versions.document(versionId ?? versions.active()),
          csrfValid: (request) => hasCsrf(request),
          // The real mock pathway: a referral activated by a submitted attempt stops exercises.
          pathwayReferralActive: () =>
            !unauthenticated() && Boolean(participantStoreFor().pathways[me().accountId]),
          trackingSettings: (accountId) => trackingStore.accounts[accountId]?.settings ?? null,
        })
      : []),
    ...(serveParticipant
      ? createLibraryHandlers(libraryStore, {
          baseUrl,
          latency,
          surfaceDisabled,
          actor: () => (unauthenticated() ? null : me()),
          activeVersionId: () => versions.active(),
          document: (versionId) => versions.document(versionId ?? versions.active()),
          csrfValid: (request) => hasCsrf(request),
          pathwayReferralActive: () =>
            !unauthenticated() && Boolean(participantStoreFor().pathways[me().accountId]),
          trackingSettings: (accountId) => trackingStore.accounts[accountId]?.settings ?? null,
          storedFaith: (accountId) => exerciseStore.accounts[accountId]?.faith ?? null,
          latestStage: (accountId) => {
            const submitted = Object.values(participantStoreFor().attempts)
              .filter((a) => a.subjectId === accountId && a.status === "submitted" && a.evaluation)
              .sort((a, b) => ((a.submittedAt ?? "") < (b.submittedAt ?? "") ? 1 : -1));
            const stage = submitted[0]?.evaluation?.profile.stage;
            return typeof stage === "number" ? stage : null;
          },
        })
      : []),
    ...(serveParticipant
      ? createInsightsHandlers(insightStore, {
          baseUrl,
          latency,
          surfaceDisabled,
          actor: () => (unauthenticated() ? null : me()),
          sessionGeneration: () => sessionGeneration,
          activeVersionId: () => versions.active(),
          document: (versionId) => versions.document(versionId ?? versions.active()),
          csrfValid: (request) => hasCsrf(request),
          tracking: () => (unauthenticated() ? null : trackingFor(me().accountId)),
          // Pattern insights and the reminders they carry are self-guided plan support: a referral
          // stops both reads, while the settings stay available (D47).
          pathwayReferralActive: () =>
            !unauthenticated() && Boolean(participantStoreFor().pathways[me().accountId]),
        })
      : []),
    ...(serveParticipant
      ? createReportHandlers(reportStore, {
          baseUrl,
          latency,
          surfaceDisabled,
          actor: () => (unauthenticated() ? null : me()),
          sessionGeneration: () => sessionGeneration,
          csrfValid: (request) => hasCsrf(request),
          activeVersionId: () => versions.active(),
          document: (versionId) => versions.document(versionId ?? versions.active()),
          accountExists: (accountId) =>
            [...accounts.values(), session].some((account) => account.me.accountId === accountId),
          data: (accountId) => {
            const store = participantStoreFor();
            return {
              attempts: store.attempts
                .filter(
                  (a) => a.subjectId === accountId && a.status === "submitted" && a.evaluation,
                )
                .map((a) => ({
                  submittedAt: a.submittedAt ?? a.startedAt,
                  assessmentVersionId: a.assessmentVersionId,
                  stage: a.evaluation!.profile.stage,
                  distressSource: a.evaluation!.profile.path as string,
                  scores: scoresOf(a.evaluation!.profile as unknown as Record<string, unknown>),
                  sex: a.sex,
                })),
              referral: Boolean(store.pathways[accountId]),
              tracking: trackingStore.accounts[accountId] ?? null,
              sessions: exerciseStore.accounts[accountId]?.sessions ?? [],
            };
          },
        })
      : []),
    ...(serveParticipant
      ? createPrivacyHandlers(privacyStore, {
          baseUrl,
          latency,
          surfaceDisabled,
          deletionEnabled,
          actor: () => (unauthenticated() ? null : me()),
          sessionGeneration: () => sessionGeneration,
          csrfValid: (request) => hasCsrf(request),
          passwordOf: (accountId) => {
            const email = [...accounts.entries()].find(
              ([key, account]) => key !== "__guest__" && account.me.accountId === accountId,
            )?.[0];
            return email ? (loginPasswordByEmail.get(email) ?? null) : null;
          },
          exportFor: (accountId) => {
            const store = participantStoreFor();
            const pathway = store.pathways[accountId];
            const referral = Boolean(pathway);
            const tracking = trackingStore.accounts[accountId];
            const exercise = exerciseStore.accounts[accountId];
            const email =
              [...accounts.entries()].find(
                ([key, account]) => key !== "__guest__" && account.me.accountId === accountId,
              )?.[0] ?? "";
            const nowIso = new Date().toISOString();
            const reminders = insightStore.settings[accountId];
            const library = libraryStore.accounts[accountId];
            return {
              exportedAt: nowIso,
              account: {
                name: session.me.name,
                email,
                phone: null,
                createdAt: nowIso,
                emailVerifiedAt: nowIso,
                faith: exercise?.faith ?? null,
                riskReminder: reminders?.riskReminder ?? false,
                checkInReminder: reminders?.checkInReminder ?? false,
              },
              consents: (accepted.get(session) ?? []).map((row) => ({
                consentKey: row.consentKey,
                textVersion: row.textVersion,
                accepted: row.accepted,
                acceptedAt: nowIso,
              })),
              pathway: pathway
                ? { state: "REFERRAL_ACTIVE" as const, updatedAt: pathway.activatedAt }
                : null,
              trackingSettings: tracking?.settings ?? null,
              attempts: store.attempts
                .filter((a) => a.subjectId === accountId)
                .map((a) => {
                  const base = {
                    attemptId: a.attemptId,
                    assessmentVersionId: a.assessmentVersionId,
                    sex: a.sex,
                    ageBand: a.ageBand,
                    previousAttemptId: a.previousAttemptId,
                    startedAt: a.startedAt,
                    answers: [...a.answers.entries()].map(([itemKey, value]) => ({
                      itemKey,
                      value,
                      answeredAt: a.startedAt,
                    })),
                    planItems: [] as { phase: number; itemIndex: number; status: string }[],
                  };
                  return a.status === "submitted" && a.evaluation
                    ? {
                        ...base,
                        status: "submitted" as const,
                        submittedAt: a.submittedAt ?? a.startedAt,
                        result: participantResultFor(a, store, (id?: string) =>
                          versions.document(id ?? versions.active()),
                        ),
                        planItems: referral ? [] : base.planItems,
                      }
                    : { ...base, status: a.status, submittedAt: null, result: null };
                }),
              checkIns: (tracking?.checkIns ?? []).map((c) => ({
                id: c.checkInId,
                versionId: c.versionId,
                occurredAt: c.occurredAt,
                localDate: c.localDate,
                craving: c.craving,
                mood: c.mood,
                triggerKeys: c.triggerKeys,
                createdAt: c.occurredAt,
              })),
              lapses: (tracking?.lapses ?? []).map((l) => ({
                id: l.lapseId,
                versionId: l.versionId,
                occurredAt: l.occurredAt,
                localDate: l.localDate,
                durationMinutes: l.durationMinutes,
                channelKey: l.channelKey,
                triggerKey: l.triggerKey,
                actionChannelKey: l.actionChannelKey,
                recordedAt: l.recordedAt,
                deletableUntil: l.deletableUntil,
              })),
              exerciseSessions: (exercise?.sessions ?? []).map((e) => ({
                id: e.sessionId,
                versionId: e.versionId,
                exerciseKey: e.exerciseKey,
                startedAt: e.startedAt,
                endedAt: e.endedAt,
                localDate: e.localDate,
                completedSteps: e.completedSteps,
                createdAt: e.endedAt,
              })),
              emergencyUses: (exercise?.uses ?? []).map((u) => ({
                id: u.useId,
                versionId: u.versionId,
                toolKey: u.toolKey,
                cravingBefore: u.cravingBefore,
                cravingAfter: u.cravingAfter,
                startedAt: u.startedAt,
                endedAt: u.endedAt,
                localDate: u.localDate,
                createdAt: u.endedAt,
              })),
              articleReads: (library?.reads ?? []).map((r) => ({
                id: r.readId,
                versionId: r.versionId,
                articleKey: r.articleKey,
                readAt: r.readAt,
                localDate: r.localDate,
                recordedAt: new Date(r.recordedAt).toISOString(),
              })),
              // The library mock keys a pick by `localDate|versionId|stage|faith`.
              dailyPicks: Object.entries(library?.dailyPicks ?? {}).map(([key, articleKey], i) => {
                const [localDate = "", versionId = "", stage = "", faith = ""] = key.split("|");
                const stageNumber = Number(stage);
                return {
                  id: `mock-pick-${i + 1}`,
                  localDate,
                  versionId,
                  stage:
                    referral || stage === "" || !Number.isInteger(stageNumber) ? null : stageNumber,
                  faith,
                  articleKey,
                  createdAt: `${localDate}T00:00:00.000Z`,
                };
              }),
              // Mock-only: report opens are counted (accessCount) but not logged one by one.
              shares: reportStore.grants
                .filter((g) => g.accountId === accountId)
                .map((g) => ({
                  id: g.shareId,
                  scope: "report" as const,
                  createdAt: new Date(g.createdAt).toISOString(),
                  expiresAt: new Date(g.expiresAt).toISOString(),
                  revokedAt: g.revokedAt === null ? null : new Date(g.revokedAt).toISOString(),
                  accessCount: g.accessCount,
                  lastAccessedAt:
                    g.lastAccessedAt === null ? null : new Date(g.lastAccessedAt).toISOString(),
                  opens: [],
                })),
            } as never;
          },
          deleteAccount: (accountId) => {
            for (const [key, account] of [...accounts.entries()]) {
              if (account.me.accountId === accountId) {
                accounts.delete(key);
                loginPasswordByEmail.delete(key);
                accepted.delete(account);
              }
            }
            const store = participantStoreFor();
            store.attempts = store.attempts.filter((a) => a.subjectId !== accountId);
            delete store.pathways[accountId];
            delete trackingStore.accounts[accountId];
            delete exerciseStore.accounts[accountId];
            delete libraryStore.accounts[accountId];
            delete insightStore.settings[accountId];
            reportStore.grants = reportStore.grants.filter((g) => g.accountId !== accountId);
            // The session ends with the account, as a logout does.
            authenticated = false;
            sessionGeneration += 1;
            pendingRegistration = null;
            persistSession();
            // Only the deleted subject's records leave browser storage; other subjects' stay.
            persistParticipantStore();
            const consents = browserStore.read<Record<string, ConsentRow[]>>(CONSENTS_KEY);
            if (consents && accountId in consents) {
              delete consents[accountId];
              browserStore.write(CONSENTS_KEY, consents);
            }
            deletedAccountIds.add(accountId);
            browserStore.write(DELETED_KEY, [...deletedAccountIds]);
          },
        })
      : []),
  ];
}

/** The mock participant account: created the way the harness creates one (no registration route). */
export const MOCK_PARTICIPANT_EMAIL = "participant@example.invalid";

/** Exported for the tests/e2e: the double-submit value and the invite the mock accepts. */
export const MOCK_CSRF_COOKIE = `${CSRF_COOKIE}=${CSRF_VALUE}`;
export const MOCK_CSRF_VALUE = CSRF_VALUE;
export const MOCK_INVITE = { token: MOCK_INVITE_TOKEN, email: "reviewer@example.invalid" };
export const MOCK_PARTICIPANT = {
  email: MOCK_PARTICIPANT_EMAIL,
  password: "correct horse battery staple",
};
