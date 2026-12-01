import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import type { AnswerValue, AttemptItems } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { participantApi, participantHalt, problemItems, requestProblem } from "@/lib/participant";
import {
  answersFrom,
  answersOf,
  hasText,
  resumeStep,
  stepOfKeys,
  stepsOf,
  type AnswerMap,
  type QuestionnaireStep,
} from "@/lib/questionnaire";
import { PARTICIPANT_HOME } from "@/lib/account";
import { accountGuard } from "@/lib/store";
import { useColors } from "@/lib/theme";
import { QuestionField } from "@/components/QuestionField";
import {
  LoadFailure,
  ParticipantStopScreen,
  type ParticipantStop,
} from "@/components/ParticipantStates";
import {
  Body,
  Button,
  Caption,
  Card,
  ExperimentalBadge,
  Heading,
  Loading,
  Notice,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

/**
 * The questionnaire (same behaviour as the web).
 *
 * One step per section of the attempt's pinned version, in the order `listAttemptItems` returns
 * them. Answers are saved per step, so coming back resumes at the first unanswered required
 * question. A required question left empty is caught before the save; everything else about what a
 * valid answer is comes from the API's own refusals (`ANSWER_REJECTED.items`,
 * `ATTEMPT_INCOMPLETE.items`), which name the item keys to mark.
 */
export default function ParticipantAttemptScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ attemptId?: string }>();
  const attemptId = typeof params.attemptId === "string" ? params.attemptId : "";
  const [bundle, setBundle] = useState<AttemptItems | null>(null);
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [stepIndex, setStepIndex] = useState(0);
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [closed, setClosed] = useState(false);
  const [stop, setStop] = useState<ParticipantStop | null>(null);
  const [busy, setBusy] = useState(false);

  const steps = useMemo(() => (bundle ? stepsOf(bundle.items) : []), [bundle]);
  const missingText = useMemo(
    () => (bundle ? bundle.items.some((item) => !hasText(item)) : false),
    [bundle],
  );

  /** Every refusal is read by its contract code, and each one has one destination. */
  const handleFailure = useCallback(
    (cause: unknown, current: QuestionnaireStep[]) => {
      const reported = requestProblem(cause);
      const next = participantHalt(reported);
      // The transport raised the consent gate; the layout shows the notice.
      if (next === "consent") return;
      if (next === "unavailable" || next === "staff" || next === "under18") setStop(next);
      else if (next === "closed") setClosed(true);
      else if (next === "submitted") router.replace("/participant/result");
      else if (
        (reported.status === 409 && reported.code === "ATTEMPT_INCOMPLETE") ||
        (reported.status === 422 && reported.code === "ANSWER_REJECTED")
      ) {
        // The API names the item keys; jump to the first one's step and mark them all.
        const keys = new Set(problemItems(reported));
        setInvalid(keys);
        const index = stepOfKeys(current, keys);
        if (index >= 0) setStepIndex(index);
        setNotice(
          reported.code === "ATTEMPT_INCOMPLETE"
            ? t("participant.submit.incomplete", { count: String(keys.size) })
            : t("error.ANSWER_REJECTED"),
        );
      } else setFailed(true);
    },
    [router],
  );

  const load = useCallback(async () => {
    if (!attemptId) return;
    const live = accountGuard();
    setFailed(false);
    try {
      const next = await participantApi.items(attemptId);
      if (!live()) return;
      setBundle(next);
      setAnswers(answersFrom(next.answers));
      setStepIndex(resumeStep(next));
    } catch (cause) {
      if (live()) handleFailure(cause, []);
    }
  }, [attemptId, handleFailure]);

  // Loaded once per attempt: re-running on a state change would reset the steps mid-answer.
  useEffect(() => {
    void load();
  }, [load]);

  const step = steps[stepIndex];
  const last = stepIndex === steps.length - 1;

  /** The current step's required questions must be answered before the step is saved. */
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
    setFailed(false);
    if (!stepIsAnswered()) return;
    const live = accountGuard();
    setBusy(true);
    try {
      const saved = await participantApi.saveAnswers(attemptId, answersOf(bundle.items, answers));
      if (!live()) return;
      setBundle(saved);
      if (submit) {
        const submission = await participantApi.submit(attemptId);
        if (!live()) return;
        // A guest must verify an email before the result is shown (D37).
        router.replace(
          "emailVerificationRequired" in submission && submission.emailVerificationRequired
            ? "/participant/register"
            : "/participant/result",
        );
        return;
      }
      setStepIndex((index) => Math.min(index + 1, steps.length - 1));
    } catch (cause) {
      if (live()) handleFailure(cause, steps);
    } finally {
      if (live()) setBusy(false);
    }
  };

  if (stop) return <ParticipantStopScreen stop={stop} />;

  if (closed) {
    return (
      <Screen testID="participant-attempt">
        <ReviewBanner />
        <Card>
          <Heading level={2}>{t("participant.attempt.closed.title")}</Heading>
          <Body>{t("participant.attempt.closed.body")}</Body>
          <Button
            label={t("participant.attempt.closed.action")}
            testID="attempt-closed-new"
            onPress={() => router.replace(PARTICIPANT_HOME)}
          />
        </Card>
      </Screen>
    );
  }

  if (failed || !bundle || missingText) {
    return (
      <Screen testID="participant-attempt">
        <ReviewBanner />
        {failed ? (
          <LoadFailure onRetry={() => void load()} />
        ) : !bundle ? (
          <Loading />
        ) : (
          <Card>
            <Heading level={2}>{t("participant.items.error.title")}</Heading>
            <Body>{t("participant.items.error.body")}</Body>
          </Card>
        )}
        <Button
          variant="secondary"
          label={t("mobile.tab.home")}
          onPress={() => router.replace(PARTICIPANT_HOME)}
        />
      </Screen>
    );
  }

  return (
    <Screen testID="participant-attempt" scrollKey={stepIndex}>
      <ReviewBanner />
      <StepProgress current={stepIndex + 1} total={steps.length} />

      {notice ? (
        <Notice tone="attention" testID="attempt-notice">
          {notice}
        </Notice>
      ) : null}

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

      <Button
        label={
          busy
            ? t("common.loading")
            : last
              ? t("participant.action.submit")
              : t("participant.action.save")
        }
        testID={last ? "submit-answers" : "save-and-next"}
        disabled={busy}
        onPress={() => void advance(last)}
      />
      {stepIndex > 0 ? (
        <Button
          variant="secondary"
          label={t("common.back")}
          testID="step-back"
          disabled={busy}
          onPress={() => {
            setNotice(null);
            setStepIndex((index) => Math.max(index - 1, 0));
          }}
        />
      ) : null}
    </Screen>
  );
}

/** «الخطوة n من m» over one dot per step. The dots are decorative; the sentence says it. */
function StepProgress({ current, total }: { current: number; total: number }) {
  const colors = useColors();
  return (
    <View style={{ gap: 8 }} testID="participant-progress">
      <View style={[styles.row, { justifyContent: "space-between" }]}>
        <Caption testID="participant-step">
          {t("participant.step", { current: String(current), total: String(total) })}
        </Caption>
        <ExperimentalBadge />
      </View>
      <View
        style={styles.row}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {Array.from({ length: total }, (_, index) => (
          <View
            key={index}
            style={{
              height: 8,
              width: index + 1 === current ? 24 : 8,
              borderRadius: 4,
              backgroundColor: index + 1 <= current ? colors.primary : colors.line,
              opacity: index + 1 < current ? 0.6 : 1,
            }}
          />
        ))}
      </View>
    </View>
  );
}
