import { Inject, Injectable } from "@nestjs/common";
import { FIELD_CRYPTO, FieldCrypto } from "../common/field-crypto";
import { AuditService } from "../audit/audit.service";
import { Prisma, type AssessmentVersion, type ContentApproval } from "@prisma/client";
import { approvalType, diffHashes, validateDocument } from "@masaha/assessment";
import type { Schemas } from "@masaha/contracts";
import { PrismaService } from "../db/prisma.service";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import { SEED_VERSION_IDS, contentHash } from "./seed-payload";
import { itemHashes } from "./item-hashes";

type Tx = Prisma.TransactionClient;
type Document = Record<string, unknown>;
function summary(v: AssessmentVersion) {
  return {
    versionId: v.id,
    status: v.status,
    contentHash: v.contentHash,
    basedOnVersionId: v.basedOnVersionId,
    createdAt: v.createdAt.toISOString(),
    publishedAt: v.publishedAt?.toISOString() ?? null,
  };
}
function envelope(v: AssessmentVersion) {
  return { versionId: v.id, status: v.status, contentHash: v.contentHash, payload: v.payload };
}
function hashes(doc: Document) {
  try {
    return itemHashes(doc);
  } catch {
    throw ProblemError.badRequest("invalid approval items");
  }
}
function items(
  v: AssessmentVersion & { approvals: ContentApproval[] },
  openNote: (note: string | null) => string | null,
): Schemas["ItemApproval"][] {
  const rows = new Map(v.approvals.map((a) => [a.itemKey, a]));
  return Object.entries(hashes(v.payload as Document)).map(([itemKey, itemHash]) => {
    const a = rows.get(itemKey);

    return {
      itemKey,
      itemHash,
      itemType: approvalType(itemKey),
      approvedItemHash: a?.contentHash ?? null,
      staleApproval: !!a && (a.invalidatedAt !== null || a.contentHash !== itemHash),
      approvalStatus: a?.contentHash === itemHash && !a.invalidatedAt ? "approved" : "experimental",
      approvedBy: a?.approvedById ?? null,
      approvedAt: a?.createdAt.toISOString() ?? null,
      note: openNote(a?.noteEnc ?? null),
    };
  });
}
@Injectable()
export class LifecycleService {
  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    @Inject(FIELD_CRYPTO) private readonly crypto: FieldCrypto,
  ) {}
  private readonly openNote = (note: string | null) => this.crypto.decryptNullable(note);
  private get mode() {
    return this.config.reviewBuild ? "review" : "participants";
  }
  private async version(id: string, tx: Tx = this.db) {
    const v = await tx.assessmentVersion.findUnique({
      where: { id },
      include: { approvals: { orderBy: { createdAt: "asc" } } },
    });
    if (!v) throw ProblemError.notFound("version");
    return v;
  }
  // All three draft writers acquire this lock before reading either content or approvals.
  private async draft(tx: Tx, id: string, precondition?: { match?: string | undefined }) {
    await tx.$queryRaw`SELECT id FROM clinical.assessment_version WHERE id=${id} FOR UPDATE`;
    const v = await this.version(id, tx);
    if (v.status !== "draft") throw ProblemError.conflict("not a draft", "VERSION_NOT_DRAFT");
    if (precondition) {
      const h = precondition.match;
      if (!h) throw ProblemError.of(428, "If-Match required");
      if (h !== v.contentHash && h !== `"${v.contentHash}"`)
        throw ProblemError.of(412, "version changed", "VERSION_CHANGED");
    }
    return v;
  }
  async list() {
    return {
      publishMode: this.mode,
      versions: (await this.db.assessmentVersion.findMany({ orderBy: { createdAt: "desc" } })).map(
        summary,
      ),
    };
  }
  async create(id: string, base: string, payload: Document) {
    hashes(payload);
    try {
      return summary(
        await this.db.assessmentVersion.create({
          data: {
            id,
            basedOnVersionId: base,
            payload: payload as Prisma.InputJsonObject,
            contentHash: contentHash(payload),
          },
        }),
      );
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError) {
        if (e.code === "P2002") throw ProblemError.conflict("version exists", "VERSION_EXISTS");
        if (e.code === "P2003") throw ProblemError.badRequest("unknown base version");
      }
      throw e;
    }
  }
  async detail(id: string) {
    const v = await this.version(id);
    return { ...summary(v), items: items(v, this.openNote) };
  }
  async payload(id: string) {
    return envelope(await this.version(id));
  }
  async replace(id: string, payload: Document, match?: string) {
    return this.db.$transaction(async (tx) => {
      const v = await this.draft(tx, id, { match });
      // A seed id must keep the hash the version seed checks on every deploy (contract 0.11.0-draft,
      // Upgrades): edit a successor draft based on it instead.
      if ((SEED_VERSION_IDS as readonly string[]).includes(id))
        throw ProblemError.conflict(
          "seed versions are immutable; create a successor draft",
          "SEED_VERSION_IMMUTABLE",
        );
      const before = hashes(v.payload as Document),
        after = hashes(payload);
      const changed = v.approvals
        .filter(
          (a) =>
            a.invalidatedAt === null &&
            (a.contentHash !== before[a.itemKey] || a.contentHash !== after[a.itemKey]),
        )
        .map((a) => a.id);
      if (changed.length)
        await tx.contentApproval.updateMany({
          where: { id: { in: changed } },
          data: { invalidatedAt: new Date() },
        });
      return envelope(
        await tx.assessmentVersion.update({
          where: { id },
          data: { payload: payload as Prisma.InputJsonObject, contentHash: contentHash(payload) },
        }),
      );
    });
  }
  async approve(
    id: string,
    key: string,
    hash: string,
    approved: boolean,
    actor: string,
    note?: string,
  ) {
    return this.db.$transaction(async (tx) => {
      const v = await this.draft(tx, id);
      const item = items(v, this.openNote).find((i) => i.itemKey === key);
      if (!item) throw ProblemError.notFound("item");
      if (item.itemHash !== hash) throw ProblemError.conflict("stale approval", "APPROVAL_STALE");
      await tx.contentApproval.deleteMany({ where: { assessmentVersionId: id, itemKey: key } });
      const a = approved
        ? await tx.contentApproval.create({
            data: {
              assessmentVersionId: id,
              itemKey: key,
              contentHash: hash,
              approvedById: actor,
              noteEnc: this.crypto.encryptNullable(note),
            },
          })
        : null;
      return {
        ...item,
        approvalStatus: a ? "approved" : "experimental",
        approvedItemHash: a?.contentHash ?? null,
        approvedBy: a?.approvedById ?? null,
        approvedAt: a?.createdAt.toISOString() ?? null,
        note: this.openNote(a?.noteEnc ?? null),
        staleApproval: false,
      };
    });
  }
  async diff(to: string, from: string) {
    if (!from) throw ProblemError.badRequest("against required");
    const [a, b] = await Promise.all([this.version(from), this.version(to)]);
    return {
      from,
      to,
      changes: diffHashes(
        hashes(a.payload as Document),
        hashes(b.payload as Document),
        a.payload as Document,
        b.payload as Document,
      ),
    };
  }
  private async findings(payload: unknown, tx: Tx) {
    // Compare only consent definitions (never identity data) from every version ever published.
    const history = await tx.$queryRaw<
      { consentKey: string; textVersion: string; title: string; body: string }[]
    >`
      SELECT DISTINCT c->>'consentKey' AS "consentKey", c->>'textVersion' AS "textVersion", c->>'title' AS title, c->>'body' AS body
      FROM clinical.assessment_version v CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(v.payload->'consents')='array' THEN v.payload->'consents' ELSE '[]'::jsonb END) c
      WHERE v.published_at IS NOT NULL`;
    return validateDocument(payload, history);
  }
  async validate(id: string) {
    return this.findings((await this.version(id)).payload, this.db);
  }
  async publish(id: string, match?: string, actorAccountId?: string) {
    return this.db.$transaction(async (tx) => {
      // Serialize the active pointer even if there is not an active row yet.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(714004)`;
      const v = await this.draft(tx, id, { match });
      const validation = await this.findings(v.payload, tx);
      const experimental = items(v, this.openNote)
        .filter((i) => i.approvalStatus !== "approved")
        .map((i) => i.itemKey);
      if (!validation.ok || (this.mode === "participants" && experimental.length))
        throw new ProblemError({
          type: "about:blank",
          title: "publish blocked",
          status: 409,
          code: "PUBLISH_BLOCKED",
          items: this.mode === "participants" ? experimental : [],
          ...(!validation.ok ? { detail: validation.errors.map((e) => e.message).join("; ") } : {}),
        });
      const now = new Date();
      await tx.assessmentVersion.updateMany({
        where: { status: "published" },
        data: { status: "retired", retiredAt: now },
      });
      // Who published which version, committed with the publication itself (ARENA-012b).
      await this.audit.record("version.published", {
        tx,
        ...(actorAccountId ? { accountId: actorAccountId } : {}),
        target: id,
      });
      return {
        ...summary(
          await tx.assessmentVersion.update({
            where: { id },
            data: { status: "published", publishedAt: now },
          }),
        ),
        publishMode: this.mode,
        experimentalItems: experimental.length,
      };
    });
  }
}
