import { lockAccount } from "../common/guest-lock";
import { FIELD_CRYPTO, FieldCrypto } from "../common/field-crypto";
import { SESSION_LIVENESS_SELECT, sessionIsLive } from "./session-liveness";
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { Me, Role as ContractRole } from "@masaha/contracts";
import { STAFF_ROLES } from "@masaha/assessment";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../db/prisma.service";
import { AuditService } from "../audit/audit.service";
import { hashPassword, hashToken, newToken, verifyPassword } from "./crypto";
import {
  INVITABLE_BY_ROLE,
  NEVER_INVITABLE,
  accessFromGrants,
  grantRowsFor,
  type Permission,
  type Role,
} from "../common/permissions";
import { ProblemError } from "../common/problem";
import { CONFIG, type AppConfig } from "../config";
import { SessionService } from "./session.service";
import type { AuthContext } from "./auth-context";

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(FIELD_CRYPTO) private readonly crypto: FieldCrypto,
  ) {}

  /**
   * `/me` and login report the permissions the **grant rows** carry, never a re-derivation from the
   * role name (finding 1), so a revoked row disappears from the response too.
   */
  toMe(
    account: {
      id: string;
      name: string;
      email: string | null;
      emailVerifiedAt: Date | null;
    },
    access: { roles: Role[]; permissions: Permission[] },
    pendingConsents: string[],
  ): Me {
    // Contract 0.9.0-draft (D37): a guest is an account with no email; staff accounts are
    // invite-verified at creation, participants at email-code verification.
    const guest = account.email === null;
    return {
      accountId: account.id,
      name: account.name,
      roles: access.roles as ContractRole[],
      permissions: access.permissions,
      pendingConsents,
      guest,
      emailVerified: !guest && account.emailVerifiedAt !== null,
    };
  }

  /** Public invite lookup: shows role and expiry only, never account data (contract GET /invites/{token}). */
  async peekInvite(token: string): Promise<{ role: ContractRole; expiresAt: string }> {
    const invite = await this.prisma.invite.findUnique({ where: { tokenHash: hashToken(token) } });
    if (!invite || invite.revokedAt || invite.usedAt || invite.status !== "pending") {
      throw ProblemError.gone("INVITE_EXPIRED");
    }
    if (invite.expiresAt.getTime() <= Date.now()) throw ProblemError.gone("INVITE_EXPIRED");
    return { role: invite.role as ContractRole, expiresAt: invite.expiresAt.toISOString() };
  }

  /**
   * Accepts an invite: the email must equal the invited one (403), and the token is consumed
   * atomically once — a conditional UPDATE ... RETURNING means concurrent requests yield exactly
   * one success and one 410 (data-model §7).
   */
  async acceptInvite(
    token: string,
    input: { name: string; email: string; password: string; phone?: string },
  ): Promise<{ accountId: string; subjectId: string }> {
    const tokenHash = hashToken(token);
    const invite = await this.prisma.invite.findUnique({ where: { tokenHash } });
    if (!invite || invite.revokedAt || invite.usedAt || invite.status !== "pending") {
      throw ProblemError.gone("INVITE_EXPIRED");
    }
    if (invite.expiresAt.getTime() <= Date.now()) throw ProblemError.gone("INVITE_EXPIRED");
    const invitedEmail = this.crypto.decrypt(invite.invitedEmailEnc).toLowerCase();
    if (invitedEmail !== input.email.trim().toLowerCase()) {
      throw ProblemError.forbidden("PERMISSION_DENIED");
    }
    if (NEVER_INVITABLE.includes(invite.role as Role))
      throw ProblemError.forbidden("PERMISSION_DENIED");

    const passwordHash = await hashPassword(input.password);
    const subjectId = randomUUID();
    const accountId = randomUUID();

    const result = await this.prisma.$transaction(async (tx) => {
      // Consume exactly once. If another request won the race this returns 0 rows.
      const consumed = await tx.$executeRaw`
        UPDATE "identity"."invite"
           SET "used_at" = now(), "status" = 'accepted', "used_by_account_id" = ${accountId}::uuid
         WHERE "token_hash" = ${tokenHash}
           AND "used_at" IS NULL
           AND "revoked_at" IS NULL
           AND "status" = 'pending'
           AND "expires_at" > now()
        RETURNING "id"`;
      if (consumed === 0) throw ProblemError.gone("INVITE_EXPIRED");

      const existing = await tx.account.findUnique({
        where: { emailLookup: this.crypto.emailLookup(invitedEmail) },
      });
      if (existing) throw ProblemError.conflict("account already exists");

      await tx.account.create({
        data: {
          id: accountId,
          emailEnc: this.crypto.encrypt(invitedEmail),
          emailLookup: this.crypto.emailLookup(invitedEmail),
          nameEnc: this.crypto.encrypt(input.name.trim()),
          ...(input.phone ? { phoneEnc: this.crypto.encrypt(input.phone) } : {}),
          passwordHash,
          subjectId,
          // The invite was mailed to this address: invite acceptance IS the verification (D37).
          emailVerifiedAt: new Date(),
        },
      });
      const role = invite.role as Role;
      for (const grant of grantRowsFor(role)) {
        await tx.roleGrant.create({
          data: {
            accountId,
            role: grant.role as never,
            permission: grant.permission,
            ...(invite.issuedById ? { grantedById: invite.issuedById } : {}),
          },
        });
      }
      return { accountId, subjectId, role };
    });

    await this.audit.record("invite.accepted", {
      accountId: result.accountId,
      target: invite.id,
      metadata: { role: result.role },
    });
    return { accountId: result.accountId, subjectId: result.subjectId };
  }

  /** Loads the caller's current state (grants + pending consents) for a `/me`-shaped response. */
  async meFor(accountId: string): Promise<Me> {
    const account = await this.prisma.account.findUnique({
      where: { id: accountId },
      include: { roles: { where: { revokedAt: null } } },
    });
    if (!account || account.disabledAt) throw ProblemError.unauthorized();
    const access = accessFromGrants(account.roles);
    // The same version-aware check the middleware and login use (finding 3).
    const pending = await this.sessions.pendingConsents(account.id, access.roles);
    return this.toMe(
      {
        id: account.id,
        name: this.crypto.decrypt(account.nameEnc),
        email: this.crypto.decryptNullable(account.emailEnc),
        emailVerifiedAt: account.emailVerifiedAt,
      },
      access,
      pending,
    );
  }

  /**
   * Start a session with email + password.
   *
   * `guestSession` is the VALID session already on the request (the middleware resolved it). When it
   * belongs to a guest participant account and the credentials belong to a participant account (no
   * staff role), the guest's attempts, stored results and pathway transitions are claimed into the
   * account in one transaction (contract 0.9.0-draft, D37 — "Guest claim at login"). Anything less
   * does not claim: a wrong password is 401 and changes nothing; a staff target leaves the guest
   * account, its data and its session row untouched.
   */
  async login(
    email: string,
    password: string,
    guestSession?: AuthContext,
  ): Promise<{
    accountId: string;
    name: string;
    email: string | null;
    emailVerifiedAt: Date | null;
    roles: Role[];
    permissions: Permission[];
    pendingConsents: string[];
    session: { token: string; csrf: string; expiresAt: Date };
  }> {
    const account = await this.prisma.account.findUnique({
      where: { emailLookup: this.crypto.emailLookup(email) },
      include: { roles: { where: { revokedAt: null } } },
    });
    // Same failure for unknown email and wrong password (no account enumeration).
    if (!account || account.disabledAt) throw ProblemError.of(401, "invalid credentials");
    if (!account.passwordHash || !(await verifyPassword(account.passwordHash, password))) {
      await this.audit.record("auth.login_failed", { target: account.id });
      throw ProblemError.of(401, "invalid credentials");
    }
    const access = accessFromGrants(account.roles);
    const isStaff = access.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role));
    // ONE transaction under the account lifecycle lock: the guest claim (guest row FOR UPDATE, then
    // the target FOR SHARE), the target lock for every login, and the session row. An account
    // deleted meanwhile fails the login (401) and nothing moves; cookies are written after commit.
    const session = await this.prisma.$transaction(async (tx) => {
      if (guestSession?.guest && !isStaff) {
        await this.claimGuest(tx, guestSession, { id: account.id, subjectId: account.subjectId });
      }
      await lockAccount(tx, account.id, false);
      const issued = await this.sessions.createIn(tx, account.id);
      // In the same transaction: an audit row written after the commit would reference an account
      // a deletion may already hold (and fail on its foreign key once the deletion commits).
      await this.audit.record("auth.login", { tx, accountId: account.id });
      return issued;
    });
    const pending = await this.sessions.pendingConsents(account.id, access.roles);
    return {
      accountId: account.id,
      name: this.crypto.decrypt(account.nameEnc),
      email: this.crypto.decryptNullable(account.emailEnc),
      emailVerifiedAt: account.emailVerifiedAt,
      roles: access.roles,
      permissions: access.permissions,
      pendingConsents: pending,
      session,
    };
  }

  /**
   * The guest claim (D37), inside the login's transaction (which then locks the target and
   * creates the session). Lock order is fixed and matches every other guest
   * operation: the guest account row first, then both subjects' pathway rows in ascending
   * subject-id order. Whatever happens inside, after the commit either the data has moved or it
   * has not — never half.
   *
   * A guest that vanished (double claim) or whose session was revoked is not claimed; the login it
   * was part of proceeds as a plain sign-in.
   */
  private async claimGuest(
    tx: Prisma.TransactionClient,
    guest: AuthContext,
    target: { id: string; subjectId: string },
  ): Promise<void> {
    {
      // 1. The guest account row (contract: the claim locks the guest account row).
      const guestRows = await tx.$queryRaw<{ id: string; subject_id: string }[]>`
        SELECT id, subject_id FROM identity.account WHERE id = ${guest.accountId}::uuid FOR UPDATE
      `;
      const guestRow = guestRows[0];
      if (!guestRow) return; // double claim
      const session = await tx.session.findUnique({
        where: { id: guest.sessionId },
        select: { accountId: true, ...SESSION_LIVENESS_SELECT },
      });
      if (!session || session.accountId !== guest.accountId || !sessionIsLive(session)) {
        return; // the guest session is gone: nothing to claim
      }
      // 1b. The target account row, FOR SHARE, after the guest (the lifecycle lock order: guest →
      //     target, always). A target deleted meanwhile is gone: the login fails, nothing moves.
      await lockAccount(tx, target.id, false);
      // 2. Both subjects' pathway rows, locked in ascending subject-id order. Rows are inserted
      //    first so each subject has one to lock (data-model §5 creates rows on first use).
      const subjectIds = [guestRow.subject_id, target.subjectId].sort();
      for (const subjectId of subjectIds) {
        await tx.$executeRaw`
          INSERT INTO clinical.subject_pathway (subject_id, state, updated_at)
          VALUES (${subjectId}::uuid, 'SELF_GUIDED', now())
          ON CONFLICT (subject_id) DO NOTHING
        `;
      }
      const locked = new Map<
        string,
        {
          state: string;
          ruleIds: string[];
          versionId: string | null;
          attemptId: string | null;
          createdAt: Date;
        }
      >();
      for (const subjectId of subjectIds) {
        const rows = await tx.$queryRaw<
          {
            state: string;
            rule_ids: string[];
            version_id: string | null;
            attempt_id: string | null;
            created_at: Date;
          }[]
        >`
          SELECT state::text AS state, rule_ids, version_id, attempt_id, created_at
          FROM clinical.subject_pathway WHERE subject_id = ${subjectId}::uuid FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new Error(`subject_pathway row missing for ${subjectId} after insert`);
        locked.set(subjectId, {
          state: row.state,
          ruleIds: row.rule_ids,
          versionId: row.version_id,
          attemptId: row.attempt_id,
          createdAt: row.created_at,
        });
      }
      const guestPathway = locked.get(guestRow.subject_id)!;
      const targetPathway = locked.get(target.subjectId)!;

      // 3. Which activation survives: urgent wins; otherwise the earlier one. The pathway never
      //    moves back to SELF_GUIDED (contract, data-model §5).
      const survivor = await this.selectActivation(tx, guestPathway, targetPathway);

      // 4. Move the attempts (in progress or submitted); the stored results are attempt-keyed and
      //    move with them. Attempts pin their subject by database trigger; the claim authorises
      //    the one legitimate re-link into the account's subject for this transaction only.
      await tx.$executeRaw`SELECT set_config('app.subject_move_to', ${target.subjectId}, true)`;
      const moved = await tx.assessmentAttempt.updateMany({
        where: { subjectId: guestRow.subject_id },
        data: { subjectId: target.subjectId },
      });

      // 5. The pathway: the account's row carries the surviving activation, if any.
      if (survivor) {
        await tx.subjectPathway.update({
          where: { subjectId: target.subjectId },
          data: {
            state: "REFERRAL_ACTIVE",
            ruleIds: survivor.ruleIds,
            versionId: survivor.versionId,
            attemptId: survivor.attemptId,
          },
        });
      }
      await tx.subjectPathway.delete({ where: { subjectId: guestRow.subject_id } });

      // 6. Revoke the guest's sessions and delete the guest account (its consents and pending
      //    registrations cascade; audit rows are account-detached by design and survive).
      await tx.session.updateMany({
        where: { accountId: guest.accountId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.account.delete({ where: { id: guest.accountId } });
      await this.audit.record("participant.claim", {
        tx,
        accountId: target.id,
        metadata: { attemptsMoved: moved.count },
      });
    }
  }

  /**
   * The referral rule for a claim (contract, data-model §5): if exactly one subject is
   * REFERRAL_ACTIVE, its activation record becomes the account's. If both are, the account keeps
   * the activation whose rules include an urgent rule (`pathway.urgentRules` of its pinned
   * version); if both or neither are urgent, the EARLIER activation is kept. The other activation
   * stays in the transition history only.
   */
  private async selectActivation(
    tx: Prisma.TransactionClient,
    guestPathway: {
      state: string;
      ruleIds: string[];
      versionId: string | null;
      attemptId: string | null;
      createdAt: Date;
    },
    targetPathway: typeof guestPathway,
  ) {
    const guestActive = guestPathway.state === "REFERRAL_ACTIVE";
    const targetActive = targetPathway.state === "REFERRAL_ACTIVE";
    if (guestActive && !targetActive) return guestPathway;
    if (!guestActive) return targetActive ? targetPathway : null; // the account's own wins, or none
    if (targetActive) {
      const [guestUrgent, targetUrgent] = await Promise.all([
        isUrgentActivation(tx, guestPathway),
        isUrgentActivation(tx, targetPathway),
      ]);
      if (guestUrgent !== targetUrgent) return guestUrgent ? guestPathway : targetPathway;
      const [guestAt, targetAt] = await Promise.all([
        activationTime(tx, guestPathway),
        activationTime(tx, targetPathway),
      ]);
      if (guestAt.getTime() !== targetAt.getTime()) {
        return guestAt.getTime() < targetAt.getTime() ? guestPathway : targetPathway;
      }
      // Identical activation instant: deterministic tiebreak on the activating attempt id.
      return String(guestPathway.attemptId) <= String(targetPathway.attemptId)
        ? guestPathway
        : targetPathway;
    }
    return null;
  }

  async issueInvite(
    actor: { accountId: string; roles: Role[]; permissions: string[] },
    input: { email: string; role: Role; expiresInDays: number },
  ): Promise<{ inviteId: string; inviteUrl: string; expiresAt: Date }> {
    const allowedRoles: readonly Role[] = actor.permissions.includes("role.grant.clinical")
      ? INVITABLE_BY_ROLE.owner
      : actor.permissions.includes("invite.manage")
        ? INVITABLE_BY_ROLE.admin
        : [];
    if (!allowedRoles.includes(input.role)) throw ProblemError.forbidden("PERMISSION_DENIED");
    if (NEVER_INVITABLE.includes(input.role)) throw ProblemError.forbidden("PERMISSION_DENIED");

    const token = newToken();
    const expiresAt = new Date(Date.now() + input.expiresInDays * 86_400_000);
    const invite = await this.prisma.invite.create({
      data: {
        tokenHash: hashToken(token),
        invitedEmailEnc: this.crypto.encrypt(input.email.trim().toLowerCase()),
        invitedEmailLookup: this.crypto.emailLookup(input.email),
        role: input.role as never,
        issuedById: actor.accountId,
        expiresAt,
      },
    });
    await this.audit.record("invite.issued", {
      accountId: actor.accountId,
      target: invite.id,
      metadata: { role: input.role },
    });
    return {
      inviteId: invite.id,
      inviteUrl: `${this.config.publicBaseUrl.replace(/\/$/, "")}/invite/${token}`,
      expiresAt,
    };
  }

  /** Masked for the admin list — the contract never returns the invited email in clear. */
  static maskEmail(email: string): string {
    const [local = "", domain = ""] = email.split("@");
    const head = local.slice(0, 2);
    return `${head}${"•".repeat(Math.max(local.length - 2, 1))}@${domain}`;
  }

  async listInvites() {
    const invites = await this.prisma.invite.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return invites.map((invite) => ({
      inviteId: invite.id,
      emailMasked: AuthService.maskEmail(this.crypto.decrypt(invite.invitedEmailEnc)),
      role: invite.role as ContractRole,
      status: (invite.revokedAt
        ? "revoked"
        : invite.usedAt
          ? "accepted"
          : invite.expiresAt.getTime() <= Date.now()
            ? "expired"
            : "pending") as "pending" | "accepted" | "revoked" | "expired",
      expiresAt: invite.expiresAt.toISOString(),
    }));
  }

  async revokeInvite(actorAccountId: string, inviteId: string): Promise<void> {
    const updated = await this.prisma.invite.updateMany({
      where: { id: inviteId, usedAt: null, revokedAt: null },
      data: { revokedAt: new Date(), status: "revoked" },
    });
    if (updated.count === 0) {
      const exists = await this.prisma.invite.findUnique({ where: { id: inviteId } });
      if (!exists) throw ProblemError.notFound("invite");
      // Already used/accepted invites are not revocable; treat as gone.
      throw ProblemError.gone("INVITE_EXPIRED");
    }
    await this.audit.record("invite.revoked", { accountId: actorAccountId, target: inviteId });
  }
}

/**
 * Urgency of an activation: some of its rule ids are named in the PINNED version's
 * `pathway.urgentRules`. Read from the version the activation record points at (D25-1: pinned,
 * never re-derived). Unknown/missing versions are treated as not urgent rather than guessed.
 */
async function isUrgentActivation(
  tx: Prisma.TransactionClient,
  activation: { ruleIds: string[]; versionId: string | null },
): Promise<boolean> {
  if (activation.ruleIds.length === 0 || !activation.versionId) return false;
  const version = await tx.assessmentVersion.findUnique({
    where: { id: activation.versionId },
    select: { payload: true },
  });
  const urgent = new Set(
    ((version?.payload as { pathway?: { urgentRules?: string[] } } | null)?.pathway?.urgentRules ??
      []) as string[],
  );
  return activation.ruleIds.some((id) => urgent.has(id));
}

/**
 * When an activation happened: the pinned activating attempt's completion time (the activation and
 * the submission commit in the same transaction). Falls back to the pathway row's creation time for
 * a row written outside submit (insert-on-first-use) or a legacy record without an attempt.
 */
async function activationTime(
  tx: Prisma.TransactionClient,
  activation: { attemptId: string | null; createdAt: Date },
): Promise<Date> {
  if (!activation.attemptId) return activation.createdAt;
  const attempt = await tx.assessmentAttempt.findUnique({
    where: { id: activation.attemptId },
    select: { completedAt: true, startedAt: true },
  });
  return attempt?.completedAt ?? attempt?.startedAt ?? activation.createdAt;
}
