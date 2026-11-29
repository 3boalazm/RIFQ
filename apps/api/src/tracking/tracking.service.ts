import { GuestLockService } from "../common/guest-lock";
import { Injectable, Inject } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { STAFF_ROLES } from "@masaha/assessment";
import type {
  CheckIn,
  CheckInList,
  Lapse,
  LapseList,
  LapseRecorded,
  StreakSummary,
  TrackingOptions,
  TrackingSettings,
} from "@masaha/contracts";
import { PrismaService } from "../db/prisma.service";
import { AuditService } from "../audit/audit.service";
import { VersionsService } from "../versions/versions.service";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import type { AuthContext } from "../auth/auth-context";

/**
 * The key `LifecycleService.publish` holds EXCLUSIVELY (pg_advisory_xact_lock(714004)). Every
 * tracking write takes its SHARED form first, then reads the active version in a separate
 * statement, and holds it until commit (contract 0.10.0-draft, /tracking common rules).
 */
const PUBLISH_ADVISORY_LOCK = 714004;

/** TrackingKey (contract): 1–64 chars, `^[a-z0-9][a-z0-9_.-]*$`. */
const TRACKING_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
const PAST_WINDOW_MS = 7 * DAY_MS;
const FUTURE_WINDOW_MS = 5 * 60_000;
const DELETE_WINDOW_MS = DAY_MS;
const MAX_RANGE_DAYS = 92;

interface Option {
  key: string;
  title: string;
}
interface ChannelOption extends Option {
  counterAction: string;
}
interface Lists {
  triggers: Map<string, Option>;
  channels: Map<string, ChannelOption>;
}
interface Settings {
  timeZone: string;
  startedOn: string;
}

/**
 * Daily tracking, lapses and the dual streak (ARENA-007; contract 0.10.0-draft /tracking; D5, D40).
 *
 * Gates, in the contract's order for every operation (401 is the AuthGuard, the CSRF 403 the
 * auth middleware): PARTICIPANT_SURFACE_DISABLED → PARTICIPANT_ONLY → EMAIL_VERIFICATION_REQUIRED
 * → CONSENT_VERSION_STALE. Nothing is free text: every stored choice is a key of the record's own
 * version, and titles are resolved from that version on every read. Rejected input is named by
 * field (a JSON pointer), never by value — in the response, the logs and the audit trail.
 */
