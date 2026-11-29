import { http, HttpResponse, type RequestHandler } from "msw";
import { STAFF_ROLES, type AssessmentVersionData } from "@masaha/assessment";
import { isStrictDate, isStrictInstant, localDate } from "./tracking.js";

const noStore = { "cache-control": "no-store" } as const;
const CONTENT_LANGUAGE = "ar";
const KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const DAY = 86_400_000;

type Actor = {
  accountId: string;
  roles: string[];
  pendingConsents: string[];
  guest: boolean;
  emailVerified: boolean;
};

export type MockArticle = {
  key: string;
  title: string;
  language: string;
  stage: number | null;
  faith: string | null;
  readingMinutes: number;
  paragraphs: (string | null)[];
};

type ReadRecord = {
  readId: string;
  versionId: string;
  articleKey: string;
  readAt: string;
  localDate: string;
  recordedAt: number;
};

type AccountLibraryStore = {
  reads: ReadRecord[];
  dailyPicks: Record<string, string>;
};

export interface LibraryStore {
  accounts: Record<string, AccountLibraryStore>;
}

export function createLibraryStore(): LibraryStore {
  return { accounts: {} };
}

/**
 * Experimental fixture articles for mock/e2e scenarios (never stored in data/).
 * Neutral placeholder titles, language "ar", mostly null paragraphs, plus usable 2–3-minute
 * articles with the neutral paragraph "نص تجريبي للاختبار".
 */
export const MOCK_LIBRARY_ARTICLES: MockArticle[] = [
  {
    key: "art-demo-1",
    title: "مقال تجريبي ١",
    language: "ar",
    stage: null,
    faith: null,
    readingMinutes: 2,
    paragraphs: ["نص تجريبي للاختبار", null],
  },
  {
    key: "art-demo-2",
    title: "مقال تجريبي ٢",
    language: "ar",
    stage: null,
    faith: null,
    readingMinutes: 3,
    paragraphs: ["نص تجريبي للاختبار"],
  },
  {
    key: "art-demo-stage2",
    title: "مقال تجريبي ٣",
    language: "ar",
    stage: 2,
    faith: null,
    readingMinutes: 2,
    paragraphs: ["نص تجريبي للاختبار"],
  },
  {
    key: "art-demo-long",
    title: "مقال تجريبي ٤",
    language: "ar",
    stage: null,
    faith: null,
    readingMinutes: 7,
    paragraphs: ["نص تجريبي للاختبار", null],
  },
  {
    key: "art-demo-awaiting",
    title: "مقال تجريبي ٥",
    language: "ar",
    stage: null,
    faith: null,
    readingMinutes: 2,
    paragraphs: [null],
  },
];

export interface LibraryMockContext {
  baseUrl: string;
  latency: number;
  surfaceDisabled?: boolean;
  actor: () => Actor | null;
  activeVersionId: () => string;
  document: (versionId?: string) => AssessmentVersionData;
  csrfValid: (request: Request) => boolean;
  pathwayReferralActive?: () => boolean;
  trackingSettings?: (accountId: string) => { timeZone: string; startedOn: string } | null;
  storedFaith?: (accountId: string) => string | null;
  latestStage?: (accountId: string) => number | null;
  now?: () => number;
  /** SHA-256 of the daily-pick input as an integer (tests may hold it to open a race window). */
  digest?: (input: string) => Promise<bigint>;
}

const asObject = (x: unknown): Record<string, unknown> =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

function articlesOf(doc: AssessmentVersionData): MockArticle[] {
  return arr((doc as unknown as Record<string, unknown>).articles).map((v) => {
    const x = asObject(v);
    return {
      key: String(x.key ?? ""),
      title: String(x.title ?? ""),
      language: String(x.language ?? ""),
      stage: typeof x.stage === "number" ? x.stage : null,
      faith: typeof x.faith === "string" ? x.faith : null,
      readingMinutes: typeof x.readingMinutes === "number" ? x.readingMinutes : 0,
      paragraphs: arr(x.paragraphs).map((p) => (typeof p === "string" ? p : null)),
    };
  });
}

function faithOptionsOf(doc: AssessmentVersionData): string[] {
  const emergency = asObject((doc as unknown as Record<string, unknown>).emergency);
  return arr(emergency.faithOptions)
    .map((v) => String(asObject(v).key ?? ""))
    .filter(Boolean);
}

