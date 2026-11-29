import { http, HttpResponse, type RequestHandler } from "msw";
import {
  approvalItems,
  approvalType,
  validateDocument,
  diffHashes,
  type AssessmentVersionData,
  type ConsentDefinition,
} from "@masaha/assessment";
import type { Me, ReviewComment, Schemas } from "@masaha/contracts";
import { assessmentVersionData, MOCK_VERSION, consentTexts } from "./fixtures.js";
type Doc = Record<string, unknown>;
type Version = Schemas["AssessmentVersionSummary"] & {
  payload: Doc;
  hashes: Record<string, string>;
  approvals: Map<
    string,
    { invalidated: boolean; hash: string; actor: string; at: string; note: string | null }
  >;
};
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical((v as Doc)[k])]),
        )
      : v;
async function hash(v: unknown) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(canonical(v))),
  );
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function digest(payload: Doc) {
  return {
    payload,
    contentHash: await hash(payload),
    hashes: Object.fromEntries(
      await Promise.all(
        [...approvalItems(payload)].map(async ([k, v]) => [k, await hash(v)] as const),
      ),
    ),
  };
}
const summary = ({ payload: _p, hashes: _h, approvals: _a, ...s }: Version) => s;
const envelope = (v: Version) => ({
  versionId: v.versionId,
  status: v.status,
  payload: v.payload,
  contentHash: v.contentHash,
});
function items(v: Version) {
  return Object.entries(v.hashes).map(([itemKey, itemHash]) => {
    const a = v.approvals.get(itemKey);
    return {
      itemKey,
      itemHash,
      itemType: approvalType(itemKey),
      approvalStatus: a?.hash === itemHash && !a.invalidated ? "approved" : "experimental",
      approvedItemHash: a?.hash ?? null,
      staleApproval: !!a && (a.invalidated || a.hash !== itemHash),
      approvedBy: a?.actor ?? null,
      approvedAt: a?.at ?? null,
      note: a?.note ?? null,
    };
  });
}
const error = (status: number, title: string, code?: string, items?: string[]) =>
  HttpResponse.json(
    { type: "about:blank", status, title, ...(code ? { code } : {}), ...(items ? { items } : {}) },
    { status, headers: { "content-type": "application/problem+json" } },
  );