@Injectable()
export class TrackingService {
  constructor(
    private readonly accountLock: GuestLockService,
    private readonly prisma: PrismaService,
    private readonly versions: VersionsService,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // ──────────────────────────────────────────── gates

  private assertGates(auth: AuthContext): void {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    if (auth.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
      throw ProblemError.participantOnly();
    }
    if (!auth.emailVerified) throw ProblemError.emailVerificationRequired();
    if (auth.pendingConsents.length > 0) throw ProblemError.consentsRequired();
  }

  // ──────────────────────────────────────────── options and settings

  async getOptions(auth: AuthContext): Promise<TrackingOptions> {
    this.assertGates(auth);
    const version = await this.versions.active();
    const lists = listsOf(version.payload);
    return {
      versionId: version.id,
      approvalStatus: "experimental",
      triggers: [...lists.triggers.values()],
      channels: [...lists.channels.values()],
    };
  }

  async getSettings(auth: AuthContext): Promise<TrackingSettings> {
    this.assertGates(auth);
    const settings = await this.settingsOf(auth.subjectId);
    return settings ?? { timeZone: null, startedOn: null };
  }

  async putSettings(auth: AuthContext, body: unknown): Promise<TrackingSettings> {
    this.assertGates(auth);
    const input = objectBody(body, ["timeZone"]);
    if (
      typeof input.timeZone !== "string" ||
      input.timeZone.length === 0 ||
      input.timeZone.length > 64
    ) {
      throw invalidRequest(["/timeZone"]);
    }
    const timeZone = canonicalTimeZone(input.timeZone);
    if (!timeZone) {
      throw ProblemError.unprocessable("time zone not recognised", "TIME_ZONE_INVALID");
    }
    // Set once. Concurrent first calls race on the primary key; whichever wins, every caller then
    // reads the stored row and answers it (same zone) or TIME_ZONE_LOCKED (another zone).
    // Insert and read back in the SAME transaction, under the account lifecycle lock: a deletion
    // can neither remove the row between them nor be overtaken.
    const stored = await this.accountLock.run(auth, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at)
        VALUES (${auth.subjectId}::uuid, ${timeZone}, ${localDate(new Date(), timeZone)}::date, now())
        ON CONFLICT (subject_id) DO NOTHING`;
      return (await this.settingsOf(auth.subjectId, tx)) as Settings;
    });
    if (stored.timeZone !== timeZone) {
      throw ProblemError.conflict("tracking time zone is already set", "TIME_ZONE_LOCKED");
    }
    return stored;
  }

  // ──────────────────────────────────────────── check-ins

  async listCheckIns(auth: AuthContext, from: unknown, to: unknown): Promise<CheckInList> {
    this.assertGates(auth);
    const range = dateRange(from, to);
    const settings = await this.settingsOf(auth.subjectId);
    if (!settings) return { checkIns: [] };
    const rows = await this.prisma.checkIn.findMany({
      where: { subjectId: auth.subjectId, localDate: { gte: range.from, lte: range.to } },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
    const lists = await this.listsByVersion(rows.map((row) => row.versionId));
    return { checkIns: rows.map((row) => checkInOut(row, lists)) };
  }

  async recordCheckIn(auth: AuthContext, body: unknown): Promise<CheckIn> {
    this.assertGates(auth);
    const settings = await this.requireSettings(auth.subjectId);
    const input = objectBody(body, ["versionId", "occurredAt", "craving", "mood", "triggerKeys"]);
    const bad: string[] = [];
    if (!isNonEmptyString(input.versionId)) bad.push("/versionId");
    if (!isStrictInstant(input.occurredAt)) bad.push("/occurredAt");
    if (!isIntIn(input.craving, 0, 10)) bad.push("/craving");
    if (!isIntIn(input.mood, 1, 5)) bad.push("/mood");
    const keys = input.triggerKeys;
    if (!Array.isArray(keys) || keys.length > 7 || keys.some((k) => typeof k !== "string")) {
      bad.push("/triggerKeys");
    } else if (new Set(keys).size !== keys.length) {
      bad.push("/triggerKeys");
    }
    if (bad.length > 0) throw invalidRequest(bad);
    const triggerKeys = keys as string[];
    const occurredAt = new Date(input.occurredAt as string);
    assertWindow(occurredAt, settings);

    const row = await this.accountLock.run(auth, async (tx: Prisma.TransactionClient) => {
      const { versionId, lists } = await this.lockedVersion(tx, input.versionId as string);
      const fields = triggerKeys
        .map((key, i) =>
          lists.triggers.has(key) && TRACKING_KEY.test(key) ? null : `/triggerKeys/${i}`,
        )
        .filter((field): field is string => field !== null);
      if (fields.length > 0) throw keyInvalid(fields);
      return tx.checkIn.create({
        data: {
          subjectId: auth.subjectId,
          versionId,
          occurredAt,
          localDate: dateOnly(localDate(occurredAt, settings.timeZone)),
          craving: input.craving as number,
          mood: input.mood as number,
          triggerKeys,
        },
      });
    });
    return checkInOut(row, await this.listsByVersion([row.versionId]));
  }

  // ──────────────────────────────────────────── lapses

  async listLapses(auth: AuthContext, from: unknown, to: unknown): Promise<LapseList> {
    this.assertGates(auth);
    const range = dateRange(from, to);
    const settings = await this.settingsOf(auth.subjectId);
    if (!settings) return { lapses: [] };
    const rows = await this.prisma.lapseEvent.findMany({
      where: { subjectId: auth.subjectId, localDate: { gte: range.from, lte: range.to } },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
    const lists = await this.listsByVersion(rows.map((row) => row.versionId));
    return { lapses: rows.map((row) => lapseOut(row, lists)) };
  }

  async recordLapse(auth: AuthContext, body: unknown): Promise<LapseRecorded> {
    this.assertGates(auth);
    const settings = await this.requireSettings(auth.subjectId);
    const input = objectBody(body, [
      "versionId",
      "occurredAt",
      "durationMinutes",
      "channelKey",
      "triggerKey",
      "actionChannelKey",
    ]);
    const bad: string[] = [];
    if (!isNonEmptyString(input.versionId)) bad.push("/versionId");
    if (!isStrictInstant(input.occurredAt)) bad.push("/occurredAt");
    if (!isIntIn(input.durationMinutes, 1, 1440)) bad.push("/durationMinutes");
    for (const field of ["channelKey", "triggerKey", "actionChannelKey"] as const) {
      if (typeof input[field] !== "string") bad.push(`/${field}`);
    }
    if (bad.length > 0) throw invalidRequest(bad);
    const occurredAt = new Date(input.occurredAt as string);
    assertWindow(occurredAt, settings);
    const channelKey = input.channelKey as string;
    const triggerKey = input.triggerKey as string;
    const actionChannelKey = input.actionChannelKey as string;

    const row = await this.accountLock.run(auth, async (tx: Prisma.TransactionClient) => {
      const { versionId, lists } = await this.lockedVersion(tx, input.versionId as string);
      const fields: string[] = [];
      if (!TRACKING_KEY.test(channelKey) || !lists.channels.has(channelKey))
        fields.push("/channelKey");
      if (!TRACKING_KEY.test(triggerKey) || !lists.triggers.has(triggerKey))
        fields.push("/triggerKey");
      if (!TRACKING_KEY.test(actionChannelKey) || !lists.channels.has(actionChannelKey)) {
        fields.push("/actionChannelKey");
      }
      if (fields.length > 0) throw keyInvalid(fields);
      const recordedAt = new Date();
      return tx.lapseEvent.create({
        data: {
          subjectId: auth.subjectId,
          versionId,
          occurredAt,
          localDate: dateOnly(localDate(occurredAt, settings.timeZone)),
          durationMinutes: input.durationMinutes as number,
          channelKey,
          triggerKey,
          actionChannelKey,
          recordedAt,
          deletableUntil: new Date(recordedAt.getTime() + DELETE_WINDOW_MS),
        },
      });
    });
    return {
      lapse: lapseOut(row, await this.listsByVersion([row.versionId])),
      streak: await this.streakFor(auth.subjectId, settings),
    };
  }

  /**
   * One transaction: lock the row (FOR UPDATE, scoped to the caller), ownership (another account's
   * lapse or an unknown id is 404), the cutoff (server clock strictly before deletableUntil), hard
   * delete, one audit entry (actor, lapse id, time; nothing else). A concurrent second delete waits
   * on the row lock, then finds no row: 404, no second audit entry.
   */
  async deleteLapse(auth: AuthContext, lapseId: string): Promise<StreakSummary> {
    this.assertGates(auth);
    if (!UUID.test(lapseId)) throw ProblemError.notFound("lapse");
    await this.accountLock.run(auth, async (tx: Prisma.TransactionClient) => {
      const rows = await tx.$queryRaw<{ deletable_until: Date }[]>`
        SELECT deletable_until FROM clinical.lapse_event
         WHERE id = ${lapseId}::uuid AND subject_id = ${auth.subjectId}::uuid
         FOR UPDATE`;
      const row = rows[0];
      if (!row) throw ProblemError.notFound("lapse");
      if (Date.now() >= row.deletable_until.getTime()) {
        throw ProblemError.conflict("lapse can no longer be removed", "LAPSE_LOCKED");
      }
      await tx.lapseEvent.delete({ where: { id: lapseId } });
      await this.audit.record("tracking.lapse.deleted", {
        accountId: auth.accountId,
        target: lapseId,
        tx,
      });
    });
    const settings = await this.settingsOf(auth.subjectId);
    return settings ? this.streakFor(auth.subjectId, settings) : emptyStreak();
  }

  // ──────────────────────────────────────────── streak

  async getStreak(auth: AuthContext): Promise<StreakSummary> {
    this.assertGates(auth);
    const settings = await this.settingsOf(auth.subjectId);
    return settings ? this.streakFor(auth.subjectId, settings) : emptyStreak();
  }

  /** Computed on every read (D5): never stored, so a deleted lapse is reflected at once. */
  private async streakFor(
    subjectId: string,
    settings: Settings,
    now = new Date(),
  ): Promise<StreakSummary> {
    const today = localDate(now, settings.timeZone);
    const lapses = await this.prisma.lapseEvent.findMany({
      where: { subjectId, localDate: { gte: dateOnly(settings.startedOn), lte: dateOnly(today) } },
      select: { localDate: true },
    });
    return {
      timeZone: settings.timeZone,
      startedOn: settings.startedOn,
      today,
      ...streakCounters(
        settings.startedOn,
        today,
        lapses.map((row) => isoDate(row.localDate)),
      ),
    };
  }

  // ──────────────────────────────────────────── helpers

  private async settingsOf(
    subjectId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<Settings | null> {
    const row = await db.trackingSettings.findUnique({ where: { subjectId } });
    return row ? { timeZone: row.timeZone, startedOn: isoDate(row.startedOn) } : null;
  }

  private async requireSettings(subjectId: string): Promise<Settings> {
    const settings = await this.settingsOf(subjectId);
    if (!settings)
      throw ProblemError.conflict("set the tracking time zone first", "TIME_ZONE_REQUIRED");
    return settings;
  }

  /**
   * The shared publication lock FIRST, then the active version in its own statement. A publish
   * that committed first makes `requested` stale (409, nothing stored); a publish that starts
   * later waits for this transaction, so the record keeps the version it was validated against.
   */
  private async lockedVersion(
    tx: Prisma.TransactionClient,
    requested: string,
  ): Promise<{ versionId: string; lists: Lists }> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${PUBLISH_ADVISORY_LOCK}::bigint)`;
    const active = await this.versions.activeIn(tx);
    if (active.id !== requested) {
      throw new ProblemError({
        type: "about:blank",
        title: "tracking options are stale",
        status: 409,
        code: "TRACKING_OPTIONS_STALE",
        currentVersionId: active.id,
      } as never);
    }
    return { versionId: active.id, lists: listsOf(active.payload) };
  }

  /** Titles of every version the records were written against (published versions are never deleted). */
  private async listsByVersion(ids: string[]): Promise<Map<string, Lists>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.assessmentVersion.findMany({
      where: { id: { in: unique } },
      select: { id: true, payload: true },
    });
    return new Map(rows.map((row) => [row.id, listsOf(row.payload as Record<string, unknown>)]));
  }
}

