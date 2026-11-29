/**
 * Seeds the review build: assessment-v0 from data/assessment-v0.json + one admin invite and one
 * reviewer invite. Mock data only, no real accounts. Invite tokens are printed once (dev only).
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { hashToken, newToken } from "../src/auth/crypto";
import { seedVersionList } from "../src/cli/version-seed";
import { loadConfig } from "../src/config";

const DEV_INVITE_EMAILS = {
  admin: process.env.SEED_ADMIN_EMAIL ?? "admin@example.invalid",
  reviewer: process.env.SEED_REVIEWER_EMAIL ?? "reviewer@example.invalid",
};

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env.DATABASE_URL ??
        "postgresql://masaha_dev:dev-only-not-secret@127.0.0.1:55432/masaha_dev?schema=public",
    }),
  });
  try {
    const { reviewBuild } = loadConfig();
    const outcome = await seedVersionList(prisma, reviewBuild);
    console.log(`assessment seed list: ${outcome}`);

    for (const [role, email] of Object.entries(DEV_INVITE_EMAILS) as [
      "admin" | "reviewer",
      string,
    ][]) {
      const pending = await prisma.invite.findFirst({
        where: { invitedEmail: email, usedAt: null, revokedAt: null },
      });
      if (pending) {
        console.log(`${role} invite already pending for ${email}`);
        continue;
      }
      const token = newToken();
      await prisma.invite.create({
        data: {
          tokenHash: hashToken(token),
          invitedEmail: email,
          role,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        },
      });
      // Printed only by this dev seed; the API never logs tokens.
      console.log(`${role} invite for ${email}: /invite/${token}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main();
