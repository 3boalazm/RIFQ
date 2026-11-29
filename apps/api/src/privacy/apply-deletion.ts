import type { Prisma } from "@prisma/client";

type Db = Prisma.TransactionClient;

/**
 * THE deletion code (contract 0.15.1-draft): every clinical row of the subject, the account's
 * sessions, consents, role grants and pending registrations, and the account row. Used by the
 * API's delete, by reconciliation and (later) by the restore gate, so all three delete exactly the
 * same rows. Registration EVENTS stay until their 48-hour purge (address budgets survive a
 * guest's delete-and-recreate). Earlier audit rows lose their account id (ON DELETE SET NULL).
 * Idempotent: a second run deletes nothing.
 */
export async function applyDeletion(tx: Db, accountId: string, subjectId: string): Promise<void> {
  // Share grants first (their accesses cascade), so no link resolves to a half-deleted subject.
  await tx.$executeRaw`DELETE FROM clinical.share_grant WHERE subject_id = ${subjectId}::uuid`;
  await tx.$executeRaw`DELETE FROM clinical.daily_pick WHERE subject_id = ${subjectId}::uuid`;
  await tx.$executeRaw`DELETE FROM clinical.reading_log WHERE subject_id = ${subjectId}::uuid`;
  await tx.$executeRaw`DELETE FROM clinical.emergency_use WHERE subject_id = ${subjectId}::uuid`;
  await tx.$executeRaw`DELETE FROM clinical.exercise_session WHERE subject_id = ${subjectId}::uuid`;
  await tx.$executeRaw`DELETE FROM clinical.lapse_event WHERE subject_id = ${subjectId}::uuid`;
  await tx.$executeRaw`DELETE FROM clinical.check_in WHERE subject_id = ${subjectId}::uuid`;
  await tx.$executeRaw`DELETE FROM clinical.tracking_settings WHERE subject_id = ${subjectId}::uuid`;
  await tx.$executeRaw`DELETE FROM clinical.subject_pathway WHERE subject_id = ${subjectId}::uuid`;
  // Answers, case profiles, plan items and review comments cascade from the attempts.
  await tx.$executeRaw`DELETE FROM clinical.assessment_attempt WHERE subject_id = ${subjectId}::uuid`;
  // Sessions, consents, role grants and pending registrations cascade from the account.
  await tx.$executeRaw`DELETE FROM identity.account WHERE id = ${accountId}::uuid`;
}