// ──────────────────────────────────────────── projections

function checkInOut(
  row: {
    id: string;
    versionId: string;
    occurredAt: Date;
    localDate: Date;
    craving: number;
    mood: number;
    triggerKeys: string[];
  },
  byVersion: Map<string, Lists>,
): CheckIn {
  const lists = listsFor(byVersion, row.versionId);
  return {
    checkInId: row.id,
    versionId: row.versionId,
    occurredAt: row.occurredAt.toISOString(),
    localDate: isoDate(row.localDate),
    craving: row.craving,
    mood: row.mood,
    triggers: row.triggerKeys.map((key) => resolve(lists.triggers, key)),
  };
}

function lapseOut(
  row: {
    id: string;
    versionId: string;
    occurredAt: Date;
    localDate: Date;
    durationMinutes: number;
    channelKey: string;
    triggerKey: string;
    actionChannelKey: string;
    recordedAt: Date;
    deletableUntil: Date;
  },
  byVersion: Map<string, Lists>,
): Lapse {
  const lists = listsFor(byVersion, row.versionId);
  const channel = resolve(lists.channels, row.channelKey);
  const action = resolve(lists.channels, row.actionChannelKey);
  return {
    lapseId: row.id,
    versionId: row.versionId,
    occurredAt: row.occurredAt.toISOString(),
    localDate: isoDate(row.localDate),
    durationMinutes: row.durationMinutes,
    channel: { key: channel.key, title: channel.title },
    trigger: resolve(lists.triggers, row.triggerKey),
    action: { key: action.key, title: action.title, counterAction: action.counterAction },
    recordedAt: row.recordedAt.toISOString(),
    deletableUntil: row.deletableUntil.toISOString(),
  };
}

