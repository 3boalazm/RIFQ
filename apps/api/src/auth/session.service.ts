import { Inject, Injectable } from "@nestjs/common";
import { FIELD_CRYPTO, FieldCrypto } from "../common/field-crypto";
import type { Request, Response } from "express";
import { PrismaService } from "../db/prisma.service";
import { CONFIG, type AppConfig } from "../config";
import { hashToken, newToken, safeEqual } from "./crypto";
import { accessFromGrants, type Role } from "../common/permissions";
import { pendingConsentsFor, type ConsentDefinition } from "./consent-policy";
import type { AuthContext } from "./auth-context";
import { idleDeadline, sessionIsLive } from "./session-liveness";
import type { Prisma } from "@prisma/client";

export const SESSION_COOKIE = "masaha_session";
export const CSRF_COOKIE = "masaha_csrf";
export const CSRF_HEADER = "x-masaha-csrf";

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(FIELD_CRYPTO) private readonly crypto: FieldCrypto,
  ) {}

  private cookieOptions(expires: Date) {
    return {
      httpOnly: true as const,
      sameSite: "lax" as const,
      // Cookies are Secure in production (HTTPS behind the shared proxy); local dev is plain http.
      secure: this.config.nodeEnv === "production",
      path: "/",
      expires,
    };
  }

  /** Creates a session row and sets the HttpOnly session cookie + the readable CSRF cookie. */
  async start(res: Response, accountId: string): Promise<void> {
    const issued = await this.createIn(this.prisma, accountId);
    this.writeCookies(res, issued.token, issued.csrf, issued.expiresAt);
  }

  /**
   * Creates the session row through the caller's transaction (which holds the account lifecycle
   * lock, so the account cannot be deleted between the check and the insert). The caller writes
   * the cookies after the commit.
   */
  async createIn(
    db: Prisma.TransactionClient | PrismaService,
    accountId: string,
  ): Promise<{ token: string; csrf: string; expiresAt: Date }> {
    const token = newToken();
    const csrf = newToken();
    const now = Date.now();
    const expiresAt = new Date(now + this.config.sessionTtlHours * 3_600_000);
    await db.session.create({
      data: {
        accountId,
        tokenHash: hashToken(token),
        csrfToken: csrf,
        expiresAt,
        idleExpiresAt: idleDeadline(now, this.config.sessionIdleMinutes, expiresAt),
      },
    });
    return { token, csrf, expiresAt };
  }

  /** Sets the HttpOnly session cookie and the readable CSRF cookie on the response. */
  writeCookies(res: Response, token: string, csrf: string, expiresAt: Date): void {
    res.cookie(SESSION_COOKIE, token, this.cookieOptions(expiresAt));
    // Double-submit cookie: the JS client reads this value and echoes it in CSRF_HEADER.
    res.cookie(CSRF_COOKIE, csrf, { ...this.cookieOptions(expiresAt), httpOnly: false });
  }

  /**
   * Revoke every session of the account except, optionally, one. Call inside the account's
   * transaction; the caller holds the locks that make enumeration stable.
   */
  async revokeOtherSessions(
    tx: Prisma.TransactionClient,
    accountId: string,
    keepSessionId?: string,
  ): Promise<void> {
    await tx.session.updateMany({
      where: {
        accountId,
        revokedAt: null,
        ...(keepSessionId ? { id: { not: keepSessionId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * Rotate a session: a fresh row (new token + CSRF token, fresh expiry) is created and the old
   * one is revoked, both inside the caller's transaction. The caller writes the cookies on the
   * response AFTER the transaction commits (writeCookies). Returns the new session material.
   */
  async rotateInTransaction(
    tx: Prisma.TransactionClient,
    sessionId: string,
  ): Promise<{ token: string; csrf: string; expiresAt: Date }> {
    const old = await tx.session.findUnique({ where: { id: sessionId } });
    if (!old) throw new Error(`session ${sessionId} vanished during rotation`);
    const token = newToken();
    const csrf = newToken();
    const now = Date.now();
    const expiresAt = new Date(now + this.config.sessionTtlHours * 3_600_000);
    await tx.session.create({
      data: {
        accountId: old.accountId,
        tokenHash: hashToken(token),
        csrfToken: csrf,
        expiresAt,
        idleExpiresAt: idleDeadline(now, this.config.sessionIdleMinutes, expiresAt),
      },
    });
    await tx.session.update({ where: { id: old.id }, data: { revokedAt: new Date() } });
    return { token, csrf, expiresAt };
  }

  async end(req: Request, res: Response): Promise<void> {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) {
      await this.prisma.session.updateMany({
        where: { tokenHash: hashToken(token), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    this.clearCookies(res);
  }

  /** Clears the session and CSRF cookies (logout, account deletion). */
  clearCookies(res: Response): void {
    const opts = this.cookieOptions(new Date(0));
    res.clearCookie(SESSION_COOKIE, { ...opts, expires: undefined });
    res.clearCookie(CSRF_COOKIE, { ...opts, expires: undefined });
  }

  /**
   * The consents this account still owes, version-aware (finding 3): an acceptance of an older
   * wording does not count. Reads every consent row, not only `accepted` ones, so a later rejection
   * of the current wording pends again.
   */
  async pendingConsents(accountId: string, roles: readonly Role[]): Promise<string[]> {
    // An account with no staff role is a participant: its required consent is the privacy notice (D35).
    const [rows, definitions] = await Promise.all([
      this.prisma.consent.findMany({
        where: { accountId },
        select: { consentKey: true, textVersion: true, accepted: true },
      }),
      this.currentDefinitions(),
    ]);
    return pendingConsentsFor(roles, rows, definitions);
  }

  /** The published consent wording. Absent (unseeded) is treated as "every required key pends". */
  async currentDefinitions(): Promise<ConsentDefinition[]> {
    const version = await this.prisma.assessmentVersion.findFirst({
      where: { status: "published" },
      orderBy: { publishedAt: "desc" },
      select: { payload: true },
    });
    const payload = version?.payload as { consents?: ConsentDefinition[] } | undefined;
    return payload?.consents ?? [];
  }

  /**
   * Double-submit CSRF, bound to the session (finding 4). Comparing cookie to header only proves the
   * two agree — an attacker who can set both from another session would pass. The header must equal
   * the token stored on *this* session row, which the client cannot read.
   */
  async checkCsrf(req: Request, sessionId: string): Promise<boolean> {
    const supplied = req.get(CSRF_HEADER);
    if (!supplied) return false;
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { csrfToken: true },
    });
    return session !== null && safeEqual(session.csrfToken, supplied);
  }

  /** Resolves the caller from the session cookie. Returns null when there is no valid session. */
  async resolve(req: Request): Promise<AuthContext | null> {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) return null;
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { account: { include: { roles: { where: { revokedAt: null } } } } },
    });
    if (!sessionIsLive(session)) return null;
    const account = session.account;
    if (account.disabledAt) return null;
    // Every authenticated request renews the idle deadline. The session row is LOCKED FIRST, and only
    // then is liveness decided by the current database clock (clock_timestamp()): a request that
    // waited for the lock past the deadline renews nothing and is refused, whether or not the holder
    // changed the row. GREATEST makes renewal monotonic (an older request never shortens a newer
    // deadline); LEAST caps it at the absolute expiry (expires_at is TIMESTAMP(3), UTC wall, #25).
    const renewed = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM identity.session WHERE id = ${session.id}::uuid FOR UPDATE`;
        return tx.$queryRaw<{ id: string }[]>`
        UPDATE identity.session
           SET idle_expires_at = LEAST(
                 GREATEST(idle_expires_at,
                          clock_timestamp() + make_interval(mins => ${this.config.sessionIdleMinutes}::int)),
                 expires_at AT TIME ZONE 'UTC')
         WHERE id = ${session.id}::uuid
           AND revoked_at IS NULL
           AND (expires_at AT TIME ZONE 'UTC') > clock_timestamp()
           AND idle_expires_at > clock_timestamp()
        RETURNING id`;
        // A renewal only ever waits for another renewal of the same session (one short statement).
      },
      { timeout: 15_000 },
    );
    if (renewed.length === 0) return null;

    // Authorization comes from the unrevoked grant rows, not from the role name (finding 1).
    const { roles, permissions } = accessFromGrants(account.roles);
    const pendingConsents = await this.pendingConsents(account.id, roles);

    // A guest is the only account with a NULL email (migration 0006). Staff accounts are
    // invite-verified at creation, participants at email-code verification (D37).
    const guest = account.emailEnc === null;
    return {
      accountId: account.id,
      subjectId: account.subjectId,
      sessionId: session.id,
      roles,
      permissions,
      email: this.crypto.decryptNullable(account.emailEnc),
      name: this.crypto.decrypt(account.nameEnc),
      pendingConsents,
      guest,
      emailVerified: !guest && account.emailVerifiedAt !== null,
    };
  }
}
