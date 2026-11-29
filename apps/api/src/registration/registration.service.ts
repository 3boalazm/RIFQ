import { randomUUID } from "node:crypto";
import { FIELD_CRYPTO, FieldCrypto } from "../common/field-crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Me } from "@masaha/contracts";
import type { Response } from "express";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../db/prisma.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { SessionService } from "../auth/session.service";
import { RateLimiter } from "../auth/rate-limit";
import { GuestLockService } from "../common/guest-lock";
import { hashPassword, hmacEqual, hmacSha256, newVerificationCode } from "../auth/crypto";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import { mailTransportFor, maskEmail, type MailMessage, type MailTransport } from "./mail";
import type { AuthContext } from "../auth/auth-context";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_PATTERN = /^[0-9]{6}$/;
const CODE_TTL_MS = 15 * 60_000;
const RESEND_AFTER_MS = 60_000;
const WRONG_ENTRIES_BURN = 5;
const GUEST_ISSUANCES_24H = 5;
const GUEST_WRONG_ENTRIES_24H = 10;
const ADDRESS_ISSUANCES_24H = 5;
const DAY_MS = 24 * 3_600_000;

/** Normalisation for comparison, storage and hashing: trim + lowercase (D37). */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** HMAC of the normalised address — what the ledger and the per-address lock key on. */
export function addressHashOf(emailCodeKey: string, normalizedEmail: string): string {
  return hmacSha256(emailCodeKey, `address:${normalizedEmail}`);
}

/** HMAC of a code, bound to the address hash so a code cannot be moved between registrations. */
export function codeHmacOf(emailCodeKey: string, addressHash: string, code: string): string {
  return hmacSha256(emailCodeKey, `code:${addressHash}:${code}`);
}

export interface PendingRegistrationView {
  emailMasked: string;
  expiresAt: string;
  resendAfter: string;
}

interface BudgetSnapshot {
  guestIssuanceCount: number;
  guestIssuanceOldest: Date | null;
  guestWrongCount: number;
  guestWrongOldest: Date | null;
  addressIssuanceCount: number;
  addressOldest: Date | null;
}

interface LivePendingRegistration {
  id: string;
  emailNormalized: string;
  addressHash: string;
  passwordHash: string;
  codeHmac: string | null;
  branch: string;
  wrongEntries: number;
  expiresAt: Date;
  issuedAt: Date;
  burnedAt: Date | null;
}

const secondsUntil = (when: Date): number =>
  Math.max(1, Math.ceil((when.getTime() - Date.now()) / 1000));
const retryAfterWindow = (oldest: Date): number =>
  Math.max(1, Math.ceil((oldest.getTime() + DAY_MS - Date.now()) / 1000));

/**
 * What the verification transaction committed. The wrong-entry and burn paths are described here
 * and thrown as problems AFTER the transaction commits — throwing inside would roll the
 * wrong-entry count back, which would give a caller unlimited guesses.
 */
type VerifyOutcome =
  | { kind: "verified"; rotated: { token: string; csrf: string; expiresAt: Date } }
  | { kind: "locked"; retryAfterSeconds: number }
  | { kind: "code-invalid"; attemptsLeft: number };

const liveWhere = (guestAccountId: string) => ({
  guestAccountId,
  consumedAt: null,
  replacedAt: null, // a burned row stays "the pending registration" — it answers 429, not 404
});

/**
 * The participant registration surface (ARENA-006a, contract 0.9.0-draft, D37). The block rules
 * are implemented exactly as written there; the two branches (a code for a new address, a notice
 * for an address that already has an account) are indistinguishable from outside: same status, the
 * same pending record, the same issuance charge, the same budget behaviour.
 *
 * Every operation runs inside the guest-account lock (guestLock.run), then re-checks the session
 * and re-reads what it touches. Wrong entries are counted on the pending registration row (they
 * survive code replacements); issuances and wrong entries are also counted in the rolling 24 h
 * ledger, per guest and per address hash, under a per-address advisory lock.
 *
 * Mail is composed inside the lock but DELIVERED after the transaction commits, with a hard bound,
 * never affecting the HTTP answer (D38): a transport failure is a logged miss, not a 500 — and
 * identical for both registration branches.
 */
