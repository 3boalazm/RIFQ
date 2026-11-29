import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadConfig } from "../config";
import {
  CURRENT_SEED_VERSION_ID,
  SEED_VERSION_IDS,
  contentHash,
  versionPayloadFor,
} from "../versions/seed-payload";

export type SeedOutcome = "inserted" | "unchanged";

export class SeedConflictError extends Error {
  constructor(
    readonly versionId: string,
    readonly storedHash: string,
    readonly seedHash: string,
  ) {
    super(
      `${versionId} already exists with a different content hash (${storedHash.slice(0, 12)} ≠ ${seedHash.slice(0, 12)}); immutable seeds cannot be overwritten`,
    );
  }
}

/**
 * Insert the ordered immutable seeds and promote only seed-to-seed in review mode.
 * The lock is the same exclusive publication lock used by the lifecycle service.
 */
export async function seedVersionList(
  prisma: PrismaClient,
  reviewBuild: boolean,
): Promise<SeedOutcome> {
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(714004::bigint)`;
    const activeBefore = await tx.assessmentVersion.findFirst({
      where: { status: "published" },
      orderBy: { publishedAt: "desc" },
    });
    let inserted = false;
    for (const [index, id] of SEED_VERSION_IDS.entries()) {
      const payload = versionPayloadFor(id);
      const hash = contentHash(payload);
      const existing = await tx.assessmentVersion.findUnique({ where: { id } });
      if (existing) {
        if (existing.contentHash !== hash)
          throw new SeedConflictError(id, existing.contentHash, hash);
        continue;
      }
      const isInitial = !activeBefore && index === 0;
      await tx.assessmentVersion.create({
        data: {
          id,
          status: isInitial ? "published" : "draft",
          contentHash: hash,
          payload: payload as never,
          ...(isInitial ? { publishedAt: new Date() } : {}),
        },
      });
      inserted = true;
    }

    const current = await tx.assessmentVersion.findFirst({
      where: { status: "published" },
      orderBy: { publishedAt: "desc" },
    });
    if (
      reviewBuild &&
      current &&
      SEED_VERSION_IDS.includes(current.id as (typeof SEED_VERSION_IDS)[number])
    ) {
      const newest = await tx.assessmentVersion.findUniqueOrThrow({
        where: { id: CURRENT_SEED_VERSION_ID },
      });
      if (current.id !== newest.id) {
        await tx.assessmentVersion.update({
          where: { id: current.id },
          data: { status: "retired", retiredAt: new Date() },
        });
        await tx.assessmentVersion.update({
          where: { id: newest.id },
          data: { status: "published", publishedAt: new Date() },
        });
        inserted = true;
      }
    }
    return inserted ? "inserted" : "unchanged";
  });
}

/** Backwards-compatible named helper used by existing callers and tests. */
export async function seedReviewVersion(prisma: PrismaClient): Promise<SeedOutcome> {
  return seedVersionList(prisma, true);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: config.databaseUrl, options: "-c TimeZone=UTC" }),
  });
  try {
    const outcome = await seedVersionList(prisma, config.reviewBuild);
    console.log(
      `assessment seed list: ${outcome} (${config.reviewBuild ? "review" : "participants"})`,
    );
  } catch (error) {
    console.error(`version seed failed: ${(error as Error).message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) void main();