function listsFor(byVersion: Map<string, Lists>, versionId: string): Lists {
  const lists = byVersion.get(versionId);
  // A record's version is a published version, and those are never deleted.
  if (!lists) throw new Error("tracking record references a missing version");
  return lists;
}

function resolve<T extends Option>(list: Map<string, T>, key: string): T {
  const option = list.get(key);
  // Keys were validated against this very version at write time and versions are immutable.
  if (!option) throw new Error("tracking record key missing from its own version");
  return option;
}

/**
 * The tracking lists of a version. Published versions passed the participant-serving check (non-
 * empty, unique well-formed keys, non-blank titles and counterActions), so this only projects.
 */
export function listsOf(payload: Record<string, unknown>): Lists {
  const triggers = new Map<string, Option>();
  for (const raw of arrayOf(payload.triggers)) {
    triggers.set(String(raw.key), { key: String(raw.key), title: String(raw.title) });
  }
  const channels = new Map<string, ChannelOption>();
  for (const raw of arrayOf(payload.channels)) {
    channels.set(String(raw.key), {
      key: String(raw.key),
      title: String(raw.title),
      counterAction: String(raw.counterAction),
    });
  }
  return { triggers, channels };
}

function arrayOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? (value.filter((v) => v && typeof v === "object") as Record<string, unknown>[])
    : [];
}

