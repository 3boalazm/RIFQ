import { GuestLockService } from "../common/guest-lock";
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { STAFF_ROLES } from "@masaha/assessment";
import type { Prisma } from "@prisma/client";
import type { AuthContext } from "../auth/auth-context";
import { CONFIG, type AppConfig } from "../config";
import { ProblemError } from "../common/problem";
import { PrismaService } from "../db/prisma.service";
import { VersionsService } from "../versions/versions.service";

const PUBLISH_LOCK = 714004;
const CONTENT_LANGUAGE = "ar";
const KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const DAY = 86_400_000;
const LIMIT = 92;

type Obj = Record<string, unknown>;
type ArticleContent = {
  key: string;
  title: string;
  language: string;
  stage: number | null;
  faith: string | null;
  readingMinutes: number;
  paragraphs: (string | null)[];
};
type VersionContent = { id: string; payload: Record<string, unknown> };
type TrackingSettings = { timeZone: string; startedOn: string };
type ReadRow = {
  id: string;
  versionId: string;
  articleKey: string;
  readAt: Date;
  localDate: Date;
};

@Injectable()
export class LibraryService {
  constructor(
    private readonly accountLock: GuestLockService,
    private readonly prisma: PrismaService,
    private readonly versions: VersionsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private gate(auth: AuthContext): void {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    if (auth.roles.some((r) => (STAFF_ROLES as readonly string[]).includes(r))) {
      throw ProblemError.participantOnly();
    }
    if (!auth.emailVerified) throw ProblemError.emailVerificationRequired();
    if (auth.pendingConsents.length) throw ProblemError.consentsRequired();
  }

  async library(auth: AuthContext) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    const version = await this.versions.active();
    const faith = await this.effectiveFaith(this.prisma, auth.accountId, version.payload);
    const stage = await this.latestStage(this.prisma, auth.subjectId);
    const settings = await this.settings(auth.subjectId);
    const lastReadMap = new Map<string, string>();
    if (settings) {
      const rows = await this.prisma.$queryRaw<
        { articleKey: string; lastReadOn: Date }[]
      >`SELECT article_key AS "articleKey", MAX(local_date) AS "lastReadOn" FROM clinical.reading_log WHERE subject_id = ${auth.subjectId}::uuid GROUP BY article_key`;
      for (const r of rows) lastReadMap.set(r.articleKey, isoDate(r.lastReadOn));
    }
    const visible = articlesOf(version.payload).filter((a) => isVisible(a, faith));
    return {
      versionId: version.id,
      approvalStatus: "experimental" as const,
      stage,
      articles: visible.map((a) =>
        summaryOf(a, settings ? (lastReadMap.get(a.key) ?? null) : null),
      ),
    };
  }

