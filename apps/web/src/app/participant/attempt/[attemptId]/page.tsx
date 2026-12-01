"use client";

import { useParams, usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatNumber } from "@masaha/i18n";
import type { AnswerValue, AttemptItems, Me, Problem } from "@masaha/contracts";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import {
  AttemptClosed,
  ParticipantGate,
  ParticipantSurface,
  StaffAccount,
  SurfaceUnavailable,
  Under18Stop,
} from "@/components/participant/ParticipantStates";
import {
  QuestionField,
  StepProgress,
  answersFrom,
  answersOf,
  hasText,
  stepsOf,
  type AnswerMap,
} from "@/components/participant/Questionnaire";
import { Button } from "@/components/ui/Button";
import { Card, Loading } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import { requestProblem } from "@/lib/api";
import { consentsPath, participantApi, participantHalt } from "@/lib/participant";
import { useParticipantSession } from "@/lib/participant-session";

/**
 * Screen 2 of the participant flow — the questionnaire (ARENA-005b).
 *
 * One step per section of the attempt's pinned version, in the order `listAttemptItems` returns
 * them. Answers are saved per step, so a reload resumes at the first unanswered required question;
 * the per-item validation comes from the API's own refusals (`ANSWER_REJECTED.items`,
 * `ATTEMPT_INCOMPLETE.items`), never from a client-side idea of what a valid answer is.
 */
export default function ParticipantAttemptPage() {
  return (
    <ParticipantSurface>
      <AttemptGate />
    </ParticipantSurface>
  );
}

function AttemptGate() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <AttemptScreen me={me} />}</ParticipantGate>;
}

type Halt = "closed" | "unavailable" | "staff" | "under18" | null;

