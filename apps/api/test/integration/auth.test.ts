import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import {
  bootApp,
  client,
  createInviteRow,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
  testCrypto,
} from "./harness";
import { seedVersion } from "./seed";

const REVIEWER_TOKEN = "A".repeat(43);
const CLEAN_TOKEN = "B".repeat(43);
let app: INestApplication;

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp();
});

beforeEach(async () => {
  await sql(
    `TRUNCATE identity.account, identity.invite, identity.session, identity.audit_log, identity.consent, identity.role_grant CASCADE`,
  );
  await seedVersion();
});

afterAll(async () => {
  await app?.close();
});

describe("invites", () => {
  it("returns 410 for an unknown or expired token", async () => {
    const api = client(app);
    expect((await api.get(`/api/invites/${"Z".repeat(43)}`)).status).toBe(410);
  });

  it("binds the invite to the invited email (403 for any other email)", async () => {
    await createInviteRow("reviewer", "invited@example.invalid", REVIEWER_TOKEN);
    const api = client(app);
    const res = await api.post(`/api/invites/${REVIEWER_TOKEN}/accept`, {
      name: "مراجع",
      email: "someone-else@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      type: expect.any(String),
      title: expect.any(String),
      status: 403,
    });
  });

  it("consumes the token exactly once (second use → 410), case-insensitively on email", async () => {
    await createInviteRow("reviewer", "Invited@Example.invalid", REVIEWER_TOKEN);
    const api = client(app);
    const first = await api.post(`/api/invites/${REVIEWER_TOKEN}/accept`, {
      name: "مراجع",
      email: "invited@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      roles: ["reviewer"],
      permissions: ["review.comment"],
      pendingConsents: ["mock_data_notice", "reviewer_terms"],
    });

    const second = await client(app).post(`/api/invites/${REVIEWER_TOKEN}/accept`, {
      name: "مراجع ثانٍ",
      email: "invited@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(second.status).toBe(410);
  });

  it("lets exactly one of two concurrent accepts win", async () => {
    await createInviteRow("reviewer", "race@example.invalid", CLEAN_TOKEN);
    const results = await Promise.all(
      [1, 2].map(() =>
        client(app).post(`/api/invites/${CLEAN_TOKEN}/accept`, {
          name: "متسابق",
          email: "race@example.invalid",
          password: STRONG_PASSWORD,
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 410]);
    const rows = await sql(`SELECT count(*)::int AS n FROM identity.account`);
    expect(rows[0]).toMatchObject({ n: 1 });
  });

  it("rejects an invite for a non-invitable role", async () => {
    await createInviteRow("owner", "owner@example.invalid", CLEAN_TOKEN);
    const res = await client(app).post(`/api/invites/${CLEAN_TOKEN}/accept`, {
      name: "مالك",
      email: "owner@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(403);
  });

  it("stores only a hash of the token", async () => {
    await createInviteRow("reviewer", "hash@example.invalid", CLEAN_TOKEN);
    const rows = await sql(
      `SELECT token_hash FROM identity.invite WHERE invited_email_lookup = $1`,
      [testCrypto.emailLookup("hash@example.invalid")],
    );
    expect(rows[0]?.token_hash).not.toBe(CLEAN_TOKEN);
    expect(String(rows[0]?.token_hash)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("sessions", () => {
  it("401 for /me without a session", async () => {
    expect((await client(app).get("/api/me")).status).toBe(401);
  });

  it("logs in, returns the contract Me shape, and logs out", async () => {
    await createInviteRow("reviewer", "login@example.invalid", REVIEWER_TOKEN);
    const api = client(app);
    await api.post(`/api/invites/${REVIEWER_TOKEN}/accept`, {
      name: "مراجع",
      email: "login@example.invalid",
      password: STRONG_PASSWORD,
    });
    await api.post("/api/auth/logout", {});
    expect((await api.get("/api/me")).status).toBe(401);

    const login = await api.post("/api/auth/login", {
      email: "login@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(login.status).toBe(200);
    expect(login.body).toMatchObject({ roles: ["reviewer"], permissions: ["review.comment"] });
    expect((await api.get("/api/me")).status).toBe(200);
  });

  it("401 for wrong password, with no account enumeration", async () => {
    await createInviteRow("reviewer", "pw@example.invalid", REVIEWER_TOKEN);
    await client(app).post(`/api/invites/${REVIEWER_TOKEN}/accept`, {
      name: "مراجع",
      email: "pw@example.invalid",
      password: STRONG_PASSWORD,
    });
    const bad = await client(app).post("/api/auth/login", {
      email: "pw@example.invalid",
      password: "wrong-password-123",
    });
    const unknown = await client(app).post("/api/auth/login", {
      email: "none@example.invalid",
      password: "no-such-password",
    });
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(bad.body).toEqual(unknown.body);
  });

  it("requires the CSRF header on mutating requests", async () => {
    await createInviteRow("reviewer", "csrf@example.invalid", REVIEWER_TOKEN);
    const api = client(app);
    await api.post(`/api/invites/${REVIEWER_TOKEN}/accept`, {
      name: "مراجع",
      email: "csrf@example.invalid",
      password: STRONG_PASSWORD,
    });
    const res = await api.postNoCsrf("/api/consents", {
      consentKey: "mock_data_notice",
      textVersion: "2026-11-19.1",
      accepted: true,
    });
    expect(res.status).toBe(403);
  });
});

describe("login with a session cookie already present (contract 0.9.0-draft, D37)", () => {
  async function reviewerWithPendingConsents(email: string) {
    await createInviteRow("reviewer", email, REVIEWER_TOKEN);
    const api = client(app);
    const accepted = await api.post(`/api/invites/${REVIEWER_TOKEN}/accept`, {
      name: "مراجع",
      email,
      password: STRONG_PASSWORD,
    });
    expect(accepted.body.pendingConsents.length).toBeGreaterThan(0);
    return api;
  }

  it("is not consent-gated: a pending notice on the cookie's session does not block signing in", async () => {
    const api = await reviewerWithPendingConsents("open-login@example.invalid");
    const res = await api.post("/api/auth/login", {
      email: "open-login@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ guest: false, emailVerified: true });
  });

  it("needs that session's CSRF header: without it 403 and nothing changes", async () => {
    const api = await reviewerWithPendingConsents("csrf-login@example.invalid");
    const before = await sql(`SELECT count(*)::text AS n FROM identity.session`);
    const res = await api.postNoCsrf("/api/auth/login", {
      email: "csrf-login@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(403);
    expect(await sql(`SELECT count(*)::text AS n FROM identity.session`)).toEqual(before);
    expect((await api.get("/api/me")).status).toBe(200);
  });
});

describe("consents gate", () => {
  it("blocks every screen but consents until the required texts are accepted", async () => {
    await createInviteRow("reviewer", "consent@example.invalid", REVIEWER_TOKEN);
    const api = client(app);
    await api.post(`/api/invites/${REVIEWER_TOKEN}/accept`, {
      name: "مراجع",
      email: "consent@example.invalid",
      password: STRONG_PASSWORD,
    });

    const blocked = await api.get("/api/review/mock-cases");
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("CONSENT_VERSION_STALE");

    const consents = await api.get("/api/consents/current");
    expect(consents.status).toBe(200);
    expect(consents.body.map((c: { consentKey: string }) => c.consentKey).sort()).toEqual([
      "mock_data_notice",
      "reviewer_terms",
    ]);

    const stale = await api.post("/api/consents", {
      consentKey: "reviewer_terms",
      textVersion: "1999-01-01.1",
      accepted: true,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("CONSENT_VERSION_STALE");

    for (const consent of consents.body) {
      const ok = await api.post("/api/consents", {
        consentKey: consent.consentKey,
        textVersion: consent.textVersion,
        accepted: true,
      });
      expect(ok.status).toBe(201);
    }
    expect((await api.get("/api/review/mock-cases")).status).toBe(200);
  });
});