@Injectable()
export class RegistrationService {
  private readonly mail: MailTransport;
  private readonly logger = new Logger("Registration");

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly limiter: RateLimiter,
    private readonly guestLock: GuestLockService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(FIELD_CRYPTO) private readonly crypto: FieldCrypto,
  ) {
    this.mail = mailTransportFor(config);
  }

  // --------------------------------------------------------------- startGuestSession

  /**
   * POST /auth/participant/guest. Idempotent: a caller with a valid session gets 200 and its Me,
   * and nothing is created. Otherwise a guest account (no email, no password), a fresh subject and
   * a session are created.
   */
  async startGuest(
    auth: AuthContext | undefined,
    ip: string,
    res: Response,
  ): Promise<{ status: 200 | 201; body: Me }> {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    if (auth) {
      return { status: 200, body: await this.auth.meFor(auth.accountId) };
    }
    if (
      !this.limiter.take(
        `guest:${ip}`,
        this.config.guestRateLimit.windowMs,
        this.config.guestRateLimit.max,
      )
    ) {
      throw ProblemError.tooMany();
    }
    const accountId = randomUUID();
    const subjectId = randomUUID();
    await this.prisma.account.create({
      data: {
        id: accountId,
        // A guest has no identity material at all: no email, no password, unverified.
        emailEnc: null,
        nameEnc: this.crypto.encrypt("guest"),
        subjectId,
        passwordHash: null,
        emailVerifiedAt: null,
      },
    });
    await this.audit.record("participant.guest.started", { accountId });
    await this.sessions.start(res, accountId);
    return { status: 201, body: await this.auth.meFor(accountId) };
  }

  // --------------------------------------------------------------- registerParticipant

  /**
   * POST /auth/participant/register. Check order (contract): guest lock → NOT_GUEST → 422 → abuse
   * limits (429, before any lookup) → cooldown (429) → EMAIL_UNAVAILABLE (503) → 202. An address
   * that already belongs to an account gets the notice branch instead of a code — same cost, same
   * record, same budget charge; nothing outside can tell the two apart.
   */
  async register(auth: AuthContext, body: unknown, ip: string): Promise<PendingRegistrationView> {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    const { view, message } = await this.guestLock.run(auth, async (tx) => {
      if (!auth.guest) throw ProblemError.notGuest();
      const input = validateRegistrationBody(body);
      // The contract's abuse-limit step: after 403/422, before any lookup (D37).
      this.assertIpBudget(ip);
      const addressHash = addressHashOf(this.config.emailCodeKey, input.email);
      await this.lockAddress(tx, addressHash);
      const locked = checkBudgets(await budgetSnapshot(tx, auth.accountId, addressHash));
      if (locked) throw locked;
      const live = await this.liveRegistration(tx, auth.accountId);
      this.assertCooldown(live);
      if (!this.mail.available) throw ProblemError.emailUnavailable();

      // The argon hash is computed on BOTH branches (the notice branch can never use it, but the
      // cost must be identical so the two branches stay indistinguishable).
      const passwordHash = await hashPassword(input.password);
      const taken = await tx.account.findUnique({
        where: { emailLookup: this.crypto.emailLookup(input.email) },
        select: { id: true },
      });
      const branch = taken ? ("notice" as const) : ("code" as const);
      const code = newVerificationCode();
      const issuedAt = new Date();
      const expiresAt = new Date(issuedAt.getTime() + CODE_TTL_MS);
      await tx.pendingRegistration.updateMany({
        where: liveWhere(auth.accountId),
        data: { replacedAt: issuedAt },
      });
      await tx.pendingRegistration.create({
        data: {
          guestAccountId: auth.accountId,
          emailEnc: this.crypto.encrypt(input.email),
          addressHash,
          passwordHash,
          // The notice branch never gets a code: it stores NULL, and every entry is a wrong one.
          codeHmac:
            branch === "code" ? codeHmacOf(this.config.emailCodeKey, addressHash, code) : null,
          branch,
          expiresAt,
          issuedAt,
        },
      });
      await this.event(tx, auth.accountId, "issuance", addressHash);
      await this.audit.record("participant.register.requested", {
        tx,
        accountId: auth.accountId,
        metadata: {},
      });
      // The letter is composed here but SENT after the transaction commits (see deliver()).
      return {
        view: pendingView(input.email, expiresAt, issuedAt),
        message:
          branch === "code"
            ? ({ kind: "code", code, to: input.email } as const)
            : ({ kind: "notice", to: input.email } as const),
      };
    });
    this.deliver(message);
    return view;
  }

  // --------------------------------------------------------------- verifyParticipantEmail

  /**
   * POST /auth/participant/verify. Check order (contract): guest lock → NOT_GUEST → 404 (no
   * pending registration) → 429 (guess budget exhausted or burned registration, block rules) →
   * 410 (expired) → wrong code: 422 with attemptsLeft (1–4), 429 on the 5th (burned) → 409
   * EMAIL_TAKEN. Issuance caps are NOT checked here: they belong to register/resend, so a correct
   * fifth code verifies within its lifetime. On success, in one transaction: the account takes
   * the email and password hash, is marked verified, every other session is revoked, and this
   * session is rotated.
   */
  async verify(
    auth: AuthContext,
    body: unknown,
  ): Promise<{ me: Me; rotated: { token: string; csrf: string; expiresAt: Date } }> {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    const outcome = await this.guestLock.run<VerifyOutcome>(auth, async (tx) => {
      if (!auth.guest) throw ProblemError.notGuest();
      // 404 before any reading of the code itself: the contract documents the check order as
      // NOT_GUEST → NO_PENDING_REGISTRATION → … — a malformed body answers 404 when there is
      // nothing pending, exactly as an unknown guest would.
      const live = await this.liveRegistration(tx, auth.accountId);
      if (!live) throw ProblemError.noPendingRegistration();
      const code = validateCodeBody(body);
      await this.lockAddress(tx, live.addressHash);
      // Verify enforces only the guess limits and the burn state (D37): issuance caps are an
      // issuance-time control — they gate register/resend, never a correct code at verify time.
      const locked = checkGuessBudgets(
        await budgetSnapshot(tx, auth.accountId, live.addressHash),
        live,
      );
      if (locked) throw locked;
      const now = Date.now();
      // An expired pending registration answers 410 whatever its branch: on the notice branch every
      // code already behaves as a wrong one, and the expiry is no different (block rules).
      if (live.expiresAt.getTime() <= now) {
        throw ProblemError.verificationCodeExpired();
      }
      const entered = hmacSha256(this.config.emailCodeKey, `code:${live.addressHash}:${code}`);
      const matches = live.codeHmac !== null && hmacEqual(live.codeHmac, entered);
      if (matches) {
        // The address may have been registered by another account after the code was sent. The
        // caller proved the mailbox; nothing changes.
        const taken = await tx.account.findUnique({
          where: { emailLookup: this.crypto.emailLookup(live.emailNormalized) },
          select: { id: true },
        });
        if (taken) throw ProblemError.emailTaken();
        const verifiedAt = new Date();
        try {
          await tx.account.update({
            where: { id: auth.accountId },
            data: {
              emailEnc: this.crypto.encrypt(live.emailNormalized),
              emailLookup: this.crypto.emailLookup(live.emailNormalized),
              passwordHash: live.passwordHash,
              emailVerifiedAt: verifiedAt,
            },
          });
        } catch (error) {
          // The address was taken between the check and the write: same answer as the check.
          if (isUniqueViolation(error)) throw ProblemError.emailTaken();
          throw error;
        }
        await tx.pendingRegistration.update({
          where: { id: live.id },
          data: { consumedAt: verifiedAt },
        });
        await this.sessions.revokeOtherSessions(tx, auth.accountId, auth.sessionId);
        const rotated = await this.sessions.rotateInTransaction(tx, auth.sessionId);
        await this.audit.record("participant.email.verified", {
          tx,
          accountId: auth.accountId,
          metadata: {},
        });
        return { kind: "verified", rotated };
      }
      // A wrong entry — on the notice branch every entry is one. This MUST commit: the
      // per-registration and per-guest budgets are counted from these rows.
      await this.event(tx, auth.accountId, "wrong_entry", null);
      const updated = await tx.pendingRegistration.update({
        where: { id: live.id },
        data: { wrongEntries: { increment: 1 } },
        select: { wrongEntries: true, expiresAt: true },
      });
      if (updated.wrongEntries >= WRONG_ENTRIES_BURN) {
        await tx.pendingRegistration.update({
          where: { id: live.id },
          data: { burnedAt: new Date() },
        });
        return { kind: "locked", retryAfterSeconds: secondsUntil(updated.expiresAt) };
      }
      return { kind: "code-invalid", attemptsLeft: WRONG_ENTRIES_BURN - updated.wrongEntries };
    });
    if (outcome.kind === "code-invalid") {
      throw ProblemError.verificationCodeInvalid(outcome.attemptsLeft);
    }
    if (outcome.kind === "locked") {
      throw ProblemError.verificationLocked(outcome.retryAfterSeconds);
    }
    return { me: await this.auth.meFor(auth.accountId), rotated: outcome.rotated };
  }

  // --------------------------------------------------------------- resendParticipantCode

  /**
   * POST /auth/participant/resend. Check order (contract): guest lock → NOT_GUEST → 404 → 429
   * (IP abuse limit, cooldown or a block-rule budget) → 503 → 202. The stored code is replaced and the previous
   * one is invalidated; `wrong_entries` is NOT reset, so the guess budget survives resends.
   */
  async resend(auth: AuthContext, ip: string): Promise<PendingRegistrationView> {
    if (this.config.reviewBuild) throw ProblemError.participantSurfaceDisabled();
    const { view, message } = await this.guestLock.run(auth, async (tx) => {
      if (!auth.guest) throw ProblemError.notGuest();
      const live = await this.liveRegistration(tx, auth.accountId);
      if (!live) throw ProblemError.noPendingRegistration();
      // The contract's abuse-limit step: after 403/404, before any lookup (D37).
      this.assertIpBudget(ip);
      await this.lockAddress(tx, live.addressHash);
      const locked = checkBudgets(await budgetSnapshot(tx, auth.accountId, live.addressHash), live);
      if (locked) throw locked;
      this.assertCooldown(live);
      if (!this.mail.available) throw ProblemError.emailUnavailable();
      const code = live.branch === "code" ? newVerificationCode() : null;
      const issuedAt = new Date();
      const expiresAt = new Date(issuedAt.getTime() + CODE_TTL_MS);
      await tx.pendingRegistration.update({
        where: { id: live.id },
        data: {
          codeHmac: code ? codeHmacOf(this.config.emailCodeKey, live.addressHash, code) : null,
          issuedAt,
          expiresAt,
        },
      });
      await this.event(tx, auth.accountId, "issuance", live.addressHash);
      await this.audit.record("participant.resend.requested", {
        tx,
        accountId: auth.accountId,
        metadata: {},
      });
      return {
        view: pendingView(live.emailNormalized, expiresAt, issuedAt),
        message:
          code !== null
            ? ({ kind: "code", code, to: live.emailNormalized } as const)
            : ({ kind: "notice", to: live.emailNormalized } as const),
      };
    });
    this.deliver(message);
    return view;
  }

  // --------------------------------------------------------------- internals

  /**
   * Hands the composed letter to the transport AFTER the transaction has committed and returns
   * immediately — the 202 is answered right after the same post-commit enqueue step, without
   * awaiting delivery, identical for the code and notice branches. Delivery is bounded by
   * a 5 s end-to-end deadline (SMTP_SEND_DEADLINE_MS, an abort signal that closes the connection) and can never throw into the request path:
   * a dead or stalled relay yields a logged miss, never a 500 and never a timing signal about
   * which branch ran (D38). Neither the code nor the address is ever logged; only the transport
   * and the error class.
   */
  private deliver(message: MailMessage): void {
    this.mail.send(message).catch((error: unknown) => {
      const { code, name } = (error ?? {}) as { code?: string; name?: string };
      this.logger.warn(
        `participant mail not delivered (transport=${this.mail.name}, reason=${code ?? name ?? "unknown"}, address=${maskEmail(message.to)})`,
      );
    });
  }

  /** The pending registration: a live (not consumed, not replaced) row — burned ones included. */
  private async liveRegistration(
    tx: Prisma.TransactionClient,
    guestAccountId: string,
  ): Promise<LivePendingRegistration | null> {
    const row = await tx.pendingRegistration.findFirst({
      where: liveWhere(guestAccountId),
      orderBy: { issuedAt: "desc" },
      select: {
        id: true,
        emailEnc: true,
        addressHash: true,
        passwordHash: true,
        codeHmac: true,
        branch: true,
        wrongEntries: true,
        expiresAt: true,
        issuedAt: true,
        burnedAt: true,
      },
    });
    if (!row) return null;
    const { emailEnc, ...rest } = row;
    return { ...rest, emailNormalized: this.crypto.decrypt(emailEnc) };
  }

  /** Serialises the issuances of one address across all guests (block rules: atomic, 24 h). */
  private async lockAddress(tx: Prisma.TransactionClient, addressHash: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${addressHash}, 0))`;
  }

  /**
   * The per-IP issuance budget shared by register and resend (contract: the 429 VERIFICATION_LOCKED
   * abuse-limit step — after the 403/404/422 checks, before any lookup). Fixed window in-process;
   * Retry-After is the window length, an honest upper bound.
   */
  private assertIpBudget(ip: string): void {
    if (
      !this.limiter.take(
        `registration:${ip}`,
        this.config.registrationRateLimit.windowMs,
        this.config.registrationRateLimit.max,
      )
    ) {
      throw ProblemError.verificationLocked(
        Math.ceil(this.config.registrationRateLimit.windowMs / 1000),
      );
    }
  }

  private assertCooldown(live: LivePendingRegistration | null): void {
    if (!live) return;
    const elapsed = Date.now() - live.issuedAt.getTime();
    if (elapsed < RESEND_AFTER_MS) {
      throw ProblemError.verificationLocked(Math.ceil((RESEND_AFTER_MS - elapsed) / 1000));
    }
  }

  private async event(
    tx: Prisma.TransactionClient,
    guestAccountId: string,
    kind: "issuance" | "wrong_entry",
    addressHash: string | null,
  ): Promise<void> {
    await tx.registrationEvent.create({ data: { guestAccountId, kind, addressHash } });
  }
}

// ---------------------------------------------------------------------- budgets

async function budgetSnapshot(
  tx: Prisma.TransactionClient,
  guestAccountId: string,
  addressHash: string,
): Promise<BudgetSnapshot> {
  const [guestIssuance] = await tx.$queryRaw<{ n: number; oldest: Date | null }[]>`
    SELECT count(*)::int AS n, min(created_at) AS oldest
    FROM identity.registration_event
    WHERE guest_account_id = ${guestAccountId}::uuid
      AND kind = 'issuance'
      AND created_at > now() - interval '24 hours'`;
  const [guestWrong] = await tx.$queryRaw<{ n: number; oldest: Date | null }[]>`
    SELECT count(*)::int AS n, min(created_at) AS oldest
    FROM identity.registration_event
    WHERE guest_account_id = ${guestAccountId}::uuid
      AND kind = 'wrong_entry'
      AND created_at > now() - interval '24 hours'`;
  const [addressIssuance] = await tx.$queryRaw<{ n: number; oldest: Date | null }[]>`
    SELECT count(*)::int AS n, min(created_at) AS oldest
    FROM identity.registration_event
    WHERE address_hash = ${addressHash}
      AND kind = 'issuance'
      AND created_at > now() - interval '24 hours'`;
  return {
    guestIssuanceCount: guestIssuance?.n ?? 0,
    guestIssuanceOldest: guestIssuance?.oldest ?? null,
    guestWrongCount: guestWrong?.n ?? 0,
    guestWrongOldest: guestWrong?.oldest ?? null,
    addressIssuanceCount: addressIssuance?.n ?? 0,
    addressOldest: addressIssuance?.oldest ?? null,
  };
}

/**
 * The budgets of the block rules for issuing a new code — per guest (issuances and wrong entries,
 * rolling 24 h) and per address across all guests (issuances, rolling 24 h). `live` adds the
 * per-registration guess budget (a burned registration has no guesses left). Whichever fires, the
 * answer is the same 429 VERIFICATION_LOCKED + Retry-After; from outside they are indistinguishable.
 */
function checkBudgets(budget: BudgetSnapshot, live?: LivePendingRegistration): ProblemError | null {
  const waits: number[] = [];
  if (budget.guestIssuanceCount >= GUEST_ISSUANCES_24H && budget.guestIssuanceOldest) {
    waits.push(retryAfterWindow(budget.guestIssuanceOldest));
  }
  if (budget.guestWrongCount >= GUEST_WRONG_ENTRIES_24H && budget.guestWrongOldest) {
    waits.push(retryAfterWindow(budget.guestWrongOldest));
  }
  if (budget.addressIssuanceCount >= ADDRESS_ISSUANCES_24H && budget.addressOldest) {
    waits.push(retryAfterWindow(budget.addressOldest));
  }
  if (live?.burnedAt) waits.push(secondsUntil(live.expiresAt));
  if (waits.length === 0) return null;
  return ProblemError.verificationLocked(Math.max(...waits));
}

/**
 * The guess budgets only — all verify enforces. Issuance caps (per guest / per address) are an
 * issuance-time control and NEVER stand between a correct code and its verification (D37, review
 * finding): they gate register and resend. Verify blocks on the per-guest wrong-entry budget and
 * the burn state of the registration, plus nothing else.
 */
function checkGuessBudgets(
  budget: BudgetSnapshot,
  live?: LivePendingRegistration,
): ProblemError | null {
  const waits: number[] = [];
  if (budget.guestWrongCount >= GUEST_WRONG_ENTRIES_24H && budget.guestWrongOldest) {
    waits.push(retryAfterWindow(budget.guestWrongOldest));
  }
  if (live?.burnedAt) waits.push(secondsUntil(live.expiresAt));
  if (waits.length === 0) return null;
  return ProblemError.verificationLocked(Math.max(...waits));
}

// ---------------------------------------------------------------------- shapes

function pendingView(
  normalizedEmail: string,
  expiresAt: Date,
  issuedAt: Date,
): PendingRegistrationView {
  return {
    emailMasked: maskEmail(normalizedEmail),
    expiresAt: expiresAt.toISOString(),
    resendAfter: new Date(issuedAt.getTime() + RESEND_AFTER_MS).toISOString(),
  };
}

function validateRegistrationBody(body: unknown): { email: string; password: string } {
  const candidate = (body ?? {}) as Record<string, unknown>;
  const email = typeof candidate.email === "string" ? normalizeEmail(candidate.email) : "";
  const password = typeof candidate.password === "string" ? candidate.password : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw ProblemError.unprocessable("email must be a valid address of at most 254 characters");
  }
  if (password.length < 12 || password.length > 256) {
    throw ProblemError.unprocessable("password must be between 12 and 256 characters");
  }
  return { email, password };
}

function validateCodeBody(body: unknown): string {
  const code = (body as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !CODE_PATTERN.test(code)) {
    throw ProblemError.badRequest("code must be exactly 6 digits");
  }
  return code;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}
