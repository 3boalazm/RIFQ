import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { Logger } from "@nestjs/common";
import {
  bootApp,
  client,
  createInviteRow,
  createParticipant,
  loginParticipant,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
  testCrypto,
} from "./harness";
import { demoBatch, demoCaseSex, publishNewVersion, seedVersion, withPayload } from "./seed";
import { parse } from "yaml";
import { createHash } from "node:crypto";
import { RateLimiter } from "../../src/auth/rate-limit";

/**
 * ARENA-006a — the participant registration server surface and the email gate (contract
 * 0.9.0-draft, D37), against a real PostgreSQL.
 *
 * Participants mode (`REVIEW_BUILD=false`), like the 005 suite. The nested suites boot their own
 * apps for the `none` mail transport and for the review build. Every test here must fail without
 * the code it covers: orders, budgets and gates are asserted as behaviour, never as internals.
 */
let app: INestApplication;

const spec = parse(
  readFileSync(path.resolve(__dirname, "../../../../contracts/openapi/masaha-v0.yaml"), "utf8"),
) as { components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
ajv.addSchema({ $id: "masaha", components: spec.components });

function conformsTo(schema: string | Record<string, unknown>, body: unknown, what: string): void {
  const validate = ajv.compile(
    typeof schema === "string" ? { $ref: `masaha#/components/schemas/${schema}` } : schema,
  );
  expect(validate(body), `${what}: ${JSON.stringify(validate.errors)}`).toBe(true);
}

type Api = ReturnType<typeof client>;

/** A wrong code that cannot collide with the real one. */
const wrongCode = (real: string): string => (real === "000000" ? "000001" : "000000");

const countOf = async (query: string, params: unknown[] = []): Promise<number> => {
  const rows = await sql(query, params);
  return Number(rows[0]?.n ?? 0);
};
const issuanceEvents = async () =>
  countOf(`SELECT count(*)::int AS n FROM identity.registration_event WHERE kind = 'issuance'`);
const liveRegistration = async () =>
  (
    await sql(
      `SELECT * FROM identity.participant_registration
        WHERE consumed_at IS NULL AND replaced_at IS NULL
        ORDER BY issued_at DESC LIMIT 1`,
    )
  )[0];
const ageLiveRegistration = async (seconds: number) => {
  await sql(
    `UPDATE identity.participant_registration
        SET issued_at = now() - ($1 || ' seconds')::interval
      WHERE consumed_at IS NULL AND replaced_at IS NULL`,
    [String(seconds)],
  );
};
const expireLiveRegistration = async () => {
  await sql(
    `UPDATE identity.participant_registration
        SET expires_at = now() - interval '1 minute'
      WHERE consumed_at IS NULL AND replaced_at IS NULL`,
  );
};

/** Runs fn while capturing the API log; returns the 6-digit code the mail transport wrote, if any. */
async function captureCode<T extends { status: number }>(
  run: () => Promise<T>,
): Promise<{ res: T; code: string | null }> {
  const logged: string[] = [];
  const spy = vi.spyOn(Logger.prototype, "log").mockImplementation(((message: unknown) => {
    logged.push(String(message));
  }) as never);
  try {
    const res = await run();
    let code: string | null = null;
    for (const line of logged) {
      const match = /code=(\d{6})/.exec(line);
      if (match) code = match[1] ?? null;
    }
    return { res, code };
  } finally {
    spy.mockRestore();
  }
}

/** Creates a guest through the real route (201) and returns the cookie-keeping client. */
async function startGuest(): Promise<{ api: Api; me: { accountId: string } }> {
  const api = client(app);
  const res = await api.post("/api/auth/participant/guest", {});
  expect(res.status).toBe(201);
  return { api, me: res.body as { accountId: string } };
}

/** Accepts every current consent definition (the participant privacy notice, D35). */
async function acceptNotice(api: Api): Promise<void> {
  const current = await api.get("/api/consents/current");
  expect(current.status).toBe(200);
  for (const consent of current.body as { consentKey: string; textVersion: string }[]) {
    const res = await api.post("/api/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
    expect(res.status).toBe(201);
  }
}

/** Starts an attempt, pinned to the version published now (as the web does, D36). */
const startSelf = async (api: Api, body: { ageBand: string; sex: string }) => {
  const audience = await api.get("/api/assessment/audience");
  const payload =
    audience.status === 200
      ? { ...body, assessmentVersionId: audience.body.assessmentVersionId }
      : body;
  return api.post("/api/assessment/attempts", payload);
};

const saveBatch = (api: Api, attemptId: string, answers: { itemKey: string; value: unknown }[]) =>
  api.put(`/api/assessment/attempts/${attemptId}/items`, { answers });

const submitAttempt = (api: Api, attemptId: string) =>
  api.post(`/api/assessment/attempts/${attemptId}/submit`, {});

/** Starts an attempt and answers it completely with one demo case's batch. */
async function answeredAttempt(api: Api, caseIndex: number): Promise<string> {
  const sex = demoCaseSex(caseIndex);
  const rows = demoBatch(caseIndex);
  const started = await startSelf(api, { ageBand: "25-34", sex });
  expect(started.status).toBe(201);
  const attemptId = started.body.attemptId as string;
  const saved = await saveBatch(api, attemptId, rows);
  expect(saved.status).toBe(200);
  return attemptId;
}

/** The same demo case 0, with the illegal-content category ticked: R02 fires, urgent. */
const urgentRows = (): { itemKey: string; value: unknown }[] =>
  demoBatch(0).map((row) =>
    row.itemKey === "multi.cat" ? { ...row, value: ["main", "minors"] } : row,
  );

const GUEST_EMAIL = "river@example.invalid";
const OTHER_EMAIL = "taken@example.invalid";

beforeAll(async () => {
  await resetDatabase();
  // Participants mode: the participant operations exist at all (ARENA-005a/006a).
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
});

beforeEach(async () => {
  app.get(RateLimiter).reset();
  await sql(
    `TRUNCATE identity.account, identity.invite, identity.session, identity.audit_log, identity.consent, identity.role_grant CASCADE`,
  );
  await sql(`TRUNCATE identity.participant_registration, identity.registration_event CASCADE`);
  await sql(
    `TRUNCATE clinical.assessment_version, clinical.assessment_attempt, clinical.review_comment,
            clinical.assessment_response, clinical.case_profile, clinical.plan_item,
            clinical.subject_pathway, clinical.content_approval CASCADE`,
  );
  await seedVersion();
});

afterAll(async () => {
  await app?.close();
});

describe("startGuestSession", () => {
  it("201 creates a guest with no email, no password, a fresh subject and a session", async () => {
    const api = client(app);
    const res = await api.post("/api/auth/participant/guest", {});

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      guest: true,
      emailVerified: false,
      roles: [],
      permissions: [],
    });
    expect(res.headers["set-cookie"]).toEqual(
      expect.arrayContaining([expect.stringContaining("masaha_session=")]),
    );
    const row = await sql(
      `SELECT email, password_hash, email_verified_at FROM identity.account WHERE id = $1::uuid`,
      [res.body.accountId],
    );
    expect(row[0]).toMatchObject({
      email: null,
      password_hash: null,
      email_verified_at: null,
    });
    conformsTo("Me", res.body, "the guest's Me");
  });

  it("a second call answers 200 with the same Me and creates nothing", async () => {
    const { api, me } = await startGuest();
    const res = await api.post("/api/auth/participant/guest", {});

    expect(res.status).toBe(200);
    expect(res.body.accountId).toBe(me.accountId);
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE email IS NULL`),
    ).toBe(1);
  });

  it("a staff session is not a guest: 200 with that Me, nothing created", async () => {
    const TOKEN = "R".repeat(43);
    await createInviteRow("reviewer", "staff-guest@example.invalid", TOKEN);
    const api = client(app);
    const accepted = await api.post(`/api/invites/${TOKEN}/accept`, {
      name: "reviewer",
      email: "staff-guest@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(accepted.status).toBe(201);

    const res = await api.post("/api/auth/participant/guest", {});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ guest: false, emailVerified: true });
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE email IS NULL`),
    ).toBe(0);
  });

  it("creates guests at most 20 times per client address per hour (429 past that)", async () => {
    // Fresh client each time: a caller with a session re-uses it (the 200 idempotence path),
    // so the per-address budget is only spent by genuinely new guests.
    for (let i = 0; i < 20; i++) {
      const res = await client(app).post("/api/auth/participant/guest", {});
      expect(res.status, `guest #${i + 1}`).toBe(201);
    }
    const res = await client(app).post("/api/auth/participant/guest", {});
    expect(res.status).toBe(429);
  });
});

