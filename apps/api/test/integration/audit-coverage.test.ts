import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";
import {
  bootApp,
  createParticipant,
  loginParticipant,
  resetDatabase,
  sql,
  type ApiClient,
} from "./harness";
import { seedVersion } from "./seed";
import { RateLimiter } from "../../src/auth/rate-limit";
import { LifecycleService } from "../../src/versions/lifecycle.service";
import { ExportService } from "../../src/privacy/export.service";

/**
 * ARENA-012b — the audit coverage list (docs/security/audit-coverage.md) is the code's list, and
 * the events added by 012b record who and which id, never content: no share token, no report,
 * no export body. Participants mode (the share and export events) and review mode (publish).
 */
const ROOT = path.resolve(__dirname, "../../../..");

function codeActions(): string[] {
  const source = readFileSync(path.join(ROOT, "apps/api/src/audit/audit.service.ts"), "utf8");
  const union = source.slice(
    source.indexOf("export type AuditAction"),
    source.indexOf(";", source.indexOf("export type AuditAction")),
  );
  return [...union.matchAll(/"([a-z_.]+)"/g)].map((m) => m[1]!).sort();
}

function documentedActions(): string[] {
  const doc = readFileSync(path.join(ROOT, "docs/security/audit-coverage.md"), "utf8");
  return [...doc.matchAll(/^\| `([a-z_.]+)` \|/gm)].map((m) => m[1]!).sort();
}

describe("the coverage list matches the code", () => {
  it("every AuditAction is documented, and nothing documented is missing from the code", () => {
    expect(documentedActions()).toEqual(codeActions());
  });

  it("raw audit writes outside AuditService use only listed actions", () => {
    const listed = new Set(codeActions());
    for (const file of [
      "src/cli/owner-create.ts",
      "src/cli/guest-purge.ts",
      "src/privacy/restore-gate.ts",
    ]) {
      const source = readFileSync(path.join(ROOT, "apps/api", file), "utf8");
      for (const m of source.matchAll(/action: "([a-z_.]+)"/g))
        expect(listed, file).toContain(m[1]);
    }
  });
});

describe("participant events (participants mode)", () => {
  let app: INestApplication;
  let api: ApiClient;
  let accountId: string;

  beforeAll(async () => {
    await resetDatabase();
    app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(async () => {
    await seedVersion();
    app.get(RateLimiter).reset();
    const p = await createParticipant();
    accountId = p.accountId;
    api = await loginParticipant(app, p);
    const current = await api.get("/api/consents/current");
    for (const consent of current.body) {
      await api.post("/api/consents", {
        consentKey: consent.consentKey,
        textVersion: consent.textVersion,
        accepted: true,
      });
    }
  });

  const rows = async (action: string) =>
    (await sql(
      `SELECT account_id, target, metadata FROM identity.audit_log WHERE action = $1 AND account_id = $2::uuid`,
      [action, accountId],
    )) as { account_id: string; target: string | null; metadata: unknown }[];

  it("share created and revoked: the share id and lifetime only, never the token", async () => {
    const created = await api.post("/api/participant/report/shares", { expiresInDays: 7 });
    expect(created.status).toBe(201);
    const token = created.body.token as string;
    const shareId = created.body.shareId as string;
    const made = await rows("report.share.created");
    expect(made).toEqual([
      { account_id: accountId, target: shareId, metadata: { expiresInDays: 7 } },
    ]);

    expect((await api.del(`/api/participant/report/shares/${shareId}`)).status).toBe(200);
    // A second revoke of the same link changes nothing and records nothing.
    expect((await api.del(`/api/participant/report/shares/${shareId}`)).status).toBe(200);
    expect(await rows("report.share.revoked")).toEqual([
      { account_id: accountId, target: shareId, metadata: null },
    ]);

    const all = JSON.stringify(await sql(`SELECT * FROM identity.audit_log`));
    expect(all).not.toContain(token);
  });

  it("export: who exported, nothing of the export", async () => {
    const res = await api.get("/api/participant/data-export");
    expect(res.status).toBe(200);
    expect(await rows("privacy.export")).toEqual([
      { account_id: accountId, target: null, metadata: null },
    ]);
    const all = JSON.stringify(await sql(`SELECT * FROM identity.audit_log`));
    expect(all).not.toContain(res.body.account.email);
  });

  it("a deletion that commits after the export's snapshot wins: 401, no export body, no audit row", async () => {
    const exportsBefore = (
      await sql(`SELECT 1 FROM identity.audit_log WHERE action = 'privacy.export'`)
    ).length;
    const service = app.get(ExportService) as unknown as {
      build: (...a: unknown[]) => Promise<unknown>;
    };
    const original = service.build.bind(service);
    const spy = vi.spyOn(service, "build").mockImplementation(async (...args: unknown[]) => {
      const data = await original(...args);
      // The account goes away between the snapshot and the audit write.
      await sql(`DELETE FROM identity.account WHERE id = $1::uuid`, [accountId]);
      return data;
    });
    try {
      const res = await api.get("/api/participant/data-export");
      expect(res.status).toBe(401);
      expect(res.body).not.toHaveProperty("account");
      expect(res.headers["content-disposition"]).toBeUndefined();
      expect(
        await sql(`SELECT 1 FROM identity.audit_log WHERE action = 'privacy.export'`),
      ).toHaveLength(exportsBefore);
    } finally {
      spy.mockRestore();
    }
  });

  it("a refused export (429) records nothing", async () => {
    for (let i = 0; i < 10; i += 1) await api.get("/api/participant/data-export");
    const before = (await rows("privacy.export")).length;
    expect((await api.get("/api/participant/data-export")).status).toBe(429);
    expect((await rows("privacy.export")).length).toBe(before);
  });
});

describe("version published (review mode)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    await resetDatabase();
    app = await bootApp(undefined, { env: { REVIEW_BUILD: "true" } });
    await seedVersion();
  });
  afterAll(async () => {
    await app?.close();
  });

  it("records the publisher and the version id, committed with the publication", async () => {
    const actor = await createParticipant();
    const base = (
      await sql(`SELECT payload FROM clinical.assessment_version WHERE id = 'assessment-v0'`)
    )[0] as {
      payload: Record<string, unknown>;
    };
    const lifecycle = app.get(LifecycleService);
    const draft = await lifecycle.create(
      "assessment-audit",
      "assessment-v0",
      base.payload as never,
    );
    await lifecycle.publish("assessment-audit", draft.contentHash, actor.accountId);
    expect(
      await sql(
        `SELECT account_id, target, metadata FROM identity.audit_log WHERE action = 'version.published'`,
      ),
    ).toEqual([{ account_id: actor.accountId, target: "assessment-audit", metadata: null }]);

    // A refused publish (no longer a draft) records nothing.
    await expect(
      lifecycle.publish("assessment-audit", draft.contentHash, actor.accountId),
    ).rejects.toThrow();
    expect(
      await sql(`SELECT 1 FROM identity.audit_log WHERE action = 'version.published'`),
    ).toHaveLength(1);
  });
});
