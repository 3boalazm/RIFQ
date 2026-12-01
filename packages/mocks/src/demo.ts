/**
 * The populated demo for the mock build (`demo: true`, `?mock=demo`, or the web build's
 * `NEXT_PUBLIC_MOCK_DEMO=on`). Mock-only: nothing here is reachable from an API build, and the real
 * server never sees any of it.
 *
 * Everything is derived, never invented clinical copy (AGENTS.md rules 3 and 4):
 *  - the participant's two attempts are the seed's own demo cases (`data/assessment-v0.json`),
 *    expanded to per-item answers and evaluated by the real engine on hydration;
 *  - triggers, channels, exercises, tools and their titles come from the seed versions;
 *  - where the seed has an empty slot (exercise steps, faith content, article text) the demo shows
 *    one neutral placeholder line, `DEMO_PLACEHOLDER`, that says it awaits the consultant.
 *
 * Numbers (cravings, moods, minutes) come from a fixed-seed generator, so every visitor starts
 * from the same demo, relative to today.
 */
import {
  buildQuestionnaire,
  expandDemoCase,
  isAnswerValue,
  type AnswerValue,
  type AssessmentAnswers,
  type AssessmentVersionData,
  type CompressedDemoCase,
} from "@masaha/assessment";
import type { InviteSummary } from "@masaha/contracts";
import type { MockSession } from "./fixtures.js";
import type { ExerciseStore } from "./exercises.js";
import type { InsightStore } from "./insights.js";
import type { LibraryStore, MockArticle } from "./library.js";
import { hydrateParticipantStore, type ParticipantStore } from "./participant.js";
import type { ReportStore } from "./report.js";
import { localDate, type TrackingStore } from "./tracking.js";

export const DEMO_VERSION_ID = "assessment-v2-demo";
/** The one line shown wherever the seed has an empty clinical slot. Not clinical text. */
export const DEMO_PLACEHOLDER = "نص مؤقت للعرض، بانتظار اعتماد الاستشاري";
export const DEMO_TIME_ZONE = "Asia/Riyadh";
const DAY_MS = 86_400_000;
const STEPS_PER_SLOT = 3;

const arabicDigits = (n: number) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]!);

/** Neutral demo articles: placeholder titles and text only, across stages and one faith item. */
export const DEMO_ARTICLES: MockArticle[] = [
  { stage: null, faith: null, readingMinutes: 2 },
  { stage: null, faith: null, readingMinutes: 3 },
  { stage: 1, faith: null, readingMinutes: 2 },
  { stage: 2, faith: null, readingMinutes: 3 },
  { stage: 2, faith: null, readingMinutes: 2 },
  { stage: 3, faith: null, readingMinutes: 3 },
  { stage: null, faith: "islam", readingMinutes: 2 },
  { stage: null, faith: null, readingMinutes: 6 },
].map((article, index) => ({
  key: `art-demo-${index + 1}`,
  title: `مقال للعرض ${arabicDigits(index + 1)}`,
  language: "ar",
  ...article,
  paragraphs: [DEMO_PLACEHOLDER, DEMO_PLACEHOLDER, DEMO_PLACEHOLDER],
}));

type Step = { text: string | null; illustration?: boolean };
const placeholderSteps = (): Step[] =>
  Array.from({ length: STEPS_PER_SLOT }, (_, index) => ({
    text: `الخطوة ${arabicDigits(index + 1)}: ${DEMO_PLACEHOLDER}`,
    illustration: false,
  }));
/** A slot list keeps its shape; only an empty slot list is replaced by placeholder steps. */
const fillSteps = (steps: unknown): Step[] | undefined => {
  if (!Array.isArray(steps)) return undefined;
  if (steps.length === 0) return [];
  return (steps as Step[]).every((step) => step.text === null) ? placeholderSteps() : steps;
};

/**
 * The demo version: assessment-v1 (v0 + exercises + emergency) with placeholder steps in the empty
 * slots, plus the demo articles. Breathing timings stay null: a timing is a clinical parameter.
 */