function effectiveFaithOf(stored: string | null, doc: AssessmentVersionData): string {
  const options = faithOptionsOf(doc);
  return stored && options.includes(stored) ? stored : "islam";
}

function isVisible(article: MockArticle, faith: string): boolean {
  return (
    article.language === CONTENT_LANGUAGE && (article.faith === null || article.faith === faith)
  );
}

function isAvailable(article: MockArticle): boolean {
  return article.paragraphs.some((p) => p !== null);
}

function summaryOf(article: MockArticle, lastReadOn: string | null) {
  return {
    key: article.key,
    title: article.title,
    language: article.language,
    stage: article.stage,
    faith: article.faith,
    readingMinutes: article.readingMinutes,
    available: isAvailable(article),
    lastReadOn,
  };
}

const problem = (
  status: number,
  title: string,
  code?: string,
  fields?: string[],
  extra?: Record<string, unknown>,
) =>
  HttpResponse.json(
    {
      type: "about:blank",
      title,
      status,
      ...(code ? { code } : {}),
      ...(fields ? { fields } : {}),
      ...(extra ?? {}),
    },
    { status, headers: { ...noStore, "content-type": "application/problem+json" } },
  );

async function sha256BigInt(input: string): Promise<bigint> {
  const data = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return BigInt(`0x${hex}`);
}

