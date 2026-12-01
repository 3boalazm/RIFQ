import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { MatchedRule, ParticipantResult } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { attemptRoute, participantApi, participantHalt, requestProblem } from "@/lib/participant";
import { PARTICIPANT_HOME } from "@/lib/account";
import { accountGuard } from "@/lib/store";
import { NUMERAL_FONT, useColors, type } from "@/lib/theme";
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
  EmptyState,
  ExperimentalBadge,
  Heading,
  Loading,
  Notice,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

type SelfGuided = Extract<ParticipantResult, { pathwayState: "SELF_GUIDED" }>;
type ReferralActive = Extract<ParticipantResult, { pathwayState: "REFERRAL_ACTIVE" }>;

/**
 * The case profile (same behaviour as the web).
 *
 * Every clinical string on this screen comes from `ParticipantResult`, i.e. from the attempt's
 * pinned version through the engine: the stage name, the distress source and every score title
 * arrive in `labels`, and the plan phase titles, plan items, rule titles, advice and referral texts
 * come with the result itself. The screen types no clinical copy of its own — not even a label for
 * a score the server did not name — and shows no number the API did not return.
 *
 * In REFERRAL_ACTIVE the contract sends no plan, no stage, no scores and no labels: the referral
 * replaces the self-guided plan completely, and nothing else is drawn.
 */
