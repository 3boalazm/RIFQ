import { GuestLockService } from "../common/guest-lock";
import { Inject, Injectable } from "@nestjs/common";
import { STAFF_ROLES } from "@masaha/assessment";
import type { Insights, ReminderList, ReminderSettings } from "@masaha/contracts";
import type { AuthContext } from "../auth/auth-context";
import { CLOCK, type Clock } from "../common/clock";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import { PrismaService } from "../db/prisma.service";
import { listsOf } from "../tracking/tracking.service";
import { VersionsService } from "../versions/versions.service";
import {
  computeTotals,
  remindersDue,
  windowFor,
  type CheckInRecord,
  type InsightTotals,
  type LapseRecord,
} from "./insight-rules";

/**
 * Pattern insights and the in-app reminders (ARENA-010, contract 0.13.0-draft, D47).
 *
 * Four operations: getInsights, listReminders, getReminderSettings, putReminderSettings.
 *
 * Gates, in the contract's order: 401 (the AuthGuard) → PARTICIPANT_SURFACE_DISABLED →
 * PARTICIPANT_ONLY → EMAIL_VERIFICATION_REQUIRED → CONSENT_VERSION_STALE → and, for the two READS
 * only, PATHWAY_REFERRAL_ACTIVE: the insights and the reminders built on them are self-guided plan
 * support and are not on data-model §5's closed list of what stays available during a referral
 * (D47 default, open for the owner). The settings routes are ACCOUNT settings, which that list keeps
 * available: they answer during a referral, need no tracking zone, and are idempotent.
 *
 * Nothing here is stored or sent anywhere: both reads compute from the caller's own check-in and
 * lapse rows (see `insight-rules.ts`), and the only write in this module is the two booleans on the
 * account, which is identity data — no clinical table gains a column.
 */
