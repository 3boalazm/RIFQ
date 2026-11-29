import { http, HttpResponse, type RequestHandler } from "msw";
import type { components } from "@masaha/contracts";
import { STAFF_ROLES, type AssessmentVersionData } from "@masaha/assessment";
import { isStrictDate, isStrictInstant, localDate } from "./tracking.js";

const noStore = { "cache-control": "no-store" } as const;
type Actor = {
  accountId: string;
  roles: string[];
  pendingConsents: string[];
  guest: boolean;
  emailVerified: boolean;
};
type Step = { index: number; text: string | null; hasIllustration?: boolean };
type Exercise = { key: string; title: string; steps: Step[]; timerSeconds: number | null };
type Tool = {
  key: string;
  kind: string;
  title: string;
  steps?: Step[];
  breathing?: { phases: { key: string; title: string; seconds: number }[]; cycles: number } | null;
  faithVariants?: Record<string, { steps: Step[] }>;
};
type Session = {
  sessionId: string;
  versionId: string;
  exerciseKey: string;
  startedAt: string;
  endedAt: string;
  localDate: string;
  completedSteps: number;
};
type Use = {
  useId: string;
  versionId: string;
  toolKey: string;
  cravingBefore: number;
  cravingAfter: number | null;
  startedAt: string;
  endedAt: string;
  localDate: string;
};
type Stored = { sessions: Session[]; uses: Use[]; faith: string | null };
type EmergencyContent = { faithOptions: { key: string; title: string }[]; tools: Tool[] };

export interface ExerciseStore {
  accounts: Record<string, Stored>;
}
export function createExerciseStore(): ExerciseStore {
  return { accounts: {} };
}
export interface ExerciseMockContext {
  baseUrl: string;
  latency: number;
  surfaceDisabled?: boolean;
  actor: () => Actor | null;
  activeVersionId: () => string;
  document: (versionId?: string) => AssessmentVersionData;
  csrfValid: (request: Request) => boolean;
  pathwayReferralActive?: () => boolean;
  trackingSettings?: (accountId: string) => { timeZone: string; startedOn: string } | null;
  now?: () => number;
}

const asObject = (x: unknown): Record<string, unknown> =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const steps = (x: unknown): Step[] =>
  arr(x).map((v, index) => {
    const item = asObject(v);
    return {
      index,
      text: typeof item.text === "string" ? item.text : null,
      ...(item.illustration === true || item.hasIllustration === true
        ? { hasIllustration: true }
        : {}),
    };
  });
const exercises = (doc: AssessmentVersionData): Exercise[] =>
  arr((doc as unknown as Record<string, unknown>).exercises).map((v) => {
    const x = asObject(v);
    return {
      key: String(x.key ?? ""),
      title: String(x.title ?? ""),
      steps: steps(x.steps),
      timerSeconds: typeof x.timerSeconds === "number" ? x.timerSeconds : null,
    };
  });
const emergency = (doc: AssessmentVersionData): EmergencyContent => {
  const x = asObject((doc as unknown as Record<string, unknown>).emergency);
  return {
    faithOptions: arr(x.faithOptions).map((v) => asObject(v) as { key: string; title: string }),
    tools: arr(x.tools).map((v) => asObject(v) as Tool),
  };
};
const problem = (
  status: number,
  title: string,
  code?: string,
  fields?: string[],
  extra: Record<string, unknown> = {},
) =>
  HttpResponse.json(
    {
      type: "about:blank",
      title,
      status,
      ...(code ? { code } : {}),
      ...(fields ? { fields } : {}),
      ...extra,
    },
    { status, headers: { ...noStore, "content-type": "application/problem+json" } },
  );
const ok = (body: unknown, status = 200) =>
  HttpResponse.json(body as never, { status, headers: noStore });
const invalid = (fields: string[]) =>
  problem(400, "request validation failed", undefined, undefined, {
    detail: `invalid: ${fields.join(", ")}`,
  });
