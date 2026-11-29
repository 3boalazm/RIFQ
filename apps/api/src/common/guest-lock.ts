import { Global, Injectable, Module } from "@nestjs/common";
import { SESSION_LIVENESS_SELECT, sessionIsLive } from "../auth/session-liveness";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../db/prisma.service";
import { ProblemError } from "./problem";
import type { AuthContext } from "../auth/auth-context";

/**
 * The ACCOUNT LIFECYCLE LOCK (contract 0.15.0-draft, privacy block; it extends the 0.9.0-draft
 * guest-account lock, D37 — "Serialization").
 *
 * EVERY transaction that can create, change or move data of a participant's subject or account
 * runs through `run`: it FIRST locks the caller's identity.account row — FOR UPDATE for a guest
 * (a concurrent login claim must serialize with it) and for a transaction that will UPDATE the
 * account row itself (`{ update: true }`: preferences, reminder settings; two FOR SHARE holders
 * upgrading would deadlock), FOR SHARE otherwise — THEN re-checks under the lock that the account
 * still exists and the session is neither revoked nor expired (401, nothing written), and only
 * then hands the transaction to `work`, which takes the publication lock, subject or grant locks
 * and row locks after it. One order everywhere: account row → publication lock → subject/grant
 * advisory locks → other rows. A deletion of the account (FOR UPDATE) therefore waits for every
 * in-flight write, and every write that arrives later waits for it and then finds the account
 * gone. A login claim (guest FOR UPDATE, then the target FOR SHARE) either runs before a guest
 * request — whose writes move with the attempt — or after it, when the session is revoked.
 */
@Injectable()
export class GuestLockService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `work` in one transaction after the account lifecycle lock and the session re-check.
   * Throws 401 when the account is gone or the session is no longer valid.
   */
  async run<T>(
    auth: AuthContext,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    options: { update?: boolean } = {},
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await lockAccount(tx, auth.accountId, auth.guest || options.update === true);
      const session = await tx.session.findUnique({
        where: { id: auth.sessionId },
        select: SESSION_LIVENESS_SELECT,
      });
      if (!sessionIsLive(session)) {
        throw ProblemError.unauthorized();
      }
      return work(tx);
    });
  }
}

/**
 * Locks one account row (FOR UPDATE when `exclusive`, FOR SHARE otherwise); 401 when it is gone
 * (deleted, or a guest merged away by a claim that ran first).
 */
export async function lockAccount(
  tx: Prisma.TransactionClient,
  accountId: string,
  exclusive: boolean,
): Promise<void> {
  const rows = exclusive
    ? await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM identity.account WHERE id = ${accountId}::uuid FOR UPDATE`
    : await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM identity.account WHERE id = ${accountId}::uuid FOR SHARE`;
  if (rows.length === 0) throw ProblemError.unauthorized();
}

@Global()
@Module({
  providers: [GuestLockService],
  exports: [GuestLockService],
})
export class GuestLockModule {}