  async daily(auth: AuthContext) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    const settings = await this.settings(auth.subjectId);
    if (!settings) {
      const version = await this.versions.active();
      return { versionId: version.id, localDate: null, article: null };
    }
    return this.accountLock.run(auth, async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${PUBLISH_LOCK}::bigint)`;
      const version = await this.versions.activeIn(tx);
      await this.lockSelfGuided(tx, auth.subjectId);
      const today = localDate(new Date(), settings.timeZone);
      const todayDate = dateOnly(today);
      const stage = await this.latestStage(tx, auth.subjectId);
      const stageCol = stage ?? 0;
      const faith = await this.effectiveFaith(tx, auth.accountId, version.payload);
      const candidates = articlesOf(version.payload).filter(
        (a) =>
          isVisible(a, faith) &&
          isAvailable(a) &&
          a.readingMinutes >= 2 &&
          a.readingMinutes <= 3 &&
          (a.stage === null || (stage !== null && a.stage === stage)),
      );

      const stored = await tx.$queryRaw<
        { articleKey: string }[]
      >`SELECT article_key AS "articleKey" FROM clinical.daily_pick WHERE subject_id = ${auth.subjectId}::uuid AND local_date = ${todayDate}::date AND version_id = ${version.id} AND stage = ${stageCol} AND faith = ${faith}`;
      const storedKey = stored[0]?.articleKey;
      const storedArticle = storedKey ? candidates.find((a) => a.key === storedKey) : undefined;
      if (storedArticle) {
        const lastReadOn = await this.lastReadOn(tx, auth.subjectId, storedArticle.key);
        return {
          versionId: version.id,
          localDate: today,
          article: summaryOf(storedArticle, lastReadOn),
        };
      }

      if (candidates.length === 0) {
        return { versionId: version.id, localDate: today, article: null };
      }

      const readBeforeTodayRows = await tx.$queryRaw<
        { articleKey: string }[]
      >`SELECT DISTINCT article_key AS "articleKey" FROM clinical.reading_log WHERE subject_id = ${auth.subjectId}::uuid AND recorded_at < ((${today} || ' 00:00:00')::timestamp AT TIME ZONE ${settings.timeZone})`;
      const readBeforeToday = new Set(
        readBeforeTodayRows.map((r: { articleKey: string }) => r.articleKey),
      );
      const unread = candidates.filter((a) => !readBeforeToday.has(a.key));
      const pool = (unread.length > 0 ? unread : candidates)
        .slice()
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const digest = createHash("sha256").update(`${auth.subjectId}:${today}`).digest("hex");
      const pickIndex = Number(BigInt(`0x${digest}`) % BigInt(pool.length));
      const chosen = pool[pickIndex]!;

      await tx.$executeRaw`INSERT INTO clinical.daily_pick (subject_id, local_date, version_id, stage, faith, article_key) VALUES (${auth.subjectId}::uuid, ${todayDate}::date, ${version.id}, ${stageCol}, ${faith}, ${chosen.key}) ON CONFLICT (subject_id, local_date, version_id, stage, faith) DO NOTHING`;
      const persisted = await tx.$queryRaw<
        { articleKey: string }[]
      >`SELECT article_key AS "articleKey" FROM clinical.daily_pick WHERE subject_id = ${auth.subjectId}::uuid AND local_date = ${todayDate}::date AND version_id = ${version.id} AND stage = ${stageCol} AND faith = ${faith}`;
      const winningKey = persisted[0]?.articleKey ?? chosen.key;
      const picked = candidates.find((a) => a.key === winningKey) ?? chosen;
      const lastReadOn = await this.lastReadOn(tx, auth.subjectId, picked.key);
      return {
        versionId: version.id,
        localDate: today,
        article: summaryOf(picked, lastReadOn),
      };
    });
  }

  async article(auth: AuthContext, articleKey: string) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    if (!KEY.test(articleKey)) throw ProblemError.notFound("article");
    const version = await this.versions.active();
    const faith = await this.effectiveFaith(this.prisma, auth.accountId, version.payload);
    const article = articlesOf(version.payload).find(
      (a) => a.key === articleKey && isVisible(a, faith) && isAvailable(a),
    );
    if (!article) throw ProblemError.notFound("article");
    return {
      versionId: version.id,
      approvalStatus: "experimental" as const,
      key: article.key,
      title: article.title,
      language: article.language,
      stage: article.stage,
      faith: article.faith,
      readingMinutes: article.readingMinutes,
      paragraphs: article.paragraphs,
    };
  }

  async reads(auth: AuthContext, from: unknown, to: unknown) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    const range = dateRange(from, to);
    if (!(await this.settings(auth.subjectId))) return { reads: [] };
    const rows = await this.prisma.$queryRaw<
      ReadRow[]
    >`SELECT id, version_id AS "versionId", article_key AS "articleKey", read_at AS "readAt", local_date AS "localDate" FROM clinical.reading_log WHERE subject_id = ${auth.subjectId}::uuid AND local_date BETWEEN ${dateOnly(range.from)}::date AND ${dateOnly(range.to)}::date ORDER BY read_at DESC, id DESC`;
    const versions = await this.versionsFor(rows.map((r: ReadRow) => r.versionId));
    return {
      reads: rows.map((r: ReadRow) => {
        const article = articlesOf(versions.get(r.versionId) ?? {}).find(
          (a) => a.key === r.articleKey,
        );
        return {
          readId: r.id,
          versionId: r.versionId,
          article: { key: r.articleKey, title: article?.title ?? r.articleKey },
          readAt: r.readAt.toISOString(),
          localDate: isoDate(r.localDate),
        };
      }),
    };
  }

  async recordRead(auth: AuthContext, body: unknown) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    const settings = await this.requireSettings(auth.subjectId);
    const input = bodyObject(body, ["versionId", "articleKey", "readAt"]);
    const fields: string[] = [];
    if (!nonempty(input.versionId)) fields.push("/versionId");
    if (!KEY.test(string(input.articleKey))) fields.push("/articleKey");
    if (!strictInstant(input.readAt)) fields.push("/readAt");
    if (fields.length) throw invalidRequest(fields);
    const readAt = new Date(input.readAt as string);
    assertWindow(readAt, settings);
    const day = localDate(readAt, settings.timeZone);
    const dayDate = dateOnly(day);

    const { created, row } = await this.accountLock.run(
      auth,
      async (tx: Prisma.TransactionClient) => {
        const version = await this.lockedVersion(tx, input.versionId as string);
        const faith = await this.effectiveFaith(tx, auth.accountId, version.payload);
        const article = articlesOf(version.payload).find(
          (a) => a.key === input.articleKey && isVisible(a, faith) && isAvailable(a),
        );
        if (!article) throw contentInvalid(["/articleKey"]);
        await this.lockSelfGuided(tx, auth.subjectId);
        const inserted = await tx.$queryRaw<
          ReadRow[]
        >`INSERT INTO clinical.reading_log (subject_id, version_id, article_key, read_at, local_date) VALUES (${auth.subjectId}::uuid, ${version.id}, ${article.key}, ${readAt}, ${dayDate}::date) ON CONFLICT (subject_id, article_key, local_date) DO NOTHING RETURNING id, version_id AS "versionId", article_key AS "articleKey", read_at AS "readAt", local_date AS "localDate"`;
        if (inserted[0]) return { created: true, row: inserted[0] };
        const existing = await tx.$queryRaw<
          ReadRow[]
        >`SELECT id, version_id AS "versionId", article_key AS "articleKey", read_at AS "readAt", local_date AS "localDate" FROM clinical.reading_log WHERE subject_id = ${auth.subjectId}::uuid AND article_key = ${article.key} AND local_date = ${dayDate}::date`;
        if (!existing[0]) throw new Error("reading_log conflict returned no existing row");
        return { created: false, row: existing[0] };
      },
    );

    const recordVersion = await this.versions.byId(row.versionId);
    const article = articlesOf(recordVersion?.payload ?? {}).find((a) => a.key === row.articleKey);
    return {
      created,
      read: {
        readId: row.id,
        versionId: row.versionId,
        article: { key: row.articleKey, title: article?.title ?? row.articleKey },
        readAt: row.readAt.toISOString(),
        localDate: isoDate(row.localDate),
      },
    };
  }

  private async lockedVersion(
    tx: Prisma.TransactionClient,
    requested: string,
  ): Promise<VersionContent> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${PUBLISH_LOCK}::bigint)`;
    const active = await this.versions.activeIn(tx);
    if (active.id !== requested) {
      throw new ProblemError({
        type: "about:blank",
        title: "content version is stale",
        status: 409,
        code: "CONTENT_VERSION_STALE",
        currentVersionId: active.id,
      } as never);
    }
    return active;
  }

  private async assertSelfGuided(subjectId: string): Promise<void> {
    const row = await this.prisma.subjectPathway.findUnique({
      where: { subjectId },
      select: { state: true },
    });
    if (row?.state === "REFERRAL_ACTIVE") throw ProblemError.pathwayReferralActive();
  }

  private async lockSelfGuided(tx: Prisma.TransactionClient, subjectId: string): Promise<void> {
    await tx.$executeRaw`INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES (${subjectId}::uuid, 'SELF_GUIDED', now()) ON CONFLICT (subject_id) DO NOTHING`;
    const rows = await tx.$queryRaw<
      { subject_id: string; state: string }[]
    >`SELECT subject_id, state FROM clinical.subject_pathway WHERE subject_id = ${subjectId}::uuid FOR SHARE`;
    if (rows[0]?.state === "REFERRAL_ACTIVE") throw ProblemError.pathwayReferralActive();
  }

  private async effectiveFaith(
    db: PrismaService | Prisma.TransactionClient,
    accountId: string,
    payload: Record<string, unknown>,
  ): Promise<string> {
    const stored = await db.$queryRaw<
      { faith: string | null }[]
    >`SELECT faith FROM identity.account WHERE id = ${accountId}::uuid`;
    const storedFaith = stored[0]?.faith ?? null;
    const options = faithOptionsOf(payload);
    return storedFaith && options.includes(storedFaith) ? storedFaith : "islam";
  }

  private async latestStage(
    db: PrismaService | Prisma.TransactionClient,
    subjectId: string,
  ): Promise<number | null> {
    const rows = await db.$queryRaw<
      { stage: number }[]
    >`SELECT cp.stage FROM clinical.assessment_attempt aa JOIN clinical.case_profile cp ON cp.attempt_id = aa.id WHERE aa.subject_id = ${subjectId}::uuid AND aa.status = 'submitted' AND aa.is_mock = false ORDER BY aa.completed_at DESC NULLS LAST, aa.started_at DESC, aa.id DESC LIMIT 1`;
    const stage = rows[0]?.stage;
    return typeof stage === "number" && stage >= 1 && stage <= 3 ? stage : null;
  }

  private async lastReadOn(
    db: PrismaService | Prisma.TransactionClient,
    subjectId: string,
    articleKey: string,
  ): Promise<string | null> {
    const rows = await db.$queryRaw<
      { lastReadOn: Date | null }[]
    >`SELECT MAX(local_date) AS "lastReadOn" FROM clinical.reading_log WHERE subject_id = ${subjectId}::uuid AND article_key = ${articleKey}`;
    return rows[0]?.lastReadOn ? isoDate(rows[0].lastReadOn) : null;
  }

  private async settings(subjectId: string): Promise<TrackingSettings | null> {
    const row = await this.prisma.trackingSettings.findUnique({ where: { subjectId } });
    return row ? { timeZone: row.timeZone, startedOn: isoDate(row.startedOn) } : null;
  }

  private async requireSettings(subjectId: string): Promise<TrackingSettings> {
    const settings = await this.settings(subjectId);
    if (!settings)
      throw ProblemError.conflict("set the tracking time zone first", "TIME_ZONE_REQUIRED");
    return settings;
  }

  private async versionsFor(ids: string[]): Promise<Map<string, Record<string, unknown>>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const rows = await this.prisma.assessmentVersion.findMany({
      where: { id: { in: unique } },
      select: { id: true, payload: true },
    });
    return new Map(
      rows.map((r: { id: string; payload: unknown }) => [
        r.id,
        r.payload as Record<string, unknown>,
      ]),
    );
  }
}