// ──────────────────────────────────────────── streak (pure)

function emptyStreak(): StreakSummary {
  return {
    timeZone: null,
    startedOn: null,
    today: null,
    currentStreakDays: 0,
    longestStreakDays: 0,
    totalCleanDays: 0,
  };
}

/**
 * The dual counter over CALENDAR dates in [startedOn, today]: a 23- or 25-hour DST day is one
 * date, because the arithmetic is on dates (UTC midnights), never on elapsed hours.
 */
export function streakCounters(
  startedOn: string,
  today: string,
  lapseDates: string[],
): { currentStreakDays: number; longestStreakDays: number; totalCleanDays: number } {
  const start = dateOnly(startedOn).getTime();
  const end = dateOnly(today).getTime();
  const lapsed = new Set(lapseDates);
  let total = 0;
  let run = 0;
  let longest = 0;
  for (let t = start; t <= end; t += DAY_MS) {
    if (lapsed.has(isoDate(new Date(t)))) {
      run = 0;
    } else {
      total += 1;
      run += 1;
      longest = Math.max(longest, run);
    }
  }
  // After the loop `run` is the run of clean days ending today (0 when today has a lapse).
  return {
    currentStreakDays: end >= start ? run : 0,
    longestStreakDays: longest,
    totalCleanDays: total,
  };
}

// ──────────────────────────────────────────── validation (never echoes a value)

function objectBody(body: unknown, allowed: string[]): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidRequest(["/"]);
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  // Unknown property NAMES are reported as the generic root pointer: a name is submitted input too.
  if (unknown.length > 0) throw invalidRequest(["/"]);
  return body as Record<string, unknown>;
}

function invalidRequest(fields: string[]): ProblemError {
  return ProblemError.of(
    400,
    "request validation failed",
    undefined,
    `invalid: ${fields.join(", ")}`,
  );
}

function keyInvalid(fields: string[]): ProblemError {
  return new ProblemError({
    type: "about:blank",
    title: "tracking key invalid",
    status: 422,
    code: "TRACKING_KEY_INVALID",
    fields,
  } as never);
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;
const isIntIn = (value: unknown, min: number, max: number): boolean =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/** A real calendar date: month 1–12, day within that month (2026-02-30 and 2026-13-01 are not). */
function calendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** YYYY-MM-DD naming a real calendar date. */
export function isStrictDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return !!m && calendarDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/**
 * RFC 3339 date-time: seconds and an explicit offset (Z or ±hh:mm) required, every field in range.
 * Never normalised (Date.parse would roll 2026-02-30 into March).
 */
export function isStrictInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?([Zz]|[+-](\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!m || !calendarDate(Number(m[1]), Number(m[2]), Number(m[3]))) return false;
  if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59) return false;
  if (m[9] !== undefined && (Number(m[9]) > 23 || Number(m[10]) > 59)) return false;
  return !Number.isNaN(Date.parse(value));
}

function assertWindow(occurredAt: Date, settings: Settings, now = Date.now()): void {
  const t = occurredAt.getTime();
  if (
    t > now + FUTURE_WINDOW_MS ||
    t < now - PAST_WINDOW_MS ||
    localDate(occurredAt, settings.timeZone) < settings.startedOn
  ) {
    throw ProblemError.unprocessable("occurredAt is out of range", "OCCURRED_AT_OUT_OF_RANGE");
  }
}

function dateRange(from: unknown, to: unknown): { from: Date; to: Date } {
  if (!isStrictDate(from) || !isStrictDate(to)) throw rangeInvalid();
  const a = dateOnly(from);
  const b = dateOnly(to);
  if (b < a || (b.getTime() - a.getTime()) / DAY_MS > MAX_RANGE_DAYS - 1) throw rangeInvalid();
  return { from: a, to: b };
}

const rangeInvalid = () => ProblemError.unprocessable("invalid date range", "RANGE_INVALID");

// ──────────────────────────────────────────── dates

/** The IANA zone as the runtime names it, or null. Offsets (`+03:00`) and junk are refused. */
function canonicalTimeZone(input: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(input)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: input }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** YYYY-MM-DD of `instant` in `timeZone`. */
export function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

function dateOnly(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