function AttemptScreen({ me }: { me: Me }) {
  const params = useParams<{ attemptId: string }>();
  const attemptId = params?.attemptId ?? "";
  const router = useRouter();
  const pathname = usePathname();
  const [bundle, setBundle] = useState<AttemptItems | null>(null);
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [stepIndex, setStepIndex] = useState(0);
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [halt, setHalt] = useState<Halt>(null);
  const [busy, setBusy] = useState(false);

  // A new step starts at its first question, not where the previous step's button was.
  useEffect(() => {
    if (typeof window.scrollTo === "function") window.scrollTo({ top: 0, behavior: "smooth" });
  }, [stepIndex]);

  const steps = useMemo(() => (bundle ? stepsOf(bundle.items) : []), [bundle]);
  const missingText = useMemo(
    () => (bundle ? bundle.items.some((item) => !hasText(item)) : false),
    [bundle],
  );

  /** Resume: the step of the first required item with no saved answer (or the last step). */
  const resumeStep = useCallback((next: AttemptItems) => {
    const grouped = stepsOf(next.items);
    const saved = new Set(next.answers.map((answer) => answer.itemKey));
    const index = grouped.findIndex((step) =>
      step.items.some((item) => item.required && !saved.has(item.itemKey)),
    );
    return index === -1 ? Math.max(grouped.length - 1, 0) : index;
  }, []);

  /** Every refusal is read by its contract code, and each one has one destination. */
  const handleFailure = useCallback(
    (cause: unknown): Halt => {
      const reported = requestProblem(cause);
      const next = participantHalt(reported);
      if (next === "consent") {
        router.replace(consentsPath(pathname || `/participant/attempt/${attemptId}`));
        return null;
      }
      if (next === "unavailable" || next === "staff" || next === "under18" || next === "closed") {
        setHalt(next);
        return next;
      }
      if (next === "submitted") {
        router.replace("/participant/result");
        return null;
      }
      if (reported.status === 409 && reported.code === "ATTEMPT_INCOMPLETE") {
        // The API names the unanswered keys; jump to the first one's step and mark them all.
        const keys = new Set(problemsItems(reported));
        setInvalid(keys);
        const index = steps.findIndex((step) => step.items.some((item) => keys.has(item.itemKey)));
        if (index >= 0) setStepIndex(index);
        setNotice(t("participant.submit.incomplete", { count: formatNumber(keys.size, "ar") }));
        return null;
      }
      if (reported.status === 422 && reported.code === "ANSWER_REJECTED") {
        const keys = new Set(problemsItems(reported));
        setInvalid(keys);
        const index = steps.findIndex((step) => step.items.some((item) => keys.has(item.itemKey)));
        if (index >= 0) setStepIndex(index);
        setNotice(t("error.ANSWER_REJECTED"));
        return null;
      }
      setProblem(reported);
      return null;
    },
    [attemptId, pathname, router, steps],
  );

  const load = useCallback(async () => {
    if (!attemptId) return;
    setProblem(null);
    try {
      const next = await participantApi.items(attemptId);
      setBundle(next);
      setAnswers(answersFrom(next.answers));
      setStepIndex(resumeStep(next));
    } catch (cause) {
      handleFailure(cause);
    }
  }, [attemptId, handleFailure, resumeStep]);

  // Loaded once per attempt: re-running on every state change would reset the wizard mid-answer.
  // (`load` closes over `handleFailure`, which closes over the current steps.)
  useEffect(() => {
    void load();
  }, [attemptId]);

  const step = steps[stepIndex];

  /** The current step's required questions must be answered before the wizard moves on. */
  const stepIsAnswered = (): boolean => {
    if (!step) return false;
    const unanswered = step.items
      .filter((item) => item.required && answers[item.itemKey] === undefined)
      .map((item) => item.itemKey);
    setInvalid(new Set(unanswered));
    if (unanswered.length > 0) {
      setNotice(t("participant.answer.required"));
      return false;
    }
    return true;
  };

  const advance = async (submit: boolean) => {
    if (busy || !bundle) return;
    setNotice(null);
    setProblem(null);
    if (!stepIsAnswered()) return;
    setBusy(true);
    try {
      const saved = await participantApi.saveAnswers(attemptId, answersOf(bundle.items, answers));
      setBundle(saved);
      if (submit) {
        const submission = await participantApi.submit(attemptId);
        if ("emailVerificationRequired" in submission && submission.emailVerificationRequired) {
          router.replace("/participant/register");
        } else {
          router.replace("/participant/result");
        }
        return;
      }
      setStepIndex((index) => Math.min(index + 1, steps.length - 1));
    } catch (cause) {
      handleFailure(cause);
    } finally {
      setBusy(false);
    }
  };

  if (halt === "unavailable") return <SurfaceUnavailable />;
  if (halt === "staff") return <StaffAccount />;
  if (halt === "under18") return <Under18Stop />;

  return (
    <ParticipantShell me={me}>
      {halt === "closed" ? (
        <AttemptClosed onNew={() => router.push("/participant")} />
      ) : problem ? (
        <Card className="mx-auto max-w-reading" data-testid="participant-problem">
          <h1 className="text-h2 font-semibold">{t("state.error.title")}</h1>
          <p className="mt-2 text-body text-ink2">{t("common.error.generic")}</p>
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          </div>
        </Card>
      ) : !bundle ? (
        <Loading label={t("common.loading")} />
      ) : missingText ? (
        <Card className="mx-auto max-w-reading" data-testid="participant-items-error">
          <h1 className="text-h2 font-semibold">{t("participant.items.error.title")}</h1>
          <p className="mt-2 text-body text-ink2">{t("participant.items.error.body")}</p>
        </Card>
      ) : (
        <div className="mx-auto flex w-full max-w-reading flex-col gap-4">
          <StepProgress
            current={stepIndex + 1}
            total={steps.length}
            answered={bundle.answers.length}
            items={bundle.items.length}
          />

          {notice ? (
            <p role="status" className="text-small text-ink2">
              {notice}
            </p>
          ) : null}

          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void advance(stepIndex === steps.length - 1);
            }}
            noValidate
          >
            {(step?.items ?? []).map((item) => (
              <QuestionField
                key={item.itemKey}
                item={item}
                value={answers[item.itemKey]}
                invalid={invalid.has(item.itemKey)}
                onChange={(value: AnswerValue) => {
                  setAnswers((current) => ({ ...current, [item.itemKey]: value }));
                  setInvalid((current) => {
                    if (!current.has(item.itemKey)) return current;
                    const next = new Set(current);
                    next.delete(item.itemKey);
                    return next;
                  });
                }}
              />
            ))}

            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                disabled={busy}
                data-testid={stepIndex === steps.length - 1 ? "submit-answers" : "save-and-next"}
              >
                {busy
                  ? t("common.loading")
                  : stepIndex === steps.length - 1
                    ? t("participant.action.submit")
                    : t("participant.action.save")}
              </Button>
              {stepIndex > 0 ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setNotice(null);
                    setStepIndex((index) => Math.max(index - 1, 0));
                  }}
                  disabled={busy}
                >
                  {t("common.back")}
                </Button>
              ) : null}
              <p className="text-caption text-ink3" role="status">
                {t("participant.step", {
                  current: formatNumber(stepIndex + 1, "ar"),
                  total: formatNumber(steps.length, "ar"),
                })}
              </p>
            </div>
          </form>
        </div>
      )}
    </ParticipantShell>
  );
}

/** `items` on a problem body (the typed 409/422 shapes), never trusted beyond strings. */
function problemsItems(problem: Problem): string[] {
  return (problem.items ?? []).filter((item): item is string => typeof item === "string");
}
