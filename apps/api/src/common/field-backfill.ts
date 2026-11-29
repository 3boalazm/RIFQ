import type { PrismaClient } from "@prisma/client";
import type { FieldCrypto } from "./field-crypto";

/**
 * The one-time encryption of identity data and staff free text (ARENA-012b, migration 0014), and
 * the key check at every start. Runs before the API listens (main.ts) and as
 * `node dist/cli/encrypt-fields.js`. Logs counts only.
 *
 * State is EXPLICIT (identity.field_encryption), never inferred from a value's shape:
 * - no state row → nothing has been encrypted yet: EVERY stored value is plain (written by an API
 *   before 0014, including the previous API between `migrate` and the restart), so every value is
 *   encrypted, the lookups are set, and the state row is written — one transaction, under an
 *   advisory lock, so a crash leaves nothing half-done and two starts never encrypt twice;
 * - a state row → its key check must decrypt with the configured key, else the start is REFUSED
 *   (a different key would make every value unreadable, or mix two keys).
 */
export const KEY_CHECK_TEXT = "masaha-field-encryption-key-check";
const LOCK = 880014;

export interface BackfillCounts {
  accounts: number;
  invites: number;
  pendingRegistrations: number;
  comments: number;
  approvals: number;
}

export class FieldKeyMismatchError extends Error {
  constructor() {
    super("FIELD_ENCRYPTION_KEY does not match the key the stored data was encrypted with");
    this.name = "FieldKeyMismatchError";
  }
}

type Db = Pick<PrismaClient, "$transaction">;

export async function encryptLegacyFields(db: Db, crypto: FieldCrypto): Promise<BackfillCounts> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK})`;
      const state = await tx.$queryRaw<{ key_check: string }[]>`
        SELECT key_check FROM identity.field_encryption WHERE singleton`;
      if (state.length > 0) {
        let check: string | null = null;
        try {
          check = crypto.decrypt(state[0]!.key_check);
        } catch {
          check = null;
        }
        if (check !== KEY_CHECK_TEXT) throw new FieldKeyMismatchError();
        return { accounts: 0, invites: 0, pendingRegistrations: 0, comments: 0, approvals: 0 };
      }

      const accounts = await tx.$queryRaw<
        { id: string; email: string | null; name: string; phone: string | null }[]
      >`SELECT id::text AS id, email, name, phone FROM identity.account FOR UPDATE`;
      for (const a of accounts) {
        const email = a.email === null ? null : a.email.trim().toLowerCase();
        await tx.$executeRaw`
          UPDATE identity.account
             SET email        = ${email === null ? null : crypto.encrypt(email)},
                 email_lookup = ${email === null ? null : crypto.emailLookup(email)},
                 name         = ${crypto.encrypt(a.name)},
                 phone        = ${crypto.encryptNullable(a.phone)}
           WHERE id = ${a.id}::uuid`;
      }
      const invites = await tx.$queryRaw<{ id: string; invited_email: string }[]>`
        SELECT id::text AS id, invited_email FROM identity.invite FOR UPDATE`;
      for (const i of invites) {
        const email = i.invited_email.trim().toLowerCase();
        await tx.$executeRaw`
          UPDATE identity.invite
             SET invited_email = ${crypto.encrypt(email)},
                 invited_email_lookup = ${crypto.emailLookup(email)}
           WHERE id = ${i.id}::uuid`;
      }
      const pending = await tx.$queryRaw<{ id: string; email_normalized: string }[]>`
        SELECT id::text AS id, email_normalized FROM identity.participant_registration FOR UPDATE`;
      for (const p of pending) {
        await tx.$executeRaw`
          UPDATE identity.participant_registration
             SET email_normalized = ${crypto.encrypt(p.email_normalized)}
           WHERE id = ${p.id}::uuid`;
      }
      const comments = await tx.$queryRaw<{ id: string; body: string }[]>`
        SELECT id::text AS id, body FROM clinical.review_comment FOR UPDATE`;
      for (const c of comments) {
        await tx.$executeRaw`
          UPDATE clinical.review_comment SET body = ${crypto.encrypt(c.body)} WHERE id = ${c.id}::uuid`;
      }
      const approvals = await tx.$queryRaw<{ id: string; note: string }[]>`
        SELECT id::text AS id, note FROM clinical.content_approval WHERE note IS NOT NULL FOR UPDATE`;
      for (const n of approvals) {
        await tx.$executeRaw`
          UPDATE clinical.content_approval SET note = ${crypto.encrypt(n.note)} WHERE id = ${n.id}::uuid`;
      }
      await tx.$executeRaw`
        INSERT INTO identity.field_encryption (singleton, key_check, encrypted_at)
        VALUES (true, ${crypto.encrypt(KEY_CHECK_TEXT)}, now())`;
      return {
        accounts: accounts.length,
        invites: invites.length,
        pendingRegistrations: pending.length,
        comments: comments.length,
        approvals: approvals.length,
      };
    },
    { timeout: 300_000 },
  );
}
