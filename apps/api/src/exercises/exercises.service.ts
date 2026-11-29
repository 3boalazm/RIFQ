import { GuestLockService } from "../common/guest-lock";
import { Inject, Injectable } from "@nestjs/common";
import { STAFF_ROLES } from "@masaha/assessment";
import type { Prisma } from "@prisma/client";
import type { AuthContext } from "../auth/auth-context";
import { CONFIG, type AppConfig } from "../config";
import { ProblemError } from "../common/problem";
import { PrismaService } from "../db/prisma.service";
import { VersionsService } from "../versions/versions.service";

const PUBLISH_LOCK = 714004;
const KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const DAY = 86_400_000;
const LIMIT = 92;

type Obj = Record<string, unknown>;
type Step = { index: number; text: string | null; hasIllustration?: boolean };
type ExerciseContent = { key: string; title: string; steps: Step[]; timerSeconds: number | null };
type EmergencyContent = { key: string; kind: string; title: string; [key: string]: unknown };
type VersionContent = { id: string; payload: Record<string, unknown> };
type TrackingSettings = { timeZone: string; startedOn: string };
type SessionRow = {
  id: string;
  versionId: string;
  exerciseKey: string;
  startedAt: Date;
  endedAt: Date;
  localDate: Date;
  completedSteps: number;
};
type AdherenceRow = Pick<SessionRow, "versionId" | "exerciseKey" | "completedSteps" | "localDate">;
type UseRow = {
  id: string;
  versionId: string;
  toolKey: string;
  cravingBefore: number;
  cravingAfter: number | null;
  startedAt: Date;
  endedAt: Date;
  localDate: Date;
};

@Injectable()
export class ExercisesService {
  constructor(
    private readonly accountLock: GuestLockService,
    private readonly prisma: PrismaService,
    private readonly versions: VersionsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private gate(auth: AuthContext, verified = true): void {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    if (auth.roles.some((r) => (STAFF_ROLES as readonly string[]).includes(r))) {
      throw ProblemError.participantOnly();
    }
    if (verified && !auth.emailVerified) throw ProblemError.emailVerificationRequired();
    if (auth.pendingConsents.length) throw ProblemError.consentsRequired();
  }

  async library(auth: AuthContext) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    const version = await this.versions.active();
    return {
      versionId: version.id,
      approvalStatus: "experimental" as const,
      exercises: exercisesOf(version.payload).map((x) => ({
        ...x,
        available: x.steps.some((s) => s.text !== null),
      })),
    };
  }

