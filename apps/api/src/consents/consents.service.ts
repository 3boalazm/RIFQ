import { Injectable } from "@nestjs/common";
import type { ConsentText } from "@masaha/contracts";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../db/prisma.service";
import { requiredConsentKeys, type ConsentDefinition } from "../auth/consent-policy";
import { ProblemError } from "../common/problem";
import { GuestLockService } from "../common/guest-lock";
import type { Role } from "../common/permissions";
import type { AuthContext } from "../auth/auth-context";

export type { ConsentDefinition };

/**
 * Consent texts are data (versioned). They are stored in the assessment version payload's
 * `consents` block so that a published version pins its own consent wording.
 */

@Injectable()
export class ConsentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly guestLock: GuestLockService,
  ) {}

  /**
   * The published consent wording. Pass the caller's transaction when the read must be part of
   * it (a guest-locked write); defaults to the plain client otherwise.
   */
  async definitions(db: PrismaService | Prisma.TransactionClient = this.prisma): Promise<ConsentDefinition[]> {
    const version = await db.assessmentVersion.findFirst({
      where: { status: "published" },
      orderBy: { publishedAt: "desc" },
      select: { payload: true },
    });
    const payload = version?.payload as { consents?: ConsentDefinition[] } | undefined;
    const list = payload?.consents ?? [];
    return list.map((c) => ({ ...c }));
  }

  async current(roles: Role[]): Promise<ConsentText[]> {
    const required = new Set(requiredConsentKeys(roles));
    const all = await this.definitions();
    return all.filter((c) => required.has(c.consentKey)).map((c) => ({ ...c, required: true }));
  }

  async accept(
    auth: AuthContext,
    input: { consentKey: string; textVersion: string; accepted: boolean },
  ) {
    const accountId = auth.accountId;
    const roles = auth.roles;
    // A mutating guest request takes the guest-account lock first; the session is re-checked before
    // writing, so a consent can never be recorded for a guest whose claim already ran.
    return this.guestLock.run(auth, async (tx) => {
      const required = new Set(requiredConsentKeys(roles));
      if (!required.has(input.consentKey))
        throw ProblemError.unprocessable("consent not required for this role");
      const def = (await this.definitions(tx)).find((c) => c.consentKey === input.consentKey);
      if (!def) throw ProblemError.unprocessable("unknown consent");
      // A stale text version is rejected so the reviewer re-reads the current wording (contract 409).
      if (def.textVersion !== input.textVersion) {
        throw ProblemError.of(409, "consent text version is stale", "CONSENT_VERSION_STALE");
      }
      await tx.consent.upsert({
        where: {
          accountId_consentKey_textVersion: {
            accountId,
            consentKey: input.consentKey,
            textVersion: input.textVersion,
          },
        },
        create: {
          accountId,
          consentKey: input.consentKey,
          textVersion: input.textVersion,
          accepted: input.accepted,
        },
        update: { accepted: input.accepted, acceptedAt: new Date() },
      });
    });
  }
}