export function demoVersionData(v1: AssessmentVersionData): AssessmentVersionData {
  const raw = v1 as unknown as {
    exercises?: Record<string, unknown>[];
    emergency?: { faithOptions?: unknown[]; tools?: Record<string, unknown>[] };
  };
  const exercises = (raw.exercises ?? []).map((exercise) => ({
    ...exercise,
    steps: fillSteps(exercise.steps) ?? [],
  }));
  const tools = (raw.emergency?.tools ?? []).map((tool) => {
    const filled: Record<string, unknown> = { ...tool };
    const steps = fillSteps(tool.steps);
    if (steps) filled.steps = steps;
    const variants = tool.faithVariants as Record<string, { steps: Step[] }> | undefined;
    if (variants) {
      filled.faithVariants = Object.fromEntries(
        Object.entries(variants).map(([key, variant]) => [
          key,
          { ...variant, steps: fillSteps(variant.steps) ?? [] },
        ]),
      );
    }
    return filled;
  });
  return {
    ...v1,
    exercises,
    emergency: { ...raw.emergency, tools },
    articles: DEMO_ARTICLES,
  } as unknown as AssessmentVersionData;
}

/** Deterministic pseudo-random numbers (mulberry32), so the demo is the same for every visitor. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}

/**
 * Per-item answers for the participant questionnaire from one compressed demo case: the inverse of
 * `toAssessmentAnswers`, read through the real item list so every answer is one the item accepts.
 */
export function answersFromDemoCase(
  version: AssessmentVersionData,
  sex: string,
  demoCase: CompressedDemoCase,
): [string, AnswerValue][] {
  const expanded = expandDemoCase(version, demoCase) as AssessmentAnswers & {
    [section: string]: Record<string, unknown>;
  };
  return buildQuestionnaire(version, sex).map((item) => {
    const [section = "", ...rest] = item.itemKey.split(".");
    const raw = (expanded[section] as Record<string, unknown> | undefined)?.[rest.join(".")];
    const candidate: unknown =
      item.kind === "scale" && typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
    if (candidate !== undefined && isAnswerValue(item, candidate)) {
      return [item.itemKey, candidate as AnswerValue];
    }
    // The case says nothing about this item: the item's own first choice, never typed text.
    if (item.kind === "scale") return [item.itemKey, item.scale?.min ?? 0];
    if (item.kind === "single") return [item.itemKey, item.options?.[0]?.value ?? ""];
    return [item.itemKey, []];
  });
}

export interface DemoTargets {
  now: number;
  document: (versionId?: string) => AssessmentVersionData;
  reviewer: MockSession;
  trackingStore: TrackingStore;
  exerciseStore: ExerciseStore;
  libraryStore: LibraryStore;
  insightStore: InsightStore;
  reportStore: ReportStore;
  /** Present only when the participant surface is served. */
  participantAccountId?: string;
  reviewTargetKeys: (versionId: string) => { itemKey: string; itemType: string }[];
}

export interface DemoInvite {
  token: string;
  invite: {
    inviteId: string;
    email: string;
    role: "reviewer";
    expiresAt: string;
    status: InviteSummary["status"];
  };
}