export function lifecycle(
  base: string,
  access: (r: Request) => Me | Response,
  comments: () => ReviewComment[],
  mode: "review" | "participants",
  /**
   * A seed successor (assessment-v1, contract 0.11.0-draft Upgrades): inserted as a draft, or —
   * `published`, the review-mode promotion — published with v0 retired.
   */
  successor?: { id: string; data: AssessmentVersionData; published: boolean },
): {
  active: () => string;
  document: (id: string) => AssessmentVersionData;
  handlers: RequestHandler[];
} {
  const store = new Map<string, Version>();
  let active = successor?.published ? successor.id : MOCK_VERSION;
  const fixture = { ...assessmentVersionData, consents: consentTexts };
  let ready: Promise<void> | undefined;
  function init() {
    return (ready ??= digest(fixture).then((doc) => {
      const now = new Date().toISOString();
      store.set(MOCK_VERSION, {
        ...doc,
        versionId: MOCK_VERSION,
        status: successor?.published ? "retired" : "published",
        createdAt: now,
        publishedAt: now,
        basedOnVersionId: null,
        approvals: new Map(),
      });
    }).then(async () => {
      if (!successor) return;
      const now = new Date().toISOString();
      store.set(successor.id, {
        ...(await digest({ ...successor.data, consents: consentTexts } as unknown as Doc)),
        versionId: successor.id,
        status: successor.published ? "published" : "draft",
        createdAt: now,
        publishedAt: successor.published ? now : null,
        basedOnVersionId: MOCK_VERSION,
        approvals: new Map(),
      } as Version);
    }));
  }
  const findings = (v: Version) =>
    validateDocument(
      v.payload,
      [...store.values()]
        .filter((p) => p.publishedAt)
        .flatMap((p) => p.payload.consents as ConsentDefinition[]),
    );
  const root = `${base}/admin/versions`;
  let previous = Promise.resolve();
  const route = (
    method: "get" | "post" | "put",
    url: string,
    perm: "read" | "content.approve" | "content.publish",
    handler: (r: Request, p: Record<string, string>, me: Me) => Response | Promise<Response>,
  ): RequestHandler =>
    http[method](url, async ({ request, params }) => {
      const me = access(request);
      if (me instanceof Response) return me;
      const allowed =
        perm === "read"
          ? me.permissions.some((p) => p === "content.approve" || p === "content.publish")
          : me.permissions.includes(perm);
      if (!allowed) return error(403, "permission denied", "PERMISSION_DENIED");
      const run = previous.then(async () => {
        await init();
        return handler(request, params as Record<string, string>, me);
      });
      previous = run.then(
        () => {},
        () => {},
      );
      try {
        return await run;
      } catch {
        return error(400, "invalid document");
      }
    });
  const version = (id: string) => store.get(id) ?? error(404, "version");
  function draft(id: string, request?: Request) {
    const v = version(id);
    if (v instanceof Response) return v;
    if (v.status !== "draft") return error(409, "not a draft", "VERSION_NOT_DRAFT");
    if (request) {
      const match = request.headers.get("if-match");
      if (!match) return error(428, "If-Match required");
      if (match !== v.contentHash && match !== `"${v.contentHash}"`)
        return error(412, "version changed", "VERSION_CHANGED");
    }
    return v;
  }
  return {
    active: () => active,
    document: (id: string) =>
      (store.get(id)?.payload as unknown as AssessmentVersionData) ??
      (successor && id === successor.id
        ? ({ ...successor.data, consents: consentTexts } as AssessmentVersionData)
        : fixture),
    handlers: [
      route("get", root, "read", () =>
        HttpResponse.json({
          publishMode: mode,
          versions: [...store.values()].reverse().map(summary),
        }),
      ),
      route("post", root, "content.approve", async (r) => {
        const { versionId, basedOnVersionId, payload } = await r.json();
        if (
          typeof versionId !== "string" ||
          !versionId ||
          !store.has(basedOnVersionId) ||
          !payload ||
          typeof payload !== "object" ||
          Array.isArray(payload)
        )
          return error(400, "invalid draft");
        if (store.has(versionId)) return error(409, "version exists", "VERSION_EXISTS");
        const v: Version = {
          versionId,
          basedOnVersionId,
          status: "draft",
          createdAt: new Date().toISOString(),
          ...(await digest(payload)),
          approvals: new Map(),
        };
        store.set(versionId, v);
        return HttpResponse.json(summary(v), { status: 201 });
      }),
      route("get", root + "/:id", "read", (_, { id }) => {
        const v = version(id!);
        return v instanceof Response ? v : HttpResponse.json({ ...summary(v), items: items(v) });
      }),
      route("get", root + "/:id/payload", "read", (_, { id }) => {
        const v = version(id!);
        return v instanceof Response
          ? v
          : HttpResponse.json(envelope(v), { headers: { ETag: `"${v.contentHash}"` } });
      }),
      route("put", root + "/:id/payload", "content.approve", async (r, { id }) => {
        const v = draft(id!, r);
        if (v instanceof Response) return v;
        const { payload } = await r.json();
        if (!payload || typeof payload !== "object" || Array.isArray(payload))
          return error(400, "invalid payload");
        const next = await digest(payload);
        for (const [key, approval] of v.approvals)
          if (next.hashes[key] !== v.hashes[key]) approval.invalidated = true;
        Object.assign(v, next);
        return HttpResponse.json(envelope(v));
      }),
      route("get", root + "/:id/diff", "read", (r, { id }) => {
        const against = new URL(r.url).searchParams.get("against");
        if (!against) return error(400, "against required");
        const a = version(against),
          b = version(id!);
        return a instanceof Response
          ? a
          : b instanceof Response
            ? b
            : HttpResponse.json({
                from: against,
                to: id,
                changes: diffHashes(a.hashes, b.hashes, a.payload, b.payload),
              });
      }),
      route("post", root + "/:id/validate", "read", (_, { id }) => {
        const v = version(id!);
        return v instanceof Response ? v : HttpResponse.json(findings(v));
      }),
      route("put", root + "/:id/approvals/:key", "content.approve", async (r, { id, key }, me) => {
        const v = draft(id!);
        if (v instanceof Response) return v;
        const { itemHash, approved, note } = await r.json();
        if (
          typeof approved !== "boolean" ||
          typeof itemHash !== "string" ||
          !itemHash ||
          (note !== null && note !== undefined && (typeof note !== "string" || note.length > 2000))
        )
          return error(400, "invalid approval");
        if (!Object.hasOwn(v.hashes, key!)) return error(404, "item");
        if (v.hashes[key!] !== itemHash) return error(409, "stale approval", "APPROVAL_STALE");
        if (approved)
          v.approvals.set(key!, {
            invalidated: false,
            hash: itemHash,
            actor: me.accountId,
            at: new Date().toISOString(),
            note: note ?? null,
          });
        else v.approvals.delete(key!);
        return HttpResponse.json(items(v).find((i) => i.itemKey === key)!);
      }),
      route("post", root + "/:id/publish", "content.publish", (r, { id }) => {
        const v = draft(id!, r);
        if (v instanceof Response) return v;
        const missing = items(v)
          .filter((i) => i.approvalStatus === "experimental")
          .map((i) => i.itemKey);
        if (!findings(v).ok || (mode === "participants" && missing.length))
          return error(
            409,
            "publish blocked",
            "PUBLISH_BLOCKED",
            mode === "participants" ? missing : [],
          );
        store.get(active)!.status = "retired";
        active = id!;
        v.status = "published";
        v.publishedAt = new Date().toISOString();
        return HttpResponse.json({
          ...summary(v),
          publishMode: mode,
          experimentalItems: missing.length,
        });
      }),
      route("get", base + "/admin/comments/export", "content.approve", (r) => {
        const q = new URL(r.url).searchParams;
        const list = comments().filter(
          (c) =>
            !q.has("assessmentVersionId") || c.assessmentVersionId === q.get("assessmentVersionId"),
        );
        if (!q.has("format") || q.get("format") === "json") return HttpResponse.json(list);
        if (q.get("format") !== "csv") return error(400, "invalid format");
        const fields = [
          "commentId",
          "attemptId",
          "assessmentVersionId",
          "itemType",
          "itemKey",
          "body",
          "authorId",
          "createdAt",
        ] as const;
        return new HttpResponse(
          [
            fields.join(","),
            ...list.map((c) =>
              fields
                .map(
                  (k) =>
                    '"' +
                    (/^\s*[=+@-]|^[\t\r\n]/.test(c[k]) ? "'" : "") +
                    c[k].replaceAll('"', '""') +
                    '"',
                )
                .join(","),
            ),
          ].join("\r\n"),
          { headers: { "content-type": "text/csv" } },
        );
      }),
    ],
  };
}
