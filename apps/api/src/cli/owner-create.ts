/**
 * Creates the single owner account (data-model §7). Run on the server after migrations:
 *   pnpm --filter api owner:create -- --email owner@example.invalid
 * The owner is never created through the UI and is the only role that can grant clinical roles.
 *
 * Two guarantees this command owes the system (review finding 2):
 *  - **One owner, ever.** The account, its grants and its audit row are written in one transaction,
 *    and the check is not "does this email exist" but "does any owner exist". The database backs it
 *    up with `role_grant_single_owner`, so two concurrent bootstraps with different emails cannot
 *    both win: one commits, the other loses on the constraint and exits non-zero.
 *  - **All or nothing.** A failure half-way leaves no account, no grants and no audit entry, so the
 *    operator can simply run the command again.
 */
import { PrismaClient } from "@prisma/client";
import { FieldCrypto } from "../common/field-crypto";
import { encryptLegacyFields } from "../common/field-backfill";
import { PrismaPg } from "@prisma/adapter-pg";
import { randomUUID } from "node:crypto";
import { hashPassword, newToken } from "../auth/crypto";
import { grantRowsFor } from "../common/permissions";
import { loadConfig } from "../config";

/**
 * How the singleton shows up: Prisma reports the trigger's `unique_violation` as P2002, and a raw
 * driver error surfaces as SQLSTATE 23505. Both mean the same thing — another owner exists.
 */
const UNIQUE_VIOLATIONS = new Set(["P2002", "23505"]);

export interface OwnerCreateResult {
  ownerAccountId: string;
  /** Printed once by the CLI when no password was supplied; never stored in clear. */
  initialPassword?: string;
}

/**
 * The bootstrap itself, as a function so it can be exercised by tests and by the CLI alike.
 * Throws `OwnerExistsError` when any owner is already present.
 */
export class OwnerExistsError extends Error {
  constructor(readonly existingOwnerId: string) {
    super("an owner account already exists");
    this.name = "OwnerExistsError";
  }
}

export async function createOwner(
  prisma: PrismaClient,
  email: string,
  password?: string,
  crypto: FieldCrypto = new FieldCrypto(loadConfig().fieldEncryptionKey),
): Promise<OwnerCreateResult> {
  const normalized = email.trim().toLowerCase();
  const initialPassword = password ?? newToken();
  const passwordHash = await hashPassword(initialPassword);
  const subjectId = randomUUID();

  // Every writer of encrypted fields establishes the encryption state first (ARENA-012b): on a
  // fresh install this runs before the API ever started, and without the state row the API's
  // first start would take the owner's envelopes for plain values and encrypt them again. With a
  // state row it verifies the key instead (a different key is refused before anything is written).
  await encryptLegacyFields(prisma, crypto);

  const ownerAccountId = await prisma.$transaction(async (tx) => {
    // "Any owner", not "this email": the check must be about the singleton, not about the input.
    const existing = await tx.roleGrant.findFirst({
      where: { role: "owner", revokedAt: null },
      select: { accountId: true },
    });
    if (existing) throw new OwnerExistsError(existing.accountId);

    const account = await tx.account.create({
      data: {
        emailEnc: crypto.encrypt(normalized),
        emailLookup: crypto.emailLookup(normalized),
        nameEnc: crypto.encrypt("Owner"),
        passwordHash,
        subjectId,
        emailVerifiedAt: new Date(),
      },
    });
    for (const grant of grantRowsFor("owner")) {
      await tx.roleGrant.create({
        data: { accountId: account.id, role: grant.role as never, permission: grant.permission },
      });
    }
    await tx.auditLog.create({
      data: { accountId: account.id, action: "owner.created", target: account.id },
    });
    return account.id;
  });

  return { ownerAccountId, ...(password ? {} : { initialPassword }) };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const emailArg = args.indexOf("--email");
  const email = (emailArg >= 0 ? args[emailArg + 1] : process.env.OWNER_EMAIL)
    ?.trim()
    .toLowerCase();
  if (!email) {
    console.error("usage: owner:create -- --email <address>");
    process.exit(2);
  }

  const config = loadConfig();
  const prisma = new PrismaClient({
    // The adapter sends Dates without an offset; pin the session to UTC whatever the DB default (D32).
    adapter: new PrismaPg({ connectionString: config.databaseUrl, options: "-c TimeZone=UTC" }),
  });
  try {
    const result = await createOwner(prisma, email, process.env.OWNER_PASSWORD);
    console.log(`owner created: ${email}`);
    if (result.initialPassword) {
      // Printed once: the operator must store it and rotate it at first login.
      console.log(`initial password (store now): ${result.initialPassword}`);
    }
  } catch (error) {
    if (error instanceof OwnerExistsError) {
      console.error(
        `an owner account already exists (${error.existingOwnerId}); refusing to add another`,
      );
      process.exit(1);
    }
    // A concurrent bootstrap lost the race against the singleton constraint: same outcome.
    if (UNIQUE_VIOLATIONS.has((error as { code?: string }).code ?? "")) {
      console.error(
        "an owner account was created by a concurrent bootstrap; refusing to add another",
      );
      process.exit(1);
    }
    console.error(`owner bootstrap failed: ${(error as Error).message}`);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

// `dist/cli/owner-create.js` is the entrypoint; importing the module (tests) must not run the CLI.
if (require.main === module) void main();