const at = (localDay: string, time: string) => new Date(`${localDay}T${time}:00+03:00`);
const shift = (day: string, days: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The participant's two attempts: demo case 0, then a reassessment from demo case 2. */
export function seedDemoParticipant(
  accountId: string,
  document: (versionId?: string) => AssessmentVersionData,
  now: number,
): ParticipantStore {
  const version = document(DEMO_VERSION_ID);
  const cases = version.demoCases ?? [];
  const first = cases[0];
  const second = cases[2] ?? cases[0];
  if (!first || !second) throw new Error("demo: the seed has no demo cases");
  const sex = first.sel.sex ?? "m";
  const ageBand = first.sel.age ?? "18-24";
  const iso = (ms: number) => new Date(ms).toISOString();
  const attempt = (
    attemptId: string,
    demoCase: CompressedDemoCase,
    submittedMs: number,
    previousAttemptId: string | null,
  ) => ({
    subjectId: accountId,
    attemptId,
    assessmentVersionId: DEMO_VERSION_ID,
    status: "submitted" as const,
    startedAt: iso(submittedMs - 18 * 60_000),
    submittedAt: iso(submittedMs),
    previousAttemptId,
    ageBand,
    sex,
    answers: answersFromDemoCase(version, sex, demoCase),
  });
  const store = hydrateParticipantStore(
    {
      nextAttempt: 2,
      attempts: [
        attempt("demo-attempt-1", first, now - 28 * DAY_MS, null),
        attempt("demo-attempt-2", second, now - 2 * DAY_MS, "demo-attempt-1"),
      ],
    },
    document,
  );
  if (!store) throw new Error("demo: participant attempts did not hydrate");
  return store;
}

/** Four weeks of linked records for the participant, plus the reviewer's attempts and comments. */
export function seedDemo(targets: DemoTargets): { nextAttempt: number; invites: DemoInvite[] } {
  const { now, document } = targets;
  const random = generator(20261130);
  const version = document(DEMO_VERSION_ID) as unknown as {
    triggers?: { key: string }[];
    channels?: { key: string }[];
    exercises?: { key: string; steps?: unknown[] }[];
    emergency?: { tools?: { key: string; kind?: string }[] };
  };
  const today = localDate(new Date(now), DEMO_TIME_ZONE);
  const iso = (date: Date) => date.toISOString();

  if (targets.participantAccountId) {
    const accountId = targets.participantAccountId;
    const triggers = (version.triggers ?? []).map((t) => t.key).filter((k) => k !== "urge");
    const channels = (version.channels ?? []).map((c) => c.key);
    const startedOn = shift(today, -29);
    const tracking = { settings: { timeZone: DEMO_TIME_ZONE, startedOn }, checkIns: [], lapses: [] } as
      TrackingStore["accounts"][string];
    // Lapses 24, 15 and 6 days ago: a current streak of 6 days, a longest of 9.
    const lapseDays = new Set([24, 15, 6]);
    for (let back = 28; back >= 0; back -= 1) {
      const day = shift(today, -back);
      // Craving eases over the month; evenings run higher than mornings (the insights' peak hours).
      const base = Math.max(1, Math.round(7 - (28 - back) * 0.15));
      const slots: [string, number][] = [
        [`09:${String(random.int(0, 50)).padStart(2, "0")}`, Math.max(0, base - 2 + random.int(-1, 1))],
        [`21:${String(random.int(0, 50)).padStart(2, "0")}`, Math.min(10, base + random.int(0, 2))],
      ];
      for (const [slot, [time, craving]] of slots.entries()) {
        let occurred = at(day, time);
        // Today's morning check-in still shows before 09:00: it moves to a little before now, so
        // the demo's home opens with the day started rather than two empty moments.
        if (back === 0 && slot === 0 && occurred.getTime() > now) {
          occurred = new Date(Math.max(at(day, "00:05").getTime(), now - 20 * 60_000));
        }
        if (occurred.getTime() > now) continue;
        tracking.checkIns.push({
          checkInId: `demo-checkin-${day}-${time}`,
          versionId: DEMO_VERSION_ID,
          occurredAt: iso(occurred),
          localDate: day,
          craving,
          mood: Math.min(5, Math.max(1, 5 - Math.round(craving / 3) + random.int(-1, 0))),
          triggerKeys: craving >= 5 ? [random.pick(triggers), random.pick(triggers)].filter(
            (key, index, list) => list.indexOf(key) === index,
          ) : craving >= 3 ? [random.pick(triggers)] : [],
        });
      }
      if (lapseDays.has(back) && channels.length > 0) {
        const occurred = at(day, `22:${String(random.int(10, 40))}`);
        const recorded = new Date(occurred.getTime() + 25 * 60_000);
        tracking.lapses.push({
          lapseId: `demo-lapse-${day}`,
          versionId: DEMO_VERSION_ID,
          occurredAt: iso(occurred),
          localDate: day,
          durationMinutes: random.int(10, 45),
          channelKey: random.pick(channels),
          triggerKey: random.pick(triggers),
          actionChannelKey: random.pick(channels),
          recordedAt: iso(recorded),
          deletableUntil: iso(new Date(recorded.getTime() + DAY_MS)),
        });
      }
    }
    targets.trackingStore.accounts[accountId] = tracking;

    const exercises = version.exercises ?? [];
    const tools = (version.emergency?.tools ?? []).filter((tool) => tool.kind !== "reminder");
    const sessions = [26, 23, 20, 18, 14, 12, 9, 7, 5, 3, 1].flatMap((back, index) => {
      const exercise = exercises[index % Math.max(1, exercises.length)];
      if (!exercise) return [];
      const day = shift(today, -back);
      const started = at(day, `19:${String(random.int(0, 40)).padStart(2, "0")}`);
      const stepCount = Array.isArray(exercise.steps) ? exercise.steps.length : STEPS_PER_SLOT;
      return [
        {
          sessionId: `demo-session-${back}`,
          versionId: DEMO_VERSION_ID,
          exerciseKey: exercise.key,
          startedAt: iso(started),
          endedAt: iso(new Date(started.getTime() + random.int(4, 12) * 60_000)),
          localDate: day,
          completedSteps: index % 4 === 3 ? Math.max(0, stepCount - 1) : stepCount,
        },
      ];
    });
    const uses = [22, 16, 11, 6, 2].flatMap((back) => {
      const tool = tools.length ? random.pick(tools) : undefined;
      if (!tool) return [];
      const day = shift(today, -back);
      const started = at(day, `22:${String(random.int(0, 30)).padStart(2, "0")}`);
      const before = random.int(6, 9);
      return [
        {
          useId: `demo-use-${back}`,
          versionId: DEMO_VERSION_ID,
          toolKey: tool.key,
          cravingBefore: before,
          cravingAfter: Math.max(0, before - random.int(2, 4)),
          startedAt: iso(started),
          endedAt: iso(new Date(started.getTime() + random.int(3, 8) * 60_000)),
          localDate: day,
        },
      ];
    });
    targets.exerciseStore.accounts[accountId] = { sessions, uses, faith: "islam" };

    const reads = [25, 19, 13, 8, 4, 1].map((back, index) => {
      const day = shift(today, -back);
      const read = at(day, "08:30");
      const article = DEMO_ARTICLES[index % DEMO_ARTICLES.length]!;
      return {
        readId: `demo-read-${back}`,
        versionId: DEMO_VERSION_ID,
        articleKey: article.key,
        readAt: iso(read),
        localDate: day,
        recordedAt: read.getTime(),
      };
    });
    targets.libraryStore.accounts[accountId] = { reads, dailyPicks: {} };
    targets.insightStore.settings[accountId] = { riskReminder: true, checkInReminder: true };

    // Share links: one live (opened twice), one revoked. Their tokens are not known to anyone, so
    // the demo lists them without being able to open them; a new link made in the demo opens.
    const hex = () => Array.from({ length: 64 }, () => random.int(0, 15).toString(16)).join("");
    targets.reportStore.grants.push(
      {
        shareId: "demo-share-live",
        accountId,
        tokenHash: hex(),
        createdAt: now - 5 * DAY_MS,
        expiresAt: now + 9 * DAY_MS,
        revokedAt: null,
        accessCount: 2,
        lastAccessedAt: now - 3 * DAY_MS,
      },
      {
        shareId: "demo-share-revoked",
        accountId,
        tokenHash: hex(),
        createdAt: now - 20 * DAY_MS,
        expiresAt: now - 6 * DAY_MS,
        revokedAt: now - 12 * DAY_MS,
        accessCount: 1,
        lastAccessedAt: now - 18 * DAY_MS,
      },
    );
  }

  // Reviewer: one attempt per mock case, with a few review comments on real targets.
  const cases = (document(DEMO_VERSION_ID).demoCases ?? []).length;
  const comments = [
    "تعليق للعرض: الصياغة تحتاج مراجعة لغوية.",
    "تعليق للعرض: يفضّل توضيح سبب ظهور هذا البند للمشارك.",
    "تعليق للعرض: للنقاش مع الاستشاري قبل الاعتماد.",
  ];
  const keys = targets.reviewTargetKeys(DEMO_VERSION_ID);
  for (let index = 0; index < cases; index += 1) {
    const attemptId = `attempt-${index + 1}`;
    targets.reviewer.attempts.push({
      attemptId,
      assessmentVersionId: DEMO_VERSION_ID,
      startedAt: new Date(now - (10 - index) * DAY_MS).toISOString(),
      isMock: true,
      mockCaseId: `case-${index}`,
    } as MockSession["attempts"][number]);
    if (index % 2 === 1 || keys.length === 0) continue;
    for (let c = 0; c < 2; c += 1) {
      const target = keys[(index * 7 + c * 13) % keys.length]!;
      targets.reviewer.comments.push({
        commentId: `comment-${targets.reviewer.comments.length + 1}`,
        attemptId,
        assessmentVersionId: DEMO_VERSION_ID,
        itemType: target.itemType,
        itemKey: target.itemKey,
        body: comments[(index + c) % comments.length]!,
        authorId: targets.reviewer.me.accountId,
        createdAt: new Date(now - (9 - index) * DAY_MS + c * 3_600_000).toISOString(),
      } as MockSession["comments"][number]);
    }
  }

  const invite = (
    n: number,
    status: InviteSummary["status"],
    expiresInDays: number,
  ): DemoInvite => ({
    token: `mock-demo-token-${n}`,
    invite: {
      inviteId: `mock-demo-invite-${n}`,
      email: `reviewer${n}@example.invalid`,
      role: "reviewer",
      status,
      expiresAt: new Date(now + expiresInDays * DAY_MS).toISOString(),
    },
  });
  return {
    nextAttempt: cases,
    invites: [
      invite(2, "pending", 5),
      invite(3, "accepted", 2),
      invite(4, "revoked", 4),
      invite(5, "pending", -1),
    ],
  };
}