export function createLibraryHandlers(
  store: LibraryStore,
  ctx: LibraryMockContext,
): RequestHandler[] {
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const pause = () =>
    ctx.latency > 0 ? new Promise<void>((r) => setTimeout(r, ctx.latency)) : Promise.resolve();
  const bucket = (accountId: string): AccountLibraryStore => {
    store.accounts[accountId] ??= { reads: [], dailyPicks: {} };
    return store.accounts[accountId]!;
  };

  const gate = (): { actor: Actor } | { response: Response } => {
    const actor = ctx.actor();
    if (!actor) return { response: problem(401, "authentication required") };
    if (ctx.surfaceDisabled)
      return {
        response: problem(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED"),
      };
    if (actor.roles.some((r) => (STAFF_ROLES as readonly string[]).includes(r)))
      return { response: problem(403, "participant only", "PARTICIPANT_ONLY") };
    if (!actor.emailVerified)
      return {
        response: problem(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED"),
      };
    if (actor.pendingConsents.length)
      return { response: problem(409, "consents required", "CONSENT_VERSION_STALE") };
    if (ctx.pathwayReferralActive?.())
      return { response: problem(409, "pathway referral active", "PATHWAY_REFERRAL_ACTIVE") };
    return { actor };
  };

  const lastReadOnFor = (accountId: string, articleKey: string): string | null => {
    const dates = bucket(accountId)
      .reads.filter((r) => r.articleKey === articleKey)
      .map((r) => r.localDate)
      .sort();
    return dates.length ? dates[dates.length - 1]! : null;
  };

  return [
    http.get(`${ctx.baseUrl}/library`, async () => {
      await pause();
      const g = gate();
      if ("response" in g) return g.response;
      const versionId = ctx.activeVersionId();
      const doc = ctx.document(versionId);
      const faith = effectiveFaithOf(ctx.storedFaith?.(g.actor.accountId) ?? null, doc);
      const stage = ctx.latestStage?.(g.actor.accountId) ?? null;
      const settings = ctx.trackingSettings?.(g.actor.accountId) ?? null;
      const visible = articlesOf(doc).filter((a) => isVisible(a, faith));
      return HttpResponse.json(
        {
          versionId,
          approvalStatus: "experimental",
          stage,
          articles: visible.map((a) =>
            summaryOf(a, settings ? lastReadOnFor(g.actor.accountId, a.key) : null),
          ),
        },
        { headers: noStore },
      );
    }),

    http.get(`${ctx.baseUrl}/library/daily`, async () => {
      await pause();
      const digest = ctx.digest ?? sha256BigInt;
      // The only await after the gates is the hash. After it, the actor, pathway, settings and
      // version are checked AGAIN and the pick is read-or-stored with nothing yielding in between
      // (insert-or-return-existing on the tuple), so a referral activated meanwhile answers 409
      // with no pick stored (GPT on #39). If the inputs changed while hashing, start over.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const before = gate();
        if ("response" in before) return before.response;
        const beforeSettings = ctx.trackingSettings?.(before.actor.accountId) ?? null;
        if (!beforeSettings) {
          return HttpResponse.json(
            { versionId: ctx.activeVersionId(), localDate: null, article: null },
            { headers: noStore },
          );
        }
        const beforeDay = localDate(new Date(now()), beforeSettings.timeZone);
        const hash = await digest(`${before.actor.accountId}:${beforeDay}`);

        const g = gate();
        if ("response" in g) return g.response;
        const settings = ctx.trackingSettings?.(g.actor.accountId) ?? null;
        if (!settings) {
          return HttpResponse.json(
            { versionId: ctx.activeVersionId(), localDate: null, article: null },
            { headers: noStore },
          );
        }
        const today = localDate(new Date(now()), settings.timeZone);
        if (g.actor.accountId !== before.actor.accountId || today !== beforeDay) continue;

        const versionId = ctx.activeVersionId();
        const doc = ctx.document(versionId);
        const stage = ctx.latestStage?.(g.actor.accountId) ?? null;
        const stageCol = stage ?? 0;
        const faith = effectiveFaithOf(ctx.storedFaith?.(g.actor.accountId) ?? null, doc);
        const candidates = articlesOf(doc).filter(
          (a) =>
            isVisible(a, faith) &&
            isAvailable(a) &&
            a.readingMinutes >= 2 &&
            a.readingMinutes <= 3 &&
            (a.stage === null || (stage !== null && a.stage === stage)),
        );
        const acct = bucket(g.actor.accountId);
        const tupleKey = `${today}|${versionId}|${stageCol}|${faith}`;
        const existingKey = acct.dailyPicks[tupleKey];
        const existingArticle = existingKey
          ? candidates.find((a) => a.key === existingKey)
          : undefined;
        if (existingArticle) {
          return HttpResponse.json(
            {
              versionId,
              localDate: today,
              article: summaryOf(
                existingArticle,
                lastReadOnFor(g.actor.accountId, existingArticle.key),
              ),
            },
            { headers: noStore },
          );
        }
        if (candidates.length === 0) {
          return HttpResponse.json(
            { versionId, localDate: today, article: null },
            { headers: noStore },
          );
        }
        const readBeforeToday = new Set(
          acct.reads
            .filter((r) => localDate(new Date(r.recordedAt), settings.timeZone) < today)
            .map((r) => r.articleKey),
        );
        const unread = candidates.filter((a) => !readBeforeToday.has(a.key));
        const pool = (unread.length > 0 ? unread : candidates)
          .slice()
          .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        const chosen = pool[Number(hash % BigInt(pool.length))]!;
        acct.dailyPicks[tupleKey] = chosen.key;
        return HttpResponse.json(
          {
            versionId,
            localDate: today,
            article: summaryOf(chosen, lastReadOnFor(g.actor.accountId, chosen.key)),
          },
          { headers: noStore },
        );
      }
      return problem(503, "please retry");
    }),

    http.get(`${ctx.baseUrl}/library/articles/:articleKey`, async ({ params }) => {
      await pause();
      const g = gate();
      if ("response" in g) return g.response;
      const articleKey = String(params.articleKey ?? "");
      if (!KEY.test(articleKey)) return problem(404, "article not found");
      const versionId = ctx.activeVersionId();
      const doc = ctx.document(versionId);
      const faith = effectiveFaithOf(ctx.storedFaith?.(g.actor.accountId) ?? null, doc);
      const article = articlesOf(doc).find(
        (a) => a.key === articleKey && isVisible(a, faith) && isAvailable(a),
      );
      if (!article) return problem(404, "article not found");
      return HttpResponse.json(
        {
          versionId,
          approvalStatus: "experimental",
          key: article.key,
          title: article.title,
          language: article.language,
          stage: article.stage,
          faith: article.faith,
          readingMinutes: article.readingMinutes,
          paragraphs: article.paragraphs,
        },
        { headers: noStore },
      );
    }),

    http.get(`${ctx.baseUrl}/library/reads`, async ({ request }) => {
      await pause();
      const g = gate();
      if ("response" in g) return g.response;
      const url = new URL(request.url);
      const from = url.searchParams.get("from") ?? "";
      const to = url.searchParams.get("to") ?? "";
      if (
        !isStrictDate(from) ||
        !isStrictDate(to) ||
        to < from ||
        (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY >= 92
      ) {
        return problem(422, "invalid date range", "RANGE_INVALID");
      }
      if (!ctx.trackingSettings?.(g.actor.accountId)) {
        return HttpResponse.json({ reads: [] }, { headers: noStore });
      }
      const reads = bucket(g.actor.accountId)
        .reads.filter((r) => r.localDate >= from && r.localDate <= to)
        .slice()
        .sort((a, b) => (a.readAt < b.readAt ? 1 : a.readAt > b.readAt ? -1 : 0))
        .map((r) => {
          const doc = ctx.document(r.versionId);
          const art = articlesOf(doc).find((a) => a.key === r.articleKey);
          return {
            readId: r.readId,
            versionId: r.versionId,
            article: { key: r.articleKey, title: art?.title ?? r.articleKey },
            readAt: r.readAt,
            localDate: r.localDate,
          };
        });
      return HttpResponse.json({ reads }, { headers: noStore });
    }),

    http.post(`${ctx.baseUrl}/library/reads`, async ({ request }) => {
      await pause();
      // Every await happens BEFORE the gates: from the first gate to the insert below nothing
      // yields, so the actor, pathway and version checked are the ones the write uses (GPT on #39).
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      // The API's order: no session → 401 before the CSRF check (middleware), then the gates.
      if (!ctx.actor()) return problem(401, "authentication required");
      if (!ctx.csrfValid(request)) return problem(403, "permission denied", "PERMISSION_DENIED");
      const g = gate();
      if ("response" in g) return g.response;
      const settings = ctx.trackingSettings?.(g.actor.accountId) ?? null;
      if (!settings) return problem(409, "set the tracking time zone first", "TIME_ZONE_REQUIRED");
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return problem(400, "request validation failed", undefined, ["/"]);
      }
      const allowed = ["versionId", "articleKey", "readAt"];
      if (Object.keys(body).some((k) => !allowed.includes(k))) {
        return problem(400, "request validation failed", undefined, ["/"]);
      }
      const fields: string[] = [];
      if (typeof body.versionId !== "string" || !body.versionId) fields.push("/versionId");
      if (typeof body.articleKey !== "string" || !KEY.test(body.articleKey))
        fields.push("/articleKey");
      if (typeof body.readAt !== "string" || !isStrictInstant(body.readAt)) fields.push("/readAt");
      if (fields.length) return problem(400, "request validation failed", undefined, fields);

      const readAt = new Date(body.readAt as string);
      const t = readAt.getTime();
      const day = localDate(readAt, settings.timeZone);
      if (t < now() - 7 * DAY || t > now() + 5 * 60_000 || day < settings.startedOn) {
        return problem(422, "time is out of range", "OCCURRED_AT_OUT_OF_RANGE");
      }

      const activeId = ctx.activeVersionId();
      if (body.versionId !== activeId) {
        return problem(409, "content version is stale", "CONTENT_VERSION_STALE", undefined, {
          currentVersionId: activeId,
        });
      }
      const doc = ctx.document(activeId);
      const faith = effectiveFaithOf(ctx.storedFaith?.(g.actor.accountId) ?? null, doc);
      const article = articlesOf(doc).find(
        (a) => a.key === body.articleKey && isVisible(a, faith) && isAvailable(a),
      );
      if (!article)
        return problem(422, "content key invalid", "CONTENT_KEY_INVALID", ["/articleKey"]);

      const acct = bucket(g.actor.accountId);
      const existing = acct.reads.find((r) => r.articleKey === article.key && r.localDate === day);
      if (existing) {
        const existingDoc = ctx.document(existing.versionId);
        const existingArt = articlesOf(existingDoc).find((a) => a.key === existing.articleKey);
        return HttpResponse.json(
          {
            readId: existing.readId,
            versionId: existing.versionId,
            article: { key: existing.articleKey, title: existingArt?.title ?? existing.articleKey },
            readAt: existing.readAt,
            localDate: existing.localDate,
          },
          { status: 200, headers: noStore },
        );
      }

      const created: ReadRecord = {
        readId: globalThis.crypto.randomUUID(),
        versionId: activeId,
        articleKey: article.key,
        readAt: readAt.toISOString(),
        localDate: day,
        recordedAt: now(),
      };
      acct.reads.push(created);
      return HttpResponse.json(
        {
          readId: created.readId,
          versionId: created.versionId,
          article: { key: created.articleKey, title: article.title },
          readAt: created.readAt,
          localDate: created.localDate,
        },
        { status: 201, headers: noStore },
      );
    }),
  ];
}