function asObject(value: unknown): Obj {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {};
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function faithOptionsOf(payload: Record<string, unknown>): string[] {
  const emergency = asObject(payload.emergency);
  return array(emergency.faithOptions)
    .map((v) => String(asObject(v).key ?? ""))
    .filter(Boolean);
}
function articlesOf(payload: Record<string, unknown>): ArticleContent[] {
  return array(payload.articles).map((v) => {
    const x = asObject(v);
    return {
      key: String(x.key ?? ""),
      title: String(x.title ?? ""),
      language: String(x.language ?? ""),
      stage: typeof x.stage === "number" ? x.stage : null,
      faith: typeof x.faith === "string" ? x.faith : null,
      readingMinutes: typeof x.readingMinutes === "number" ? x.readingMinutes : 0,
      paragraphs: array(x.paragraphs).map((p) => (typeof p === "string" ? p : null)),
    };
  });
}
function isVisible(article: ArticleContent, effectiveFaith: string): boolean {
  return (
    article.language === CONTENT_LANGUAGE &&
    (article.faith === null || article.faith === effectiveFaith)
  );
}
function isAvailable(article: ArticleContent): boolean {
  return article.paragraphs.some((p) => p !== null);
}
function summaryOf(article: ArticleContent, lastReadOn: string | null) {
  return {
    key: article.key,
    title: article.title,
    language: article.language,
    stage: article.stage,
    faith: article.faith,
    readingMinutes: article.readingMinutes,
    available: isAvailable(article),
    lastReadOn,
  };
}
function bodyObject(value: unknown, allowed: string[]): Obj {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidRequest(["/"]);
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw invalidRequest(["/"]);
  return value as Obj;
}
function string(v: unknown): string {
  return typeof v === "string" ? v : "";
}
function nonempty(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}
function invalidRequest(fields: string[]): ProblemError {
  return ProblemError.of(
    400,
    "request validation failed",
    undefined,
    `invalid: ${fields.join(", ")}`,
  );
}
function contentInvalid(fields: string[]): ProblemError {
  return new ProblemError({
    type: "about:blank",
    title: "content key invalid",
    status: 422,
    code: "CONTENT_KEY_INVALID",
    fields,
  } as never);
}
function calendarDate(y: number, m: number, d: number): boolean {
  return m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}
function strictDate(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return !!m && calendarDate(+m[1]!, +m[2]!, +m[3]!);
}
function strictInstant(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?([Zz]|[+-](\d{2}):(\d{2}))$/.exec(
      v,
    );
  return (
    !!m &&
    calendarDate(+m[1]!, +m[2]!, +m[3]!) &&
    +m[4]! <= 23 &&
    +m[5]! <= 59 &&
    +m[6]! <= 59 &&
    (!m[9] || (+m[9]! <= 23 && +m[10]! <= 59)) &&
    !Number.isNaN(Date.parse(v))
  );
}
function dateRange(from: unknown, to: unknown): { from: string; to: string } {
  if (!strictDate(from) || !strictDate(to))
    throw ProblemError.unprocessable("invalid date range", "RANGE_INVALID");
  const a = dateOnly(from);
  const b = dateOnly(to);
  if (b < a || (b.getTime() - a.getTime()) / DAY >= LIMIT)
    throw ProblemError.unprocessable("invalid date range", "RANGE_INVALID");
  return { from, to };
}
function dateOnly(v: string | Date): Date {
  return typeof v === "string"
    ? new Date(`${v}T00:00:00.000Z`)
    : new Date(`${isoDate(v)}T00:00:00.000Z`);
}
function isoDate(v: Date): string {
  return v.toISOString().slice(0, 10);
}
function localDate(instant: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}
function assertWindow(instant: Date, settings: TrackingSettings): void {
  const t = instant.getTime();
  const now = Date.now();
  if (
    t < now - 7 * DAY ||
    t > now + 5 * 60_000 ||
    localDate(instant, settings.timeZone) < settings.startedOn
  )
    throw ProblemError.unprocessable("time is out of range", "OCCURRED_AT_OUT_OF_RANGE");
}