describe("registerParticipant — check order", () => {
  it("401 without a session, and nothing is created or stored", async () => {
    const res = await client(app).post("/api/auth/participant/register", {
      email: GUEST_EMAIL,
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(401);
    expect(await countOf(`SELECT count(*)::int AS n FROM identity.participant_registration`)).toBe(
      0,
    );
  });

  it("403 PERMISSION_DENIED without the session's CSRF header, and nothing changes", async () => {
    const { api } = await startGuest();
    const res = await api.postNoCsrf("/api/auth/participant/register", {
      email: GUEST_EMAIL,
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PERMISSION_DENIED");
    expect(await countOf(`SELECT count(*)::int AS n FROM identity.participant_registration`)).toBe(
      0,
    );
  });

  it("403 NOT_GUEST for a registered participant account, and nothing changes", async () => {
    const account = await createParticipant();
    const api = await loginParticipant(app, account);
    const res = await api.post("/api/auth/participant/register", {
      email: GUEST_EMAIL,
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("NOT_GUEST");
    expect(await countOf(`SELECT count(*)::int AS n FROM identity.participant_registration`)).toBe(
      0,
    );
  });

  it("422 for a malformed address and for a weak password, and nothing is stored", async () => {
    const { api } = await startGuest();
    for (const email of ["not-an-address", "a b@example.invalid", "@example.invalid"]) {
      const res = await api.post("/api/auth/participant/register", {
        email,
        password: STRONG_PASSWORD,
      });
      expect(res.status, email).toBe(422);
    }
    const short = await api.post("/api/auth/participant/register", {
      email: GUEST_EMAIL,
      password: "short",
    });
    expect(short.status).toBe(422);
    expect(await countOf(`SELECT count(*)::int AS n FROM identity.participant_registration`)).toBe(
      0,
    );
  });

  it("429 VERIFICATION_LOCKED before any lookup when a budget is already exhausted", async () => {
    const { api, me } = await startGuest();
    // Five issuances in the rolling 24 h, written directly: the sixth request must refuse.
    for (let i = 0; i < 5; i++) {
      await sql(
        `INSERT INTO identity.registration_event (id, guest_account_id, kind, address_hash)
         VALUES (gen_random_uuid(), $1::uuid, 'issuance', $2)`,
        [me.accountId, createHash("sha256").update(`saturated-${i}`).digest("hex")],
      );
    }
    const existing = OTHER_EMAIL;
    await createParticipant({ email: existing });
    const res = await api.post("/api/auth/participant/register", {
      email: existing,
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("VERIFICATION_LOCKED");
    expect(Number(res.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    // Refused before the lookup: no pending registration was created, not even the notice branch.
    expect(await countOf(`SELECT count(*)::int AS n FROM identity.participant_registration`)).toBe(
      0,
    );
  });
  it("a valid fifth code verifies within its lifetime; a sixth issuance is refused", async () => {
    // Issuance caps gate register/resend only — never verify. Five permitted issuances, then
    // the correct fifth code must still verify (D37, review finding 3).
    const { api } = await startGuest();
    let code: string | null = null;
    for (let i = 0; i < 5; i++) {
      const out = await captureCode(() =>
        api.post("/api/auth/participant/register", {
          email: "fifth@example.invalid",
          password: STRONG_PASSWORD,
        }),
      );
      expect(out.res.status, `issuance #${i + 1}`).toBe(202);
      code = out.code;
      await ageLiveRegistration(120); // past the 60-second issuance cooldown
    }
    // The sixth issuance is refused — the cap does its job at issuance time.
    const sixth = await api.post("/api/auth/participant/register", {
      email: "fifth@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(sixth.status).toBe(429);
    expect(sixth.body.code).toBe("VERIFICATION_LOCKED");
    // …and the fifth code is still good: verify is gated by the guess rules, not issuance budgets.
    const ok = await api.post("/api/auth/participant/verify", { code });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ emailVerified: true, guest: false });
  });
});

describe("registerParticipant — both branches, no email-existence signal", () => {
  it("202 EmailVerificationPending for a new address: shape, expiry, issuance charge", async () => {
    const { api, me } = await startGuest();
    const { res, code } = await captureCode(() =>
      api.post("/api/auth/participant/register", { email: GUEST_EMAIL, password: STRONG_PASSWORD }),
    );
    expect(res.status).toBe(202);
    expect(code).toMatch(/^\d{6}$/);
    expect(Object.keys(res.body).sort()).toEqual(["emailMasked", "expiresAt", "resendAfter"]);
    expect(res.body.emailMasked).toMatch(/^.\*\*\*@.\*\*\*\./);
    expect(res.body.emailMasked).not.toContain("river@");
    expect(new Date(res.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect(new Date(res.body.resendAfter).getTime()).toBeGreaterThan(Date.now() + 30_000);
    conformsTo("EmailVerificationPending", res.body, "register's 202 body");

    const row = await liveRegistration();
    expect(row).toMatchObject({ branch: "code", wrong_entries: 0 });
    expect(row?.code_hmac).not.toBeNull();
    expect(
      await countOf(
        `SELECT count(*)::int AS n FROM identity.registration_event
                      WHERE guest_account_id = $1::uuid AND kind = 'issuance'`,
        [me.accountId],
      ),
    ).toBe(1);
    // The account itself is untouched until verification.
    const account = await sql(`SELECT email FROM identity.account WHERE id = $1::uuid`, [
      me.accountId,
    ]);
    expect(account[0]?.email).toBeNull();
  });

  it("202 with the same shape for an existing address — notice branch, one issuance, no code", async () => {
    await createParticipant({ email: OTHER_EMAIL });
    const { api } = await startGuest();
    const { res, code } = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: OTHER_EMAIL,
        password: STRONG_PASSWORD,
      }),
    );
    expect(res.status).toBe(202);
    expect(code).toBeNull(); // no code is sent to that mailbox — a notice instead
    expect(Object.keys(res.body).sort()).toEqual(["emailMasked", "expiresAt", "resendAfter"]);
    conformsTo("EmailVerificationPending", res.body, "the notice branch's 202 body");

    const row = await liveRegistration();
    expect(row).toMatchObject({ branch: "notice", wrong_entries: 0, code_hmac: null });
    expect(await issuanceEvents()).toBe(1);

    // Any entered code behaves exactly like a wrong one…
    const verify = await api.post("/api/auth/participant/verify", { code: "123456" });
    expect(verify.status).toBe(422);
    expect(verify.body).toMatchObject({ code: "VERIFICATION_CODE_INVALID", attemptsLeft: 4 });

    // …and the account holding the address was not changed in any way.
    const owner = await sql(
      `SELECT email, email_verified_at FROM identity.account WHERE email_lookup = $1`,
      [testCrypto.emailLookup(OTHER_EMAIL)],
    );
    expect(owner[0]?.email_verified_at).not.toBeNull();
    expect(owner).toHaveLength(1);
  });

  it("the two branches are indistinguishable from the outside", async () => {
    await createParticipant({ email: OTHER_EMAIL });
    const fresh = await startGuest();
    const taken = await startGuest();
    const a = await captureCode(() =>
      fresh.api.post("/api/auth/participant/register", {
        email: GUEST_EMAIL,
        password: STRONG_PASSWORD,
      }),
    );
    const b = await captureCode(() =>
      taken.api.post("/api/auth/participant/register", {
        email: OTHER_EMAIL,
        password: STRONG_PASSWORD,
      }),
    );
    expect(a.res.status).toBe(b.res.status);
    expect(Object.keys(a.res.body).sort()).toEqual(Object.keys(b.res.body).sort());
    expect(String(a.res.body.emailMasked)).toMatch(/^.\*\*\*@.\*\*\*\./);
    expect(String(b.res.body.emailMasked)).toMatch(/^.\*\*\*@.\*\*\*\./);
    // Same status, same shape, same budget consumption — the difference never leaves the server.
    expect(await issuanceEvents()).toBe(2);
  });

  it("calling again with another email replaces the pending registration and invalidates the old code", async () => {
    const { api } = await startGuest();
    const first = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "first@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    const second = await (async () => {
      await ageLiveRegistration(120); // past the 60-second issuance cooldown
      return captureCode(() =>
        api.post("/api/auth/participant/register", {
          email: "second@example.invalid",
          password: STRONG_PASSWORD,
        }),
      );
    })();
    expect(second.res.status).toBe(202);
    expect(second.code).toMatch(/^\d{6}$/);

    const replaced = await countOf(
      `SELECT count(*)::int AS n FROM identity.participant_registration WHERE replaced_at IS NOT NULL`,
    );
    expect(replaced).toBe(1);

    // The previous code is no longer accepted…
    const old = await api.post("/api/auth/participant/verify", { code: first.code! });
    expect(old.status).toBe(422);
    expect(old.body).toMatchObject({ code: "VERIFICATION_CODE_INVALID", attemptsLeft: 4 });
    // …the new one is.
    const ok = await api.post("/api/auth/participant/verify", { code: second.code! });
    expect(ok.status).toBe(200);
  });
});

describe("registerParticipant — budgets (rolling 24 h, block rules)", () => {
  it("five issuances per guest per 24 h; the sixth answers 429 VERIFICATION_LOCKED", async () => {
    const { api } = await startGuest();
    for (let i = 0; i < 5; i++) {
      const res = await api.post("/api/auth/participant/register", {
        email: `budget-${i}@example.invalid`,
        password: STRONG_PASSWORD,
      });
      expect(res.status, `issuance #${i + 1}`).toBe(202);
      await ageLiveRegistration(120);
    }
    const sixth = await api.post("/api/auth/participant/register", {
      email: "budget-5@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(sixth.status).toBe(429);
    expect(sixth.body.code).toBe("VERIFICATION_LOCKED");
    expect(Number(sixth.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });

  it("five issuances per address across ALL guests; the sixth guest gets 429", async () => {
    const guests = await Promise.all(Array.from({ length: 6 }, () => startGuest()));
    for (const [index, guest] of guests.entries()) {
      const res = await guest.api.post("/api/auth/participant/register", {
        email: "shared@example.invalid",
        password: STRONG_PASSWORD,
      });
      if (index < 5) expect(res.status).toBe(202);
      else {
        expect(res.status).toBe(429);
        expect(res.body.code).toBe("VERIFICATION_LOCKED");
        expect(Number(res.headers["retry-after"])).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("two guests racing on one address cannot both issue (locked count)", async () => {
    const first = await startGuest();
    const second = await startGuest();
    // Five guests are already charged to this address; the two racing for the last unit…
    for (let i = 0; i < 4; i++) {
      const other = await startGuest();
      expect(
        (
          await other.api.post("/api/auth/participant/register", {
            email: "race@example.invalid",
            password: STRONG_PASSWORD,
          })
        ).status,
      ).toBe(202);
    }
    // …and one more pair races for the single remaining unit of budget.
    const [a, b] = await Promise.all([
      first.api.post("/api/auth/participant/register", {
        email: "race@example.invalid",
        password: STRONG_PASSWORD,
      }),
      second.api.post("/api/auth/participant/register", {
        email: "race@example.invalid",
        password: STRONG_PASSWORD,
      }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([202, 429]);
    // Exactly five issuances are recorded for the address, never six.
    expect(
      await countOf(
        `SELECT count(*)::int AS n FROM identity.registration_event WHERE kind = 'issuance'`,
      ),
    ).toBe(5);
  });

  it("ten wrong entries per guest per 24 h, counted across fresh registrations", async () => {
    const { api } = await startGuest();
    // 4 + 4 wrong entries on the first two registrations…
    for (let round = 0; round < 2; round++) {
      const captured = await captureCode(() =>
        api.post("/api/auth/participant/register", {
          email: `ledger-${round}@example.invalid`,
          password: STRONG_PASSWORD,
        }),
      );
      const wrong = wrongCode(captured.code!);
      for (let i = 0; i < 4; i++) {
        const res = await api.post("/api/auth/participant/verify", { code: wrong });
        expect(res.status).toBe(422);
      }
      await ageLiveRegistration(120);
    }
    // …and two on the third: the rolling 24 h wrong-entry budget is now exhausted.
    const third = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "ledger-2@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    const wrong = wrongCode(third.code!);
    for (let i = 0; i < 2; i++) {
      expect((await api.post("/api/auth/participant/verify", { code: wrong })).status).toBe(422);
    }
    const res = await api.post("/api/auth/participant/verify", { code: wrong });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("VERIFICATION_LOCKED");
    expect(Number(res.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });
});

describe("resendParticipantCode", () => {
  it("404 when there is no pending registration, and nothing changes", async () => {
    const { api } = await startGuest();
    const res = await api.post("/api/auth/participant/resend", {});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NO_PENDING_REGISTRATION");
  });

  it("sends a new code and invalidates the previous one; the wrong-entry budget survives", async () => {
    const { api } = await startGuest();
    const first = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "resend@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    const wrong = wrongCode(first.code!);
    for (let i = 0; i < 3; i++) {
      expect((await api.post("/api/auth/participant/verify", { code: wrong })).status).toBe(422);
    }

    await ageLiveRegistration(120);
    const second = await captureCode(() => api.post("/api/auth/participant/resend", {}));
    expect(second.res.status).toBe(202);
    expect(second.code).toMatch(/^\d{6}$/);
    expect(second.code).not.toBe(first.code);

    // The old code is dead — and the wrong entries were kept: this is the FOURTH wrong entry
    // on this registration, so one guess remains after it.
    const stale = await api.post("/api/auth/participant/verify", { code: first.code! });
    expect(stale.status).toBe(422);
    expect(stale.body.attemptsLeft).toBe(1);
    // …and the fifth wrong entry burns the code.
    const fifth = await api.post("/api/auth/participant/verify", { code: wrong });
    expect(fifth.status).toBe(429);
    expect(fifth.body.code).toBe("VERIFICATION_LOCKED");
  });

  it("429 VERIFICATION_LOCKED within 60 seconds of the last issuance, then 202 after it", async () => {
    const { api } = await startGuest();
    await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "cooldown@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    const early = await api.post("/api/auth/participant/resend", {});
    expect(early.status).toBe(429);
    expect(early.body.code).toBe("VERIFICATION_LOCKED");
    expect(Number(early.headers["retry-after"])).toBeGreaterThanOrEqual(1);

    await ageLiveRegistration(120);
    const later = await api.post("/api/auth/participant/resend", {});
    expect(later.status).toBe(202);
  });

  it("429 for a burned registration, and it is not re-issued", async () => {
    const { api } = await startGuest();
    const captured = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "burned@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    const wrong = wrongCode(captured.code!);
    for (let i = 0; i < 5; i++) await api.post("/api/auth/participant/verify", { code: wrong });
    await ageLiveRegistration(120);
    const res = await api.post("/api/auth/participant/resend", {});
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("VERIFICATION_LOCKED");
  });

  it("401 without a session and 403 PERMISSION_DENIED without CSRF", async () => {
    expect((await client(app).post("/api/auth/participant/resend", {})).status).toBe(401);
    const { api } = await startGuest();
    expect((await api.postNoCsrf("/api/auth/participant/resend", {})).status).toBe(403);
  });
});

describe("verifyParticipantEmail — check order and the guess ladder", () => {
  it("401 without a session", async () => {
    const res = await client(app).post("/api/auth/participant/verify", { code: "000000" });
    expect(res.status).toBe(401);
  });

  it("403 PERMISSION_DENIED without the session's CSRF header, and nothing changes", async () => {
    const { api } = await startGuest();
    const res = await api.postNoCsrf("/api/auth/participant/verify", { code: "000000" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PERMISSION_DENIED");
  });

  it("404 NO_PENDING_REGISTRATION when the guest never registered", async () => {
    const { api } = await startGuest();
    const res = await api.post("/api/auth/participant/verify", { code: "000000" });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NO_PENDING_REGISTRATION");
  });

  it("410 VERIFICATION_CODE_EXPIRED after 15 minutes", async () => {
    const { api } = await startGuest();
    const captured = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "expiry@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    await expireLiveRegistration();
    const res = await api.post("/api/auth/participant/verify", { code: captured.code! });
    expect(res.status).toBe(410);
    expect(res.body.code).toBe("VERIFICATION_CODE_EXPIRED");
  });

  it("422 with attemptsLeft 4, 3, 2, 1 and 429 VERIFICATION_LOCKED on the fifth (burned)", async () => {
    const { api } = await startGuest();
    const captured = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "ladder@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    const wrong = wrongCode(captured.code!);
    for (const left of [4, 3, 2, 1]) {
      const res = await api.post("/api/auth/participant/verify", { code: wrong });
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: "VERIFICATION_CODE_INVALID", attemptsLeft: left });
    }
    const fifth = await api.post("/api/auth/participant/verify", { code: wrong });
    expect(fifth.status).toBe(429);
    expect(fifth.body.code).toBe("VERIFICATION_LOCKED");
    const row = await liveRegistration();
    // Burned rows are no longer "live": re-reading finds nothing pending-consumable.
    expect(row?.burned_at ?? null).not.toBeNull();
    // Even the real code is refused now.
    expect((await api.post("/api/auth/participant/verify", { code: captured.code! })).status).toBe(
      429,
    );
  });

  it("409 EMAIL_TAKEN when the address was registered by someone else after the code was sent", async () => {
    const { api, me } = await startGuest();
    const captured = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "soon-taken@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    await createParticipant({ email: "soon-taken@example.invalid" });
    const res = await api.post("/api/auth/participant/verify", { code: captured.code! });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("EMAIL_TAKEN");
    const row = await sql(`SELECT email FROM identity.account WHERE id = $1::uuid`, [me.accountId]);
    expect(row[0]?.email).toBeNull(); // nothing changed for the guest
  });

  it("200 verifies in one transaction: email + password moved in, other sessions revoked, this session rotated", async () => {
    const { api, me } = await startGuest();
    await acceptNotice(api);
    const subjectRow = await sql(`SELECT subject_id FROM identity.account WHERE id = $1::uuid`, [
      me.accountId,
    ]);
    const subjectId = String(subjectRow[0]?.subject_id);
    const attemptId = await answeredAttempt(api, 2);
    expect((await submitAttempt(api, attemptId)).status).toBe(202); // guests submit blind

    // A second session for the same account, as another device would hold.
    await sql(
      `INSERT INTO identity.session (id, account_id, token_hash, csrf_token, expires_at)
       VALUES (gen_random_uuid(), $1::uuid, $2, 'other-device-csrf', now() + interval '1 hour')`,
      [me.accountId, createHash("sha256").update("other-device-token").digest("hex")],
    );

    const captured = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: GUEST_EMAIL,
        password: STRONG_PASSWORD,
      }),
    );
    const verify = await api.post("/api/auth/participant/verify", { code: captured.code! });
    expect(verify.status).toBe(200);
    expect(verify.body).toMatchObject({
      accountId: me.accountId,
      guest: false,
      emailVerified: true,
    });
    conformsTo("Me", verify.body, "verify's 200 body");

    // The account now holds the email and the password hash; the hash verifies.
    const account = await sql(
      `SELECT email, password_hash, email_verified_at FROM identity.account WHERE id = $1::uuid`,
      [me.accountId],
    );
    // Stored encrypted (ARENA-012b): the envelope decrypts to the address, never the address itself.
    expect(account[0]?.email).not.toBe(GUEST_EMAIL);
    expect(testCrypto.decrypt(String(account[0]?.email))).toBe(GUEST_EMAIL);
    expect(account[0]?.email_verified_at).not.toBeNull();
    const { verifyPassword } = await import("../../src/auth/crypto");
    expect(await verifyPassword(String(account[0]?.password_hash), STRONG_PASSWORD)).toBe(true);

    // The other session is revoked; this session was rotated (exactly one live session remains).
    const other = await sql(
      `SELECT revoked_at IS NOT NULL AS revoked FROM identity.session WHERE csrf_token = 'other-device-csrf'`,
    );
    expect(other[0]?.revoked).toBe(true);
    const live = await countOf(
      `SELECT count(*)::int AS n FROM identity.session WHERE account_id = $1::uuid AND revoked_at IS NULL`,
      [me.accountId],
    );
    expect(live).toBe(1);

    // The attempts stayed where they are: their subject did not change.
    const attempt = await sql(
      `SELECT subject_id FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [attemptId],
    );
    expect(String(attempt[0]?.subject_id)).toBe(subjectId);

    // …and the result is now visible.
    expect((await api.get("/api/assessment/result")).status).toBe(200);
  });

  it("a wrong entry never changes anything else: the account stays a guest", async () => {
    const { api, me } = await startGuest();
    const captured = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "stays-guest@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    await api.post("/api/auth/participant/verify", { code: wrongCode(captured.code!) });
    const account = await sql(
      `SELECT email, email_verified_at FROM identity.account WHERE id = $1::uuid`,
      [me.accountId],
    );
    expect(account[0]).toMatchObject({ email: null, email_verified_at: null });
  });
});

describe("the email gate in the 005 block (D37)", () => {
  it("a guest submits with an urgent referral stored: 202 SubmissionReceived, then 403 on both result reads", async () => {
    const { api } = await startGuest();
    await acceptNotice(api);
    const started = await startSelf(api, { ageBand: "25-34", sex: "m" });
    const attemptId = started.body.attemptId as string;
    expect((await saveBatch(api, attemptId, urgentRows())).status).toBe(200);

    const submit = await submitAttempt(api, attemptId);
    expect(submit.status).toBe(202);
    expect(submit.headers["cache-control"]).toContain("no-store");
    expect(Object.keys(submit.body).sort()).toEqual([
      "attemptId",
      "emailVerificationRequired",
      "status",
    ]);
    expect(submit.body).toMatchObject({
      attemptId,
      status: "submitted",
      emailVerificationRequired: true,
    });
    // No clinical content leaks in the answer: not a plan, not a referral, not a score.
    expect(submit.body.plan).toBeUndefined();
    expect(submit.body.referral).toBeUndefined();
    expect(submit.body.stage).toBeUndefined();
    expect(submit.body.matchedRules).toBeUndefined();
    conformsTo("SubmissionReceived", submit.body, "submit's 202 body");

    // The evaluation and the profile were stored anyway (repeat submits are then stable).
    expect(
      await countOf(
        `SELECT count(*)::int AS n FROM clinical.case_profile WHERE attempt_id = $1::uuid`,
        [attemptId],
      ),
    ).toBe(1);

    // Both result reads refuse, and with nothing clinical in the answer.
    const current = await api.get("/api/assessment/result");
    expect(current.status).toBe(403);
    expect(current.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
    const attemptResult = await api.get(`/api/assessment/attempts/${attemptId}/result`);
    expect(attemptResult.status).toBe(403);
    expect(attemptResult.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");

    // Register and verify: the very same attempt now reads as a result, and a repeat submit is live.
    const { code } = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "gate-verified@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    expect((await api.post("/api/auth/participant/verify", { code: code! })).status).toBe(200);

    expect((await api.get("/api/assessment/result")).status).toBe(200);
    expect((await api.get(`/api/assessment/attempts/${attemptId}/result`)).status).toBe(200);
    const repeat = await submitAttempt(api, attemptId);
    expect(repeat.status).toBe(200);
    expect(repeat.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(repeat.body.plan).toBeNull();
    expect(repeat.body.referral.urgent).toBe(true);
  });

  it("a caller verified before the attempt gets 200 on submit, first time", async () => {
    const { api } = await startGuest();
    await acceptNotice(api);
    const { code } = await captureCode(() =>
      api.post("/api/auth/participant/register", {
        email: "verified-first@example.invalid",
        password: STRONG_PASSWORD,
      }),
    );
    expect((await api.post("/api/auth/participant/verify", { code: code! })).status).toBe(200);

    const started = await startSelf(api, { ageBand: "25-34", sex: "m" });
    const attemptId = started.body.attemptId as string;
    expect((await saveBatch(api, attemptId, demoBatch(2))).status).toBe(200);
    const submit = await submitAttempt(api, attemptId);
    expect(submit.status).toBe(200);
    expect(submit.body.pathwayState).toBe("SELF_GUIDED");
  });

  it("a stale notice blocks the 005 block BEFORE the email gate answers (409, not 403)", async () => {
    const { api } = await startGuest();
    await acceptNotice(api);
    const attemptId = await answeredAttempt(api, 2);

    // A new published version with a reworded notice makes the acceptance stale.
    const changed = withPayload((payload) => {
      const consents = payload.consents as { textVersion: string }[] | undefined;
      payload.consents = (consents ?? []).map((consent) => ({
        ...consent,
        textVersion: `${consent.textVersion}-stale-test`,
      }));
    });
    await publishNewVersion("assessment-v0-stale-consents", changed);

    const submit = await submitAttempt(api, attemptId);
    expect(submit.status).toBe(409);
    expect(submit.body.code).toBe("CONSENT_VERSION_STALE");
    // The gate never opened either: the reads answer the consent problem, not the email one.
    const current = await api.get("/api/assessment/result");
    expect(current.status).toBe(409);
    expect(current.body.code).toBe("CONSENT_VERSION_STALE");

    // Re-accepting the new wording unlocks the block; the email gate then applies as usual.
    await acceptNotice(api);
    expect((await api.get("/api/assessment/result")).status).toBe(403);
    // No cleanup needed: beforeEach truncates clinical.assessment_version and re-seeds.
  });

  it("the answer for an unverified caller carries nothing clinical, whatever was stored", async () => {
    const { api } = await startGuest();
    await acceptNotice(api);
    const attemptId = await answeredAttempt(api, 2);
    const submit = await submitAttempt(api, attemptId);
    expect(submit.status).toBe(202);
    // A repeat submit is also 202, even though the profile exists and the first submit stored it.
    const repeat = await submitAttempt(api, attemptId);
    expect(repeat.status).toBe(202);
    expect(repeat.body.emailVerificationRequired).toBe(true);
  });
});

describe("the guest claim at login (D37)", () => {
  type Activation = "self-guided" | "referral" | "urgent";

  async function activatedAttempt(api: Api, kind: Activation): Promise<string> {
    if (kind === "self-guided") return answeredAttempt(api, 2);
    if (kind === "referral") return answeredAttempt(api, 1); // R03 + R05, not urgent
    const started = await startSelf(api, { ageBand: "25-34", sex: demoCaseSex(0) });
    expect(started.status).toBe(201);
    const attemptId = started.body.attemptId as string;
    expect((await saveBatch(api, attemptId, urgentRows())).status).toBe(200);
    return attemptId;
  }

  async function claimScenario(guestKind: Activation, accountKind: Activation) {
    const guest = await startGuest();
    await acceptNotice(guest.api);
    const guestAttemptId = await activatedAttempt(guest.api, guestKind);
    expect((await submitAttempt(guest.api, guestAttemptId)).status).toBe(202);

    const account = await createParticipant();
    const accountApi = await loginParticipant(app, account);
    await acceptNotice(accountApi);
    const accountAttemptId = await activatedAttempt(accountApi, accountKind);
    expect((await submitAttempt(accountApi, accountAttemptId)).status).toBe(200);

    const guestSubject = String(
      (
        await sql(`SELECT subject_id FROM identity.account WHERE id = $1::uuid`, [
          guest.me.accountId,
        ])
      )[0]?.subject_id,
    );

    const res = await guest.api.post("/api/auth/login", {
      email: account.email,
      password: STRONG_PASSWORD,
    });
    return { guest, account, accountApi, guestAttemptId, accountAttemptId, guestSubject, res };
  }

  const pathwayOf = async (subjectId: string) =>
    (
      await sql(
        `SELECT state, attempt_id, rule_ids FROM clinical.subject_pathway WHERE subject_id = $1::uuid`,
        [subjectId],
      )
    )[0];

  it("with CSRF: the guest's data moves to the participant's subject; the guest account is deleted; sessions rotate", async () => {
    const guest = await startGuest();
    await acceptNotice(guest.api);
    const attemptId = await activatedAttempt(guest.api, "urgent");
    expect((await submitAttempt(guest.api, attemptId)).status).toBe(202);
    // A second, still in progress attempt: in progress attempts move too.
    const inProgress = await startSelf(guest.api, { ageBand: "25-34", sex: "m" });
    const inProgressId = inProgress.body.attemptId as string;

    const account = await createParticipant();
    const accountApi = await loginParticipant(app, account);
    await acceptNotice(accountApi);
    const selfGuidedAttempt = await activatedAttempt(accountApi, "self-guided");
    expect((await submitAttempt(accountApi, selfGuidedAttempt)).status).toBe(200);
    const guestSubject = String(
      (
        await sql(`SELECT subject_id FROM identity.account WHERE id = $1::uuid`, [
          guest.me.accountId,
        ])
      )[0]?.subject_id,
    );

    const res = await guest.api.post("/api/auth/login", {
      email: account.email,
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(200);

    // The guest account is gone; both attempts now belong to the account's subject.
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        guest.me.accountId,
      ]),
    ).toBe(0);
    for (const id of [attemptId, inProgressId]) {
      const row = await sql(
        `SELECT subject_id FROM clinical.assessment_attempt WHERE id = $1::uuid`,
        [id],
      );
      expect(String(row[0]?.subject_id)).toBe(account.subjectId);
    }
    // The account is now REFERRAL_ACTIVE on the guest's activating attempt.
    expect(await pathwayOf(account.subjectId)).toMatchObject({
      state: "REFERRAL_ACTIVE",
      attempt_id: attemptId,
    });
    // The guest subject has no pathway row any more (its history lives in the audit trail).
    expect(
      await countOf(
        `SELECT count(*)::int AS n FROM clinical.subject_pathway WHERE subject_id = $1::uuid`,
        [guestSubject],
      ),
    ).toBe(0);
    const events = await sql(
      `SELECT target FROM identity.audit_log WHERE action = 'pathway.referral.activated'`,
    );
    expect(events.map((row) => row.target)).toContain(guestSubject);
    // The guest's sessions are revoked; the cookie jar now holds the account's session.
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.session WHERE account_id = $1::uuid`, [
        guest.me.accountId,
      ]),
    ).toBe(0);
    // The data the attempt carries is intact and readable by the account.
    const items = await guest.api.get(`/api/assessment/attempts/${attemptId}/items`);
    expect(items.status).toBe(200);
    expect(items.body.answers.length).toBeGreaterThan(0);
    const result = await guest.api.get("/api/assessment/result");
    expect(result.status).toBe(200);
    expect(result.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(result.body.referral.urgent).toBe(true);
  });

  it("without CSRF the login is refused and the guest is untouched", async () => {
    const guest = await startGuest();
    await acceptNotice(guest.api);
    const attemptId = await activatedAttempt(guest.api, "urgent");
    expect((await submitAttempt(guest.api, attemptId)).status).toBe(202);
    const account = await createParticipant();

    const res = await guest.api.postNoCsrf("/api/auth/login", {
      email: account.email,
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PERMISSION_DENIED");
    // Nothing changed: guest exists, attempt still under the guest's subject, account has no claim.
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        guest.me.accountId,
      ]),
    ).toBe(1);
    const attempt = await sql(
      `SELECT subject_id FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [attemptId],
    );
    expect(String(attempt[0]?.subject_id)).not.toBe(account.subjectId);
  });

  it("a wrong password is 401 and changes nothing", async () => {
    const guest = await startGuest();
    await acceptNotice(guest.api);
    const attemptId = await activatedAttempt(guest.api, "urgent");
    expect((await submitAttempt(guest.api, attemptId)).status).toBe(202);
    const account = await createParticipant();

    const res = await guest.api.post("/api/auth/login", {
      email: account.email,
      password: "definitely-the-wrong-password",
    });
    expect(res.status).toBe(401);
    // The guest session still works; the guest still has its attempt and its account row.
    const me = await guest.api.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body.guest).toBe(true);
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        guest.me.accountId,
      ]),
    ).toBe(1);
  });

  it("a staff target claims nothing: login succeeds, the guest and its data are left untouched", async () => {
    const guest = await startGuest();
    await acceptNotice(guest.api);
    const attemptId = await activatedAttempt(guest.api, "urgent");
    expect((await submitAttempt(guest.api, attemptId)).status).toBe(202);
    const guestSubject = String(
      (
        await sql(`SELECT subject_id FROM identity.account WHERE id = $1::uuid`, [
          guest.me.accountId,
        ])
      )[0]?.subject_id,
    );

    const TOKEN = "S".repeat(43);
    await createInviteRow("reviewer", "staff-claim@example.invalid", TOKEN);
    const inviteApi = client(app);
    expect(
      (
        await inviteApi.post(`/api/invites/${TOKEN}/accept`, {
          name: "reviewer",
          email: "staff-claim@example.invalid",
          password: STRONG_PASSWORD,
        })
      ).status,
    ).toBe(201);

    const res = await guest.api.post("/api/auth/login", {
      email: "staff-claim@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(res.body.roles).toEqual(["reviewer"]);

    // The guest account, its data and its session row are untouched.
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        guest.me.accountId,
      ]),
    ).toBe(1);
    const attempt = await sql(
      `SELECT subject_id FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [attemptId],
    );
    expect(String(attempt[0]?.subject_id)).toBe(guestSubject);
    expect(
      await countOf(
        `SELECT count(*)::int AS n FROM identity.session WHERE account_id = $1::uuid AND revoked_at IS NULL`,
        [guest.me.accountId],
      ),
    ).toBe(1);
    expect((await pathwayOf(guestSubject))?.state).toBe("REFERRAL_ACTIVE");
  });

  it("referral on claim, both active: the urgent activation wins even when it is the guest's", async () => {
    // Guest urgent (case 0 + minors), account referral-without-urgency (case 1).
    const scenario = await claimScenario("urgent", "referral");
    expect(scenario.res.status).toBe(200);
    expect(await pathwayOf(scenario.account.subjectId)).toMatchObject({
      state: "REFERRAL_ACTIVE",
      attempt_id: scenario.guestAttemptId,
    });
  });

  it("referral on claim, both active: the account keeps its own activation when only it is urgent", async () => {
    // Guest referral-without-urgency (case 1), account urgent (case 0 + minors).
    const scenario = await claimScenario("referral", "urgent");
    expect(scenario.res.status).toBe(200);
    expect(await pathwayOf(scenario.account.subjectId)).toMatchObject({
      state: "REFERRAL_ACTIVE",
      attempt_id: scenario.accountAttemptId,
    });
  });

  it("referral on claim, both urgent: the EARLIER activation is kept", async () => {
    const scenario = await claimScenario("urgent", "urgent");
    expect(scenario.res.status).toBe(200);
    expect(await pathwayOf(scenario.account.subjectId)).toMatchObject({
      state: "REFERRAL_ACTIVE",
      attempt_id: scenario.guestAttemptId,
    });
  });

  it("referral on claim, neither urgent: the EARLIER activation is kept", async () => {
    const scenario = await claimScenario("referral", "referral");
    expect(scenario.res.status).toBe(200);
    expect(await pathwayOf(scenario.account.subjectId)).toMatchObject({
      state: "REFERRAL_ACTIVE",
      attempt_id: scenario.guestAttemptId,
    });
  });

  it("referral on claim, guest self-guided against an active account: the account stays referred, never back to self-guided", async () => {
    const scenario = await claimScenario("self-guided", "referral");
    expect(scenario.res.status).toBe(200);
    expect(await pathwayOf(scenario.account.subjectId)).toMatchObject({
      state: "REFERRAL_ACTIVE",
      attempt_id: scenario.accountAttemptId,
    });
  });

  it("referral on claim, account self-guided against an active guest: the guest activation becomes the account's", async () => {
    const scenario = await claimScenario("referral", "self-guided");
    expect(scenario.res.status).toBe(200);
    expect(await pathwayOf(scenario.account.subjectId)).toMatchObject({
      state: "REFERRAL_ACTIVE",
      attempt_id: scenario.guestAttemptId,
    });
  });

  it("a guest request saves concurrently with a claim: it either lands before it (and moves) or finds the session revoked", async () => {
    const guest = await startGuest();
    await acceptNotice(guest.api);
    const started = await startSelf(guest.api, { ageBand: "25-34", sex: "m" });
    const attemptId = started.body.attemptId as string;

    const account = await createParticipant();

    const [saveRes, loginRes] = await Promise.all([
      guest.api.put(`/api/assessment/attempts/${attemptId}/items`, {
        answers: [{ itemKey: "icd.i2", value: 2 }],
      }),
      guest.api.post("/api/auth/login", { email: account.email, password: STRONG_PASSWORD }),
    ]);

    expect(loginRes.status).toBe(200);
    // Either it committed before the claim (200, and the write moves with the attempt)…
    // …or it ran after and found the session revoked (401). Nothing else is legal.
    expect([200, 401]).toContain(saveRes.status);
    const attempt = await sql(
      `SELECT subject_id FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [attemptId],
    );
    expect(String(attempt[0]?.subject_id)).toBe(account.subjectId);
    // The jar now holds the account's session; accepting the notice unlocks the 005 block for it.
    await acceptNotice(guest.api);
    if (saveRes.status === 200) {
      const items = await guest.api.get(`/api/assessment/attempts/${attemptId}/items`);
      expect(items.status).toBe(200);
      expect(items.body.answers).toContainEqual({ itemKey: "icd.i2", value: 2 });
    }
    // The guest account is gone; the jar holds the account's session, which works.
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        guest.me.accountId,
      ]),
    ).toBe(0);
    expect((await guest.api.get("/api/assessment/attempts")).status).toBe(200);
  });
});

describe("the registration surface in the review build", () => {
  let reviewApp: INestApplication;

  beforeAll(async () => {
    reviewApp = await bootApp(undefined, {
      env: { REVIEW_BUILD: "true", NODE_ENV: "test" },
    });
  });

  afterAll(async () => {
    await reviewApp?.close();
  });

  const operations = [
    {
      name: "startGuestSession",
      call: (api: Api) => api.post("/api/auth/participant/guest", {}),
    },
    {
      name: "registerParticipant",
      call: (api: Api) =>
        api.post("/api/auth/participant/register", {
          email: GUEST_EMAIL,
          password: STRONG_PASSWORD,
        }),
    },
    {
      name: "verifyParticipantEmail",
      call: (api: Api) => api.post("/api/auth/participant/verify", { code: "000000" }),
    },
    {
      name: "resendParticipantCode",
      call: (api: Api) => api.post("/api/auth/participant/resend", {}),
    },
  ];

  it("401 before the build gate when there is no session (register/verify/resend)", async () => {
    for (const operation of operations.slice(1)) {
      const res = await operation.call(client(reviewApp));
      expect(res.status, operation.name).toBe(401);
    }
  });

  it("403 PARTICIPANT_SURFACE_DISABLED on all four operations, whatever the caller holds", async () => {
    const account = await createParticipant();
    const api = await loginParticipant(reviewApp, account);

    for (const operation of operations) {
      const res = await operation.call(api);
      expect(res.status, operation.name).toBe(403);
      expect(res.body, operation.name).toMatchObject({
        type: "about:blank",
        status: 403,
        code: "PARTICIPANT_SURFACE_DISABLED",
      });
    }
    // Nothing was read or written: no guest account was created, no code demanded.
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE email IS NULL`),
    ).toBe(0);
    expect(await countOf(`SELECT count(*)::int AS n FROM identity.participant_registration`)).toBe(
      0,
    );
  });

  it("startGuestSession never creates a guest there, even anonymously", async () => {
    const res = await client(reviewApp).post("/api/auth/participant/guest", {});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PARTICIPANT_SURFACE_DISABLED");
    expect(
      await countOf(`SELECT count(*)::int AS n FROM identity.account WHERE email IS NULL`),
    ).toBe(0);
  });
});

describe("EMAIL_UNAVAILABLE with the none transport", () => {
  let noneApp: INestApplication;

  beforeAll(async () => {
    noneApp = await bootApp(undefined, {
      env: { REVIEW_BUILD: "false", MAIL_TRANSPORT: "none", NODE_ENV: "test" },
    });
  });

  afterAll(async () => {
    await noneApp?.close();
  });

  it("register answers 503 EMAIL_UNAVAILABLE and stores nothing", async () => {
    const api = client(noneApp);
    const guest = await api.post("/api/auth/participant/guest", {});
    // Hmm: with no transport, a guest can still be created — the 503 applies to issuing codes.
    expect(guest.status).toBe(201);

    const res = await api.post("/api/auth/participant/register", {
      email: GUEST_EMAIL,
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      type: "about:blank",
      status: 503,
      code: "EMAIL_UNAVAILABLE",
    });
    conformsTo("EmailUnavailableProblem", res.body, "503's problem body");
    expect(await countOf(`SELECT count(*)::int AS n FROM identity.participant_registration`)).toBe(
      0,
    );
    expect(await countOf(`SELECT count(*)::int AS n FROM identity.registration_event`)).toBe(0);
  });

  it("resend answers 503, and nothing is re-issued either", async () => {
    const api = client(noneApp);
    await api.post("/api/auth/participant/guest", {});
    const res = await api.post("/api/auth/participant/register", {
      email: "resend-none@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(503);
    // There is nothing to resend: the 503 left no pending registration behind.
    expect((await api.post("/api/auth/participant/resend", {})).status).toBe(404);
  });
});

describe("the API log never carries the address (any environment)", () => {
  it("register + verify log the code for the mail flow and nothing with the address", async () => {
    const { api } = await startGuest();
    const logged: string[] = [];
    const spy = vi.spyOn(Logger.prototype, "log").mockImplementation(((message: unknown) => {
      logged.push(String(message));
    }) as never);
    try {
      const register = await api.post("/api/auth/participant/register", {
        email: "no-logs@example.invalid",
        password: STRONG_PASSWORD,
      });
      expect(register.status).toBe(202);
      const code = logged
        .map((line) => /code=(\d{6})/.exec(line)?.[1])
        .find((value): value is string => typeof value === "string");
      expect(code).toBeTruthy();
      const verify = await api.post("/api/auth/participant/verify", { code: code! });
      expect(verify.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(logged.some((line) => line.includes("no-logs@example.invalid"))).toBe(false);
    // The only line that carries the code is the mail transport's own; no other line has it.
    const withCode = logged.filter((line) => line.includes("code="));
    expect(withCode.length).toBe(1);
  });
});
describe("registerParticipant / resendParticipantCode — the per-IP budget (contract order and shape)", () => {
  /**
   * Consumes `n` units of the shared fixed-window IP budget (20 per hour per IP in this build)
   * with `n` register attempts from ONE guest. Every attempt passes body validation and the IP
   * check before any budget is consulted, so every one of them spends a unit: the first five
   * answer 202, the rest 429 on the guest's own issuance budget — but the IP units are spent
   * either way.
   */
  const burnIpBudget = async (api: Api, n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      const res = await api.post("/api/auth/participant/register", {
        email: `ip-flood-${i}@example.invalid`,
        password: STRONG_PASSWORD,
      });
      expect([202, 429]).toContain(res.status);
    }
  };

  it("answers 422, not 429, when the body is invalid and the IP budget is exhausted", async () => {
    const { api } = await startGuest();
    await burnIpBudget(api, 20);
    const res = await api.post("/api/auth/participant/register", {
      email: "not-an-address",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(422);
  });

  it("answers 403 NOT_GUEST, not 429, for a registered participant with an exhausted IP budget", async () => {
    const { api } = await startGuest();
    await burnIpBudget(api, 20);
    const account = await createParticipant();
    const participant = await loginParticipant(app, account);
    const res = await participant.post("/api/auth/participant/register", {
      email: GUEST_EMAIL,
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("NOT_GUEST");
  });

  it("answers 404 NO_PENDING_REGISTRATION, not 429, on resend with an exhausted IP budget", async () => {
    const { api } = await startGuest();
    await burnIpBudget(api, 20);
    // A different guest, nothing pending: the 404 must answer before the IP budget is consulted.
    const { api: fresh } = await startGuest();
    const res = await fresh.post("/api/auth/participant/resend", {});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NO_PENDING_REGISTRATION");
  });

  it("answers 429 VERIFICATION_LOCKED with Retry-After when the register IP budget is exhausted", async () => {
    const { api } = await startGuest();
    await burnIpBudget(api, 20);
    // A fresh guest with fresh budgets: only the exhausted IP budget can refuse this register.
    const { api: fresh } = await startGuest();
    const res = await fresh.post("/api/auth/participant/register", {
      email: "ip-flood-final@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("VERIFICATION_LOCKED");
    expect(Number(res.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });

  it("answers 429 VERIFICATION_LOCKED with Retry-After when the resend IP budget is exhausted", async () => {
    const { api } = await startGuest();
    const first = await api.post("/api/auth/participant/register", {
      email: GUEST_EMAIL,
      password: STRONG_PASSWORD,
    });
    expect(first.status).toBe(202); // one IP unit spent
    await ageLiveRegistration(120); // past the issuance cooldown — only the IP budget can refuse
    // Spend the remaining 19 units from another guest (the shared IP is what is limited).
    const { api: burner } = await startGuest();
    await burnIpBudget(burner, 19);
    // This guest issued exactly one code; its own budgets and the cooldown are clean.
    const res = await api.post("/api/auth/participant/resend", {});
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("VERIFICATION_LOCKED");
    expect(Number(res.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });
});