@Injectable()
export class InsightsService {
  constructor(
    private readonly accountLock: GuestLockService,
    private readonly prisma: PrismaService,
    private readonly versions: VersionsService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ──────────────────────────────────────────── gates

  /**
   * The participant gates shared with /tracking, plus the referral gate for the reads only. Each
   * earlier gate wins: a guest who still owes the notice gets the 403, never the 409.
   */
  private async assertGates(auth: AuthContext, selfGuided: boolean): Promise<void> {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    if (auth.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
      throw ProblemError.participantOnly();
    }
    if (!auth.emailVerified) throw ProblemError.emailVerificationRequired();
    if (auth.pendingConsents.length > 0) throw ProblemError.consentsRequired();
    if (!selfGuided) return;
    const row = await this.prisma.subjectPathway.findUnique({
      where: { subjectId: auth.subjectId },
      select: { state: true },
    });
    if (row?.state === "REFERRAL_ACTIVE") throw ProblemError.pathwayReferralActive();
  }

  // ──────────────────────────────────────────── reads (computed on read, never stored)

  async getInsights(auth: AuthContext): Promise<Insights> {
    await this.assertGates(auth, true);
    const tracking = await this.trackingOf(auth.subjectId);
    if (!tracking) {
      // The contract's empty shape: no zone → no window, no events, no trigger, no reminder.
      return {
        timeZone: null,
        today: null,
        windowDays: 0,
        riskEvents: 0,
        sufficient: false,
        peakHours: [],
        topTrigger: null,
        riskReminder: null,
      };
    }
    const settings = await this.reminderSettingsOf(auth.accountId);
    const totals = await this.totalsFor(auth.subjectId, tracking, settings.riskReminder);
    return {
      timeZone: tracking.timeZone,
      today: totals.today,
      windowDays: totals.windowDays,
      riskEvents: totals.riskEvents,
      sufficient: totals.sufficient,
      peakHours: totals.peakHours,
      topTrigger: await this.topTriggerOut(totals),
      riskReminder: totals.riskReminder,
    };
  }

  async listReminders(auth: AuthContext): Promise<ReminderList> {
    await this.assertGates(auth, true);
    const tracking = await this.trackingOf(auth.subjectId);
    if (!tracking) return { today: null, reminders: [] };
    const settings = await this.reminderSettingsOf(auth.accountId);
    const totals = await this.totalsFor(auth.subjectId, tracking, settings.riskReminder);
    return { today: totals.today, reminders: remindersDue(totals, settings) };
  }

  // ──────────────────────────────────────────── settings (an account setting)

  async getReminderSettings(auth: AuthContext): Promise<ReminderSettings> {
    await this.assertGates(auth, false);
    return this.reminderSettingsOf(auth.accountId);
  }

  async putReminderSettings(auth: AuthContext, body: unknown): Promise<ReminderSettings> {
    await this.assertGates(auth, false);
    const input = objectBody(body);
    const fields: string[] = [];
    for (const field of ["riskReminder", "checkInReminder"] as const) {
      if (typeof input[field] !== "boolean") fields.push(`/${field}`);
    }
    if (fields.length > 0) throw invalidRequest(fields);
    const settings: ReminderSettings = {
      riskReminder: input.riskReminder as boolean,
      checkInReminder: input.checkInReminder as boolean,
    };
    // Idempotent: the same body twice leaves the same row, and the response is the stored state.
    // Under the account lifecycle lock, FOR UPDATE: this transaction updates the account row.
    await this.accountLock.run(
      auth,
      (tx) =>
        tx.account.update({
          where: { id: auth.accountId },
          data: { reminderRisk: settings.riskReminder, reminderCheckIn: settings.checkInReminder },
        }),
      { update: true },
    );
    return settings;
  }

  // ──────────────────────────────────────────── computation

  /** Reads the window's own records, then applies the contract's rules once (D47). */
  private async totalsFor(
    subjectId: string,
    tracking: { timeZone: string; startedOn: string },
    riskReminderEnabled: boolean,
  ): Promise<InsightTotals> {
    const now = this.clock();
    const today = localDate(now, tracking.timeZone);
    const { start } = windowFor(tracking.startedOn, today);
    const range = { gte: dateOnly(start), lte: dateOnly(today) };
    const [checkIns, lapses] = await Promise.all([
      this.prisma.checkIn.findMany({
        where: { subjectId, occurredAt: { lte: now }, localDate: range },
        select: {
          occurredAt: true,
          localDate: true,
          craving: true,
          triggerKeys: true,
          versionId: true,
        },
      }),
      this.prisma.lapseEvent.findMany({
        where: { subjectId, occurredAt: { lte: now }, localDate: range },
        select: { occurredAt: true, localDate: true, triggerKey: true, versionId: true },
      }),
    ]);
    return computeTotals({
      timeZone: tracking.timeZone,
      startedOn: tracking.startedOn,
      now,
      riskReminderEnabled,
      checkIns: checkIns.map(
        (row): CheckInRecord => ({
          occurredAt: row.occurredAt,
          localDate: isoDate(row.localDate),
          craving: row.craving,
          triggerKeys: row.triggerKeys,
          versionId: row.versionId,
        }),
      ),
      lapses: lapses.map(
        (row): LapseRecord => ({
          occurredAt: row.occurredAt,
          localDate: isoDate(row.localDate),
          triggerKey: row.triggerKey,
          versionId: row.versionId,
        }),
      ),
    });
  }

  /**
   * The top trigger's title: the ACTIVE version when it still carries the key, otherwise the newest
   * record that named it (the record's own version is immutable, so its title is the one the
   * participant saw). Published versions are never deleted and keys were validated at write time.
   */
  private async topTriggerOut(totals: InsightTotals): Promise<Insights["topTrigger"]> {
    const top = totals.topTrigger;
    if (!top) return null;
    const active = await this.versions.active();
    const fromActive = listsOf(active.payload).triggers.get(top.key);
    if (fromActive) return { key: top.key, title: fromActive.title, mentions: top.mentions };
    const source = totals.topTriggerSource;
    const named = source ? await this.versions.byId(source.versionId) : null;
    const title = named ? listsOf(named.payload).triggers.get(top.key)?.title : undefined;
    // The key still satisfies the contract's minLength 1; no published version is ever deleted.
    return { key: top.key, title: title ?? top.key, mentions: top.mentions };
  }

  // ──────────────────────────────────────────── stored reads

  private async reminderSettingsOf(accountId: string): Promise<ReminderSettings> {
    const row = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { reminderRisk: true, reminderCheckIn: true },
    });
    return {
      riskReminder: row?.reminderRisk ?? false,
      checkInReminder: row?.reminderCheckIn ?? false,
    };
  }

  private async trackingOf(
    subjectId: string,
  ): Promise<{ timeZone: string; startedOn: string } | null> {
    const row = await this.prisma.trackingSettings.findUnique({ where: { subjectId } });
    return row ? { timeZone: row.timeZone, startedOn: isoDate(row.startedOn) } : null;
  }
}

// ──────────────────────────────────────────── validation and dates (never echoes a value)

function objectBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidRequest(["/"]);
  const allowed = ["riskReminder", "checkInReminder"];
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  // A property NAME is submitted input too: it is reported as the root pointer, never echoed.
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

/** YYYY-MM-DD of `instant` in `timeZone` (the same form `insight-rules` dates a window by). */
function localDate(instant: Date, timeZone: string): string {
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