const keyPattern = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const isInt = (v: unknown, lo: number, hi: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const dateOnly = (s: string) => Date.parse(`${s}T00:00:00.000Z`);

export function createExercisesHandlers(
  store: ExerciseStore,
  ctx: ExerciseMockContext,
): RequestHandler[] {
  const pause = () =>
    ctx.latency > 0
      ? new Promise<void>((resolve) => setTimeout(resolve, ctx.latency))
      : Promise.resolve();
  const activeId = () => ctx.activeVersionId();
  const docFor = (versionId?: string) =>
    ctx.document(versionId ?? activeId());
  const getStore = (actor: Actor): Stored =>
    (store.accounts[actor.accountId] ??= { sessions: [], uses: [], faith: null });
  const gate = (
    request: Request,
    verified = true,
  ): { actor: Actor; data: Stored } | { denied: Response } => {
    const actor = ctx.actor();
    if (!actor) return { denied: problem(401, "authentication required") };
    if (request.method !== "GET" && !ctx.csrfValid(request))
      return { denied: problem(403, "permission denied", "PERMISSION_DENIED") };
    if (ctx.surfaceDisabled)
      return {
        denied: problem(403, "participant surface disabled", "PARTICIPANT_SURFACE_DISABLED"),
      };
    if (actor.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role)))
      return { denied: problem(403, "participants only", "PARTICIPANT_ONLY") };
    if (verified && !actor.emailVerified)
      return { denied: problem(403, "email verification required", "EMAIL_VERIFICATION_REQUIRED") };
    if (actor.pendingConsents.length)
      return { denied: problem(409, "consents required", "CONSENT_VERSION_STALE") };
    return { actor, data: getStore(actor) };
  };
  const selfGuided = (): Response | null =>
    ctx.pathwayReferralActive?.()
      ? problem(409, "self-guided pathway is closed", "PATHWAY_REFERRAL_ACTIVE")
      : null;
  const contentVersion = (
    requested: string,
  ): { id: string; doc: AssessmentVersionData } | Response => {
    const id = activeId();
    if (requested !== id)
      return problem(409, "content version is stale", "CONTENT_VERSION_STALE", undefined, {
        currentVersionId: id,
      });
    return { id, doc: docFor(id) };
  };
  const toolsFor = (doc: AssessmentVersionData, faith: string) =>
    emergency(doc).tools.map((tool) => {
      if (tool.kind === "faith")
        return {
          key: tool.key,
          kind: "faith" as const,
          title: tool.title,
          steps: steps(tool.faithVariants?.[faith]?.steps),
          faith,
        };
      if (tool.kind === "breathing")
        return {
          key: tool.key,
          kind: "breathing" as const,
          title: tool.title,
          steps: steps(tool.steps),
          breathing: tool.breathing ?? null,
        };
      return {
        key: tool.key,
        kind: tool.kind as "reminder" | "focusGame" | "approachAvoidance",
        title: tool.title,
        steps: steps(tool.steps),
      };
    });
  const range = (from: string | null, to: string | null): { from: string; to: string } | null => {
    if (
      !isStrictDate(from) ||
      !isStrictDate(to) ||
      dateOnly(to) < dateOnly(from) ||
      (dateOnly(to) - dateOnly(from)) / 86_400_000 > 91
    )
      return null;
    return { from, to };
  };
  const inRange = (date: string, r: { from: string; to: string }) => date >= r.from && date <= r.to;
  const sessionOut = (row: Session): components["schemas"]["ExerciseSession"] => {
    const item = exercises(docFor(row.versionId)).find((x) => x.key === row.exerciseKey);
    return {
      sessionId: row.sessionId,
      versionId: row.versionId,
      exercise: { key: row.exerciseKey, title: item?.title ?? row.exerciseKey },
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      localDate: row.localDate,
      completedSteps: row.completedSteps,
      completed: !!item && row.completedSteps === item.steps.length,
    };
  };
  const useOut = (row: Use): components["schemas"]["EmergencyUse"] => {
    const tool = emergency(docFor(row.versionId)).tools.find((x) => x.key === row.toolKey);
    return {
      useId: row.useId,
      versionId: row.versionId,
      tool: { key: row.toolKey, title: tool?.title ?? row.toolKey },
      cravingBefore: row.cravingBefore,
      cravingAfter: row.cravingAfter,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      localDate: row.localDate,
    };
  };

  return [
    http.get(`${ctx.baseUrl}/exercises`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const blocked = selfGuided();
      if (blocked) return blocked;
      const versionId = activeId();
      return ok({
        versionId,
        approvalStatus: "experimental",
        exercises: exercises(docFor(versionId)).map((item) => ({
          ...item,
          available: item.steps.some((s) => s.text !== null),
        })),
      });
    }),
    http.get(`${ctx.baseUrl}/exercises/sessions`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const blocked = selfGuided();
      if (blocked) return blocked;
      const url = new URL(request.url);
      const r = range(url.searchParams.get("from"), url.searchParams.get("to"));
      if (!r) return problem(422, "invalid date range", "RANGE_INVALID");
      const settings = ctx.trackingSettings?.(g.actor.accountId);
      if (!settings) return ok({ sessions: [] });
      return ok({
        sessions: g.data.sessions.filter((x) => inRange(x.localDate, r)).map(sessionOut),
      });
    }),
    http.post(`${ctx.baseUrl}/exercises/sessions`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const blocked = selfGuided();
      if (blocked) return blocked;
      const body = await request.json().catch(() => null);
      const x = asObject(body);
      const allowed = ["versionId", "exerciseKey", "startedAt", "endedAt", "completedSteps"];
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(x).some((k) => !allowed.includes(k))
      )
        return invalid(["/"]);
      const bad: string[] = [];
      if (typeof x.versionId !== "string" || !x.versionId) bad.push("/versionId");
      if (typeof x.exerciseKey !== "string" || !keyPattern.test(x.exerciseKey))
        bad.push("/exerciseKey");
      if (!isStrictInstant(x.startedAt)) bad.push("/startedAt");
      if (!isStrictInstant(x.endedAt)) bad.push("/endedAt");
      if (!isInt(x.completedSteps, 0, 50)) bad.push("/completedSteps");
      if (bad.length) return invalid(bad);
      const settings = ctx.trackingSettings?.(g.actor.accountId);
      if (!settings) return problem(409, "tracking time zone required", "TIME_ZONE_REQUIRED");
      const v = contentVersion(x.versionId as string);
      if (v instanceof Response) return v;
      const item = exercises(v.doc).find((e) => e.key === x.exerciseKey);
      if (!item || item.steps.every((s) => s.text === null))
        return problem(422, "content key invalid", "CONTENT_KEY_INVALID", ["/exerciseKey"]);
      if ((x.completedSteps as number) > item.steps.length)
        return problem(422, "content key invalid", "CONTENT_KEY_INVALID", ["/completedSteps"]);
      const started = new Date(x.startedAt as string);
      const ended = new Date(x.endedAt as string);
      const now = ctx.now?.() ?? Date.now();
      if (
        ended < started ||
        started.getTime() < now - 7 * 86_400_000 ||
        ended.getTime() > now + 300_000 ||
        localDate(started, settings.timeZone) < settings.startedOn
      )
        return problem(422, "time is out of range", "OCCURRED_AT_OUT_OF_RANGE");
      const row: Session = {
        sessionId: crypto.randomUUID(),
        versionId: v.id,
        exerciseKey: item.key,
        startedAt: started.toISOString(),
        endedAt: ended.toISOString(),
        localDate: localDate(started, settings.timeZone),
        completedSteps: x.completedSteps as number,
      };
      g.data.sessions.push(row);
      return ok(sessionOut(row), 201);
    }),
    http.get(`${ctx.baseUrl}/exercises/adherence`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const blocked = selfGuided();
      if (blocked) return blocked;
      const settings = ctx.trackingSettings?.(g.actor.accountId);
      if (!settings)
        return ok({
          timeZone: null,
          today: null,
          completedSessionsLast7Days: 0,
          completedSessionsLast28Days: 0,
          activeDaysLast7Days: 0,
          activeDaysLast28Days: 0,
        });
      const today = localDate(new Date(ctx.now?.() ?? Date.now()), settings.timeZone);
      const now = dateOnly(today);
      const start = dateOnly(settings.startedOn);
      const from28 = new Date(Math.max(start, now - 27 * 86_400_000)).toISOString().slice(0, 10);
      const from7 = new Date(Math.max(start, now - 6 * 86_400_000)).toISOString().slice(0, 10);
      const completed = g.data.sessions.filter((row) => {
        const item = exercises(docFor(row.versionId)).find((x) => x.key === row.exerciseKey);
        return (
          !!item &&
          row.completedSteps === item.steps.length &&
          row.completedSteps > 0 &&
          row.localDate >= from28 &&
          row.localDate <= today
        );
      });
      const last7 = completed.filter((r) => r.localDate >= from7);
      return ok({
        timeZone: settings.timeZone,
        today,
        completedSessionsLast7Days: last7.length,
        completedSessionsLast28Days: completed.length,
        activeDaysLast7Days: new Set(last7.map((r) => r.localDate)).size,
        activeDaysLast28Days: new Set(completed.map((r) => r.localDate)).size,
      });
    }),
    http.get(`${ctx.baseUrl}/emergency/tools`, async ({ request }) => {
      await pause();
      const g = gate(request, false);
      if ("denied" in g) return g.denied;
      const versionId = activeId();
      const content = emergency(docFor(versionId));
      const offered = !!g.data.faith && content.faithOptions.some((x) => x.key === g.data.faith);
      const faith = offered ? g.data.faith! : "islam";
      return ok({
        versionId,
        approvalStatus: "experimental",
        faith,
        tools: toolsFor(docFor(versionId), faith),
      });
    }),
    http.get(`${ctx.baseUrl}/participant/preferences`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const content = emergency(docFor());
      const offered = !!g.data.faith && content.faithOptions.some((x) => x.key === g.data.faith);
      return ok({
        faith: offered ? g.data.faith! : "islam",
        storedFaithOffered: offered,
        faithOptions: content.faithOptions,
      });
    }),
    http.put(`${ctx.baseUrl}/participant/preferences`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const body = await request.json().catch(() => null);
      const x = asObject(body);
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(x).some((k) => k !== "faith") ||
        typeof x.faith !== "string" ||
        !keyPattern.test(x.faith)
      )
        return invalid(["/faith"]);
      const content = emergency(docFor());
      if (!content.faithOptions.some((o) => o.key === x.faith))
        return problem(422, "content key invalid", "CONTENT_KEY_INVALID", ["/faith"]);
      g.data.faith = x.faith;
      return ok({ faith: x.faith, storedFaithOffered: true, faithOptions: content.faithOptions });
    }),
    http.get(`${ctx.baseUrl}/emergency/uses`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const url = new URL(request.url);
      const r = range(url.searchParams.get("from"), url.searchParams.get("to"));
      if (!r) return problem(422, "invalid date range", "RANGE_INVALID");
      if (!ctx.trackingSettings?.(g.actor.accountId)) return ok({ uses: [] });
      return ok({ uses: g.data.uses.filter((x) => inRange(x.localDate, r)).map(useOut) });
    }),
    http.post(`${ctx.baseUrl}/emergency/uses`, async ({ request }) => {
      await pause();
      const g = gate(request);
      if ("denied" in g) return g.denied;
      const body = await request.json().catch(() => null);
      const x = asObject(body);
      const allowed = [
        "versionId",
        "toolKey",
        "cravingBefore",
        "cravingAfter",
        "startedAt",
        "endedAt",
      ];
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(x).some((k) => !allowed.includes(k))
      )
        return invalid(["/"]);
      const bad: string[] = [];
      if (typeof x.versionId !== "string" || !x.versionId) bad.push("/versionId");
      if (typeof x.toolKey !== "string" || !keyPattern.test(x.toolKey)) bad.push("/toolKey");
      if (!isInt(x.cravingBefore, 0, 10)) bad.push("/cravingBefore");
      if (x.cravingAfter !== null && !isInt(x.cravingAfter, 0, 10)) bad.push("/cravingAfter");
      if (!isStrictInstant(x.startedAt)) bad.push("/startedAt");
      if (!isStrictInstant(x.endedAt)) bad.push("/endedAt");
      if (bad.length) return invalid(bad);
      const settings = ctx.trackingSettings?.(g.actor.accountId);
      if (!settings) return problem(409, "tracking time zone required", "TIME_ZONE_REQUIRED");
      const v = contentVersion(x.versionId as string);
      if (v instanceof Response) return v;
      const tool = emergency(v.doc).tools.find((item) => item.key === x.toolKey);
      if (!tool) return problem(422, "content key invalid", "CONTENT_KEY_INVALID", ["/toolKey"]);
      const started = new Date(x.startedAt as string);
      const ended = new Date(x.endedAt as string);
      const now = ctx.now?.() ?? Date.now();
      if (
        ended < started ||
        started.getTime() < now - 7 * 86_400_000 ||
        ended.getTime() > now + 300_000 ||
        localDate(started, settings.timeZone) < settings.startedOn
      )
        return problem(422, "time is out of range", "OCCURRED_AT_OUT_OF_RANGE");
      const row: Use = {
        useId: crypto.randomUUID(),
        versionId: v.id,
        toolKey: tool.key,
        cravingBefore: x.cravingBefore as number,
        cravingAfter: x.cravingAfter as number | null,
        startedAt: started.toISOString(),
        endedAt: ended.toISOString(),
        localDate: localDate(started, settings.timeZone),
      };
      g.data.uses.push(row);
      return ok(useOut(row), 201);
    }),
  ];
}