export default function ParticipantResultScreen() {
  const router = useRouter();
  const [result, setResult] = useState<ParticipantResult | null>(null);
  const [none, setNone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [stop, setStop] = useState<ParticipantStop | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const live = accountGuard();
    setFailed(false);
    setNone(false);
    try {
      const next = await participantApi.result();
      if (live()) setResult(next);
    } catch (cause) {
      if (!live()) return;
      const reported = requestProblem(cause);
      const next = participantHalt(reported);
      if (next === "consent") return;
      if (reported.status === 403 && reported.code === "EMAIL_VERIFICATION_REQUIRED")
        router.replace("/participant/register");
      else if (next === "unavailable" || next === "staff" || next === "under18") setStop(next);
      else if (reported.status === 404) setNone(true);
      else setFailed(true);
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  /** A reassessment is a new attempt pinned to the version published now; nothing is kept here. */
  const reassess = async () => {
    if (busy) return;
    const live = accountGuard();
    setBusy(true);
    setNotice(null);
    try {
      const attempt = await participantApi.reassess();
      if (live()) router.push(attemptRoute(attempt.attemptId));
    } catch (cause) {
      if (!live()) return;
      const reported = requestProblem(cause);
      const next = participantHalt(reported);
      if (next === "consent") return;
      if (next === "unavailable" || next === "staff" || next === "under18") setStop(next);
      else if (reported.status === 409 && reported.code === "REASSESSMENT_TOO_EARLY")
        setNotice(t("participant.reassess.tooEarly"));
      else setFailed(true);
    } finally {
      if (live()) setBusy(false);
    }
  };

  if (stop) return <ParticipantStopScreen stop={stop} />;

  const home = (
    <Button
      variant="secondary"
      label={t("mobile.tab.home")}
      testID="result-home"
      onPress={() => router.replace(PARTICIPANT_HOME)}
    />
  );

  if (failed || none || !result) {
    return (
      <Screen testID="participant-result">
        <ReviewBanner />
        {failed ? (
          <LoadFailure onRetry={() => void load()} />
        ) : none ? (
          <EmptyState title={t("participant.result.title")} body={t("participant.resume.body")} />
        ) : (
          <Loading />
        )}
        {home}
      </Screen>
    );
  }

  const unapproved = result.approvalStatus !== "approved";

  return (
    <Screen testID="participant-result">
      <ReviewBanner />
      <Heading>{t("participant.result.title")}</Heading>
      <Caption>{`${t("result.pinnedVersion")}: ${result.assessmentVersionId}`}</Caption>
      {notice ? <Notice testID="result-notice">{notice}</Notice> : null}

      {result.pathwayState === "REFERRAL_ACTIVE" ? (
        // The referral only: no profile, no plan, no recommendation beside it.
        <ReferralCard result={result} unapproved={unapproved} />
      ) : (
        <>
          <ProfileCard result={result} />
          <PlanCard result={result} unapproved={unapproved} />
          <WhySection rules={result.matchedRules ?? []} />
        </>
      )}

      <Button
        label={busy ? t("common.loading") : t("participant.reassess.action")}
        testID="reassess"
        disabled={busy}
        onPress={() => void reassess()}
      />
      {home}
    </Screen>
  );
}

/**
 * Stage, distress source, ladder and the named scores — every title from `labels`. A score the
 * server does not name is left out rather than labelled by the app, and the values are shown as
 * the API sent them: no bar, no percentage, nothing derived.
 */
function ProfileCard({ result }: { result: SelfGuided }) {
  const colors = useColors();
  const { labels } = result;
  const scores = result.scores ?? {};
  const named = Object.entries(labels.scores ?? {})
    .filter(([key]) => typeof scores[key] === "number")
    .map(([key, title]) => ({ key, title, value: scores[key] as number }))
    .sort((left, right) => left.key.localeCompare(right.key));

  return (
    <Card testID="participant-profile">
      <>
        <View style={{ backgroundColor: colors.primary, borderRadius: 16, padding: 16, gap: 4 }}>
          <Text style={[type.small, styles.rtl, { color: colors.onPrimary }]}>
            {t("result.stage")}
          </Text>
          <Text
            testID="participant-stage"
            style={[type.h2, styles.rtl, { color: colors.onPrimary }]}
          >
            {labels.stage}
          </Text>
        </View>

        {labels.distressSource ? (
          <>
            <Heading level={3}>{t("result.distressSource")}</Heading>
            <Text
              testID="participant-distress"
              style={[type.body, styles.rtl, { color: colors.ink2 }]}
            >
              {labels.distressSource}
            </Text>
          </>
        ) : null}

        <Heading level={3}>{t("result.ladder")}</Heading>
        <Text
          testID="participant-ladder"
          style={{ fontFamily: NUMERAL_FONT, fontSize: 44, lineHeight: 48, color: colors.primary }}
        >
          {result.ladder === undefined ? "—" : String(result.ladder)}
        </Text>

        {named.length > 0 ? (
          <>
            <Heading level={3}>{t("result.scores")}</Heading>
            <View testID="participant-scores" style={{ gap: 8 }}>
              {named.map((row) => (
                <View
                  key={row.key}
                  accessible
                  accessibilityLabel={`${row.title}: ${row.value}`}
                  style={[styles.row, { justifyContent: "space-between" }]}
                >
                  <Text style={[type.small, styles.rtl, { color: colors.ink2, flexShrink: 1 }]}>
                    {row.title}
                  </Text>
                  <Text style={[type.body, styles.buttonLabel, { color: colors.ink }]}>
                    {row.value}
                  </Text>
                </View>
              ))}
            </View>
          </>
        ) : null}
      </>
    </Card>
  );
}

/** «خطة التعافي»: phases and items from the pinned version, grouped as the result groups them. */
function PlanCard({ result, unapproved }: { result: SelfGuided; unapproved: boolean }) {
  const colors = useColors();
  const plan = result.plan ?? [];
  return (
    <Card testID="participant-plan">
      <>
        <Heading level={2}>{t("result.plan.title")}</Heading>
        {plan.length === 0 ? (
          <Body>{t("result.plan.empty")}</Body>
        ) : (
          plan.map((phase) => (
            <View key={phase.phase} style={{ gap: 8 }}>
              <Heading level={3}>{phase.title}</Heading>
              {phase.items.map((item, index) => (
                <View
                  key={`${phase.phase}-${index}`}
                  testID="plan-item"
                  style={{
                    gap: 4,
                    borderStartWidth: 2,
                    borderStartColor: colors.line,
                    paddingStart: 12,
                  }}
                >
                  <Body>{item.text}</Body>
                  {unapproved ? <ExperimentalBadge /> : null}
                </View>
              ))}
            </View>
          ))
        )}
      </>
    </Card>
  );
}

/**
 * The referral. Its texts and rule ids are the server's words, shown exactly as they arrive.
 * `urgent` is only visual prominence — the stronger border — and never changes, adds or reorders a
 * word of the referral. This is the one place the app uses red.
 */
function ReferralCard({ result, unapproved }: { result: ReferralActive; unapproved: boolean }) {
  const { referral } = result;
  return (
    <Card urgent={referral.urgent} testID="participant-referral">
      <Heading level={2}>{t("participant.result.referral.heading")}</Heading>
      <Body>{t("participant.result.referral.planStopped")}</Body>
      {referral.texts.map((text, index) => (
        <View key={index} testID="referral-text" style={{ gap: 4 }}>
          <Body>{text}</Body>
          {unapproved ? <ExperimentalBadge /> : null}
        </View>
      ))}
      <Caption>{`${t("result.referral.ruleIds")}: ${referral.ruleIds.join(", ")}`}</Caption>
    </Card>
  );
}

/** «لماذا هذه التوصيات»: the rule's own title, advice and readable condition, never the expression. */
function WhySection({ rules }: { rules: MatchedRule[] }) {
  const colors = useColors();
  if (rules.length === 0) return null;
  return (
    <View style={{ gap: 12 }} testID="participant-why">
      <Heading level={2}>{t("participant.result.why")}</Heading>
      {rules.map((rule) => (
        <Card key={rule.ruleId}>
          <View testID={`participant-rule-${rule.ruleId}`} style={{ gap: 8 }}>
            <Text style={[type.caption, { color: colors.ink3 }]}>{rule.ruleId}</Text>
            <Text style={[type.h3, styles.rtl, { color: colors.ink }]}>{rule.title}</Text>
            {rule.approvalStatus !== "approved" ? <ExperimentalBadge /> : null}
            <Body>{rule.advice}</Body>
            <Text style={[type.small, styles.rtl, { color: colors.ink2 }]}>
              {`${t("result.condition")} ${rule.reason.condition}`}
            </Text>
          </View>
        </Card>
      ))}
    </View>
  );
}