  async sessions(auth: AuthContext, from: unknown, to: unknown) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    const range = dateRange(from, to);
    const settings = await this.settings(auth.subjectId);
    if (!settings) return { sessions: [] };
    const rows = await this.prisma.$queryRaw<
      SessionRow[]
    >`SELECT id, version_id AS "versionId", exercise_key AS "exerciseKey", started_at AS "startedAt", ended_at AS "endedAt", local_date AS "localDate", completed_steps AS "completedSteps" FROM clinical.exercise_session WHERE subject_id = ${auth.subjectId}::uuid AND local_date BETWEEN ${dateOnly(range.from)}::date AND ${dateOnly(range.to)}::date ORDER BY started_at DESC, id DESC`;
    const versions = await this.versionsFor(rows.map((r: SessionRow) => r.versionId));
    return {
      sessions: rows.map((r: SessionRow) => {
        const exercise = exercisesOf(versions.get(r.versionId) ?? {}).find(
          (x) => x.key === r.exerciseKey,
        );
        return {
          sessionId: r.id,
          versionId: r.versionId,
          exercise: { key: r.exerciseKey, title: exercise?.title ?? r.exerciseKey },
          startedAt: r.startedAt.toISOString(),
          endedAt: r.endedAt.toISOString(),
          localDate: isoDate(r.localDate),
          completedSteps: r.completedSteps,
          completed: !!exercise && r.completedSteps === exercise.steps.length,
        };
      }),
    };
  }

  async recordSession(auth: AuthContext, body: unknown) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    const settings = await this.requireSettings(auth.subjectId);
    const input = bodyObject(body, [
      "versionId",
      "exerciseKey",
      "startedAt",
      "endedAt",
      "completedSteps",
    ]);
    const fields: string[] = [];
    if (!nonempty(input.versionId)) fields.push("/versionId");
    if (!KEY.test(string(input.exerciseKey))) fields.push("/exerciseKey");
    if (!strictInstant(input.startedAt)) fields.push("/startedAt");
    if (!strictInstant(input.endedAt)) fields.push("/endedAt");
    if (!integer(input.completedSteps, 0, 50)) fields.push("/completedSteps");
    if (fields.length) throw invalidRequest(fields);
    const startedAt = new Date(input.startedAt as string);
    const endedAt = new Date(input.endedAt as string);
    assertWindow(startedAt, settings);
    assertWindow(endedAt, settings);
    if (endedAt < startedAt)
      throw ProblemError.unprocessable("session time is out of range", "OCCURRED_AT_OUT_OF_RANGE");

    const row = await this.accountLock.run(auth, async (tx: Prisma.TransactionClient) => {
      const version = await this.lockedVersion(tx, input.versionId as string);
      const exercise = exercisesOf(version.payload).find((e) => e.key === input.exerciseKey);
      if (!exercise || exercise.steps.every((step) => step.text === null))
        throw contentInvalid(["/exerciseKey"]);
      if ((input.completedSteps as number) > exercise.steps.length)
        throw contentInvalid(["/completedSteps"]);
      await this.lockSelfGuided(tx, auth.subjectId);
      const created = await tx.$queryRaw<
        SessionRow[]
      >`INSERT INTO clinical.exercise_session (subject_id, version_id, exercise_key, started_at, ended_at, local_date, completed_steps) VALUES (${auth.subjectId}::uuid, ${version.id}, ${exercise.key}, ${startedAt}, ${endedAt}, ${dateOnly(localDate(startedAt, settings.timeZone))}::date, ${input.completedSteps as number}) RETURNING id, version_id AS "versionId", exercise_key AS "exerciseKey", started_at AS "startedAt", ended_at AS "endedAt", local_date AS "localDate", completed_steps AS "completedSteps"`;
      const inserted = created[0];
      if (!inserted) throw new Error("insert returned no row");
      return inserted;
    });
    const exercise = exercisesOf((await this.versions.byId(row.versionId))?.payload ?? {}).find(
      (e) => e.key === row.exerciseKey,
    );
    return {
      sessionId: row.id,
      versionId: row.versionId,
      exercise: { key: row.exerciseKey, title: exercise?.title ?? row.exerciseKey },
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt.toISOString(),
      localDate: isoDate(row.localDate),
      completedSteps: row.completedSteps,
      completed: !!exercise && row.completedSteps === exercise.steps.length,
    };
  }

  async adherence(auth: AuthContext) {
    this.gate(auth);
    await this.assertSelfGuided(auth.subjectId);
    const settings = await this.settings(auth.subjectId);
    if (!settings)
      return {
        timeZone: null,
        today: null,
        completedSessionsLast7Days: 0,
        completedSessionsLast28Days: 0,
        activeDaysLast7Days: 0,
        activeDaysLast28Days: 0,
      };
    const today = localDate(new Date(), settings.timeZone);
    const todayDate = dateOnly(today);
    const started = dateOnly(settings.startedOn);
    const from28 = new Date(Math.max(started.getTime(), todayDate.getTime() - 27 * DAY));
    const rows = await this.prisma.$queryRaw<
      Array<Pick<SessionRow, "versionId" | "exerciseKey" | "completedSteps" | "localDate">>
    >`SELECT version_id AS "versionId", exercise_key AS "exerciseKey", completed_steps AS "completedSteps", local_date AS "localDate" FROM clinical.exercise_session WHERE subject_id = ${auth.subjectId}::uuid AND local_date BETWEEN ${from28}::date AND ${todayDate}::date`;
    const byVersion = await this.versionsFor(rows.map((r: AdherenceRow) => r.versionId));
    const completed = rows.filter((r: AdherenceRow) => {
      const exercise = exercisesOf(byVersion.get(r.versionId) ?? {}).find(
        (e) => e.key === r.exerciseKey,
      );
      return !!exercise && r.completedSteps === exercise.steps.length && exercise.steps.length > 0;
    });
    const last7 = new Date(Math.max(started.getTime(), todayDate.getTime() - 6 * DAY));
    const recent7 = completed.filter((r: AdherenceRow) => r.localDate >= last7);
    return {
      timeZone: settings.timeZone,
      today,
      completedSessionsLast7Days: recent7.length,
      completedSessionsLast28Days: completed.length,
      activeDaysLast7Days: new Set(recent7.map((r: AdherenceRow) => isoDate(r.localDate))).size,
      activeDaysLast28Days: new Set(completed.map((r: AdherenceRow) => isoDate(r.localDate))).size,
    };
  }

  async emergencyTools(auth: AuthContext) {
    this.gate(auth, false);
    const version = await this.versions.active();
    const content = emergencyOf(version.payload);
    const stored = await this.prisma.$queryRaw<
      { faith: string }[]
    >`SELECT faith FROM identity.account WHERE id = ${auth.accountId}::uuid`;
    const storedFaith = stored[0]?.faith;
    const offered = content.faithOptions.some((x) => x.key === storedFaith);
    const faith = offered ? storedFaith! : "islam";
    return {
      versionId: version.id,
      approvalStatus: "experimental" as const,
      faith,
      tools: content.tools.map((tool) => {
        if (tool.kind === "faith") {
          const variants = asObject(tool.faithVariants);
          const variant = asObject(variants[faith]);
          return {
            key: tool.key,
            kind: "faith" as const,
            title: tool.title,
            steps: stepsOf(variant.steps),
            faith,
          };
        }
        if (tool.kind === "breathing")
          return {
            key: tool.key,
            kind: "breathing" as const,
            title: tool.title,
            steps: stepsOf(tool.steps),
            breathing: tool.breathing ?? null,
          };
        return {
          key: tool.key,
          kind: tool.kind as "reminder" | "focusGame" | "approachAvoidance",
          title: tool.title,
          steps: stepsOf(tool.steps),
        };
      }),
    };
  }

  async preferences(auth: AuthContext) {
    this.gate(auth);
    const version = await this.versions.active();
    const content = emergencyOf(version.payload);
    const stored = await this.prisma.$queryRaw<
      { faith: string }[]
    >`SELECT faith FROM identity.account WHERE id = ${auth.accountId}::uuid`;
    const storedFaith = stored[0]?.faith;
    const offered = content.faithOptions.some((x) => x.key === storedFaith);
    return {
      faith: offered ? storedFaith! : "islam",
      storedFaithOffered: offered,
      faithOptions: content.faithOptions,
    };
  }

  async putPreferences(auth: AuthContext, body: unknown) {
    this.gate(auth);
    const input = bodyObject(body, ["faith"]);
    if (!KEY.test(string(input.faith))) throw invalidRequest(["/faith"]);
    const response = await this.accountLock.run(
      auth,
      async (tx: Prisma.TransactionClient) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${PUBLISH_LOCK}::bigint)`;
        const version = await this.versions.activeIn(tx);
        const options = emergencyOf(version.payload).faithOptions;
        if (!options.some((x) => x.key === input.faith)) throw contentInvalid(["/faith"]);
        await tx.$executeRaw`UPDATE identity.account SET faith = ${input.faith as string}, updated_at = now() WHERE id = ${auth.accountId}::uuid`;
        return { faith: input.faith as string, storedFaithOffered: true, faithOptions: options };
      },
      { update: true },
    ); // it UPDATEs the account row: lock it FOR UPDATE from the start
    return response;
  }

  async emergencyUses(auth: AuthContext, from: unknown, to: unknown) {
    this.gate(auth);
    const range = dateRange(from, to);
    if (!(await this.settings(auth.subjectId))) return { uses: [] };
    const rows = await this.prisma.$queryRaw<
      UseRow[]
    >`SELECT id, version_id AS "versionId", tool_key AS "toolKey", craving_before AS "cravingBefore", craving_after AS "cravingAfter", started_at AS "startedAt", ended_at AS "endedAt", local_date AS "localDate" FROM clinical.emergency_use WHERE subject_id = ${auth.subjectId}::uuid AND local_date BETWEEN ${dateOnly(range.from)}::date AND ${dateOnly(range.to)}::date ORDER BY started_at DESC, id DESC`;
    const versions = await this.versionsFor(rows.map((r: UseRow) => r.versionId));
    return {
      uses: rows.map((r: UseRow) => {
        const tool = emergencyOf(versions.get(r.versionId) ?? {}).tools.find(
          (x) => x.key === r.toolKey,
        );
        return {
          useId: r.id,
          versionId: r.versionId,
          tool: { key: r.toolKey, title: tool?.title ?? r.toolKey },
          cravingBefore: r.cravingBefore,
          cravingAfter: r.cravingAfter,
          startedAt: r.startedAt.toISOString(),
          endedAt: r.endedAt.toISOString(),
          localDate: isoDate(r.localDate),
        };
      }),
    };
  }

  async recordEmergencyUse(auth: AuthContext, body: unknown) {
    this.gate(auth);
    const settings = await this.requireSettings(auth.subjectId);
    const input = bodyObject(body, [
      "versionId",
      "toolKey",
      "cravingBefore",
      "cravingAfter",
      "startedAt",
      "endedAt",
    ]);
    const fields: string[] = [];
    if (!nonempty(input.versionId)) fields.push("/versionId");
    if (!KEY.test(string(input.toolKey))) fields.push("/toolKey");
    if (!integer(input.cravingBefore, 0, 10)) fields.push("/cravingBefore");
    if (input.cravingAfter !== null && !integer(input.cravingAfter, 0, 10))
      fields.push("/cravingAfter");
    if (!strictInstant(input.startedAt)) fields.push("/startedAt");
    if (!strictInstant(input.endedAt)) fields.push("/endedAt");
    if (fields.length) throw invalidRequest(fields);
    const startedAt = new Date(input.startedAt as string);
    const endedAt = new Date(input.endedAt as string);
    assertWindow(startedAt, settings);
    assertWindow(endedAt, settings);
    if (endedAt < startedAt)
      throw ProblemError.unprocessable("use time is out of range", "OCCURRED_AT_OUT_OF_RANGE");
    const row = await this.accountLock.run(auth, async (tx: Prisma.TransactionClient) => {
      const version = await this.lockedVersion(tx, input.versionId as string);
      const tool = emergencyOf(version.payload).tools.find((x) => x.key === input.toolKey);
      if (!tool) throw contentInvalid(["/toolKey"]);
      const created = await tx.$queryRaw<
        UseRow[]
      >`INSERT INTO clinical.emergency_use (subject_id, version_id, tool_key, craving_before, craving_after, started_at, ended_at, local_date) VALUES (${auth.subjectId}::uuid, ${version.id}, ${tool.key}, ${input.cravingBefore as number}, ${input.cravingAfter as number | null}, ${startedAt}, ${endedAt}, ${dateOnly(localDate(startedAt, settings.timeZone))}::date) RETURNING id, version_id AS "versionId", tool_key AS "toolKey", craving_before AS "cravingBefore", craving_after AS "cravingAfter", started_at AS "startedAt", ended_at AS "endedAt", local_date AS "localDate"`;
      const inserted = created[0];
      if (!inserted) throw new Error("insert returned no row");
      return inserted;
    });
    const tool = emergencyOf((await this.versions.byId(row.versionId))?.payload ?? {}).tools.find(
      (x) => x.key === row.toolKey,
    );
    return {
      useId: row.id,
      versionId: row.versionId,
      tool: { key: row.toolKey, title: tool?.title ?? row.toolKey },
      cravingBefore: row.cravingBefore,
      cravingAfter: row.cravingAfter,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt.toISOString(),
      localDate: isoDate(row.localDate),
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
export function exercisesOf(payload: Record<string, unknown>): ExerciseContent[] {
  return array(payload.exercises).map((v) => {
    const x = asObject(v);
    return {
      key: String(x.key ?? ""),
      title: String(x.title ?? ""),
      steps: stepsOf(x.steps),
      timerSeconds: typeof x.timerSeconds === "number" ? x.timerSeconds : null,
    };
  });
}
function emergencyOf(payload: Record<string, unknown>): {
  faithOptions: { key: string; title: string }[];
  tools: EmergencyContent[];
} {
  const emergency = asObject(payload.emergency);
  return {
    faithOptions: array(emergency.faithOptions).map((v) => {
      const x = asObject(v);
      return { key: String(x.key ?? ""), title: String(x.title ?? "") };
    }),
    tools: array(emergency.tools).map((v) => asObject(v) as EmergencyContent),
  };
}
function stepsOf(value: unknown): Step[] {
  return array(value).map((v, index) => {
    const step = asObject(v);
    return {
      index,
      text: typeof step.text === "string" ? step.text : null,
      ...(step.illustration === true || step.hasIllustration === true
        ? { hasIllustration: true }
        : {}),
    };
  });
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
function integer(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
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
