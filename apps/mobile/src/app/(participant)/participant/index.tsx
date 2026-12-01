import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { AssessmentAttemptDetail, StreakSummary } from "@masaha/contracts";
import { t } from "@/lib/copy";
import {
  attemptRoute,
  inProgressAttempt,
  participantApi,
  participantHalt,
  requestProblem,
  type ParticipantAudience,
} from "@/lib/participant";
import { accountGuard } from "@/lib/store";
import { useStore } from "@/lib/use-store";
import { useColors, type } from "@/lib/theme";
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
  Choice,
  Heading,
  Loading,
  Notice,
  ReviewBanner,
  Screen,
  Tile,
  styles,
} from "@/components/kit";

/**
 * The participant home (same behaviour as the web's start screen).
 *
 * Before a result: the age and sex gate. It is the server's — `GET /assessment/audience` returns
 * the two questions, every choice and its label, and the under-18 choice, verbatim from the version
 * a start made now would pin. Nothing here types a question, a label or a code. The start sends
 * that version back with the choices; on 409 AUDIENCE_STALE nothing was stored, so the gate is
 * drawn again and the participant confirms — it never resubmits on its own. An under-18 answer is
 * refused by the server with 403 UNDER_18 and ends the flow with nothing stored (AGENTS §9).
 *
 * With a verified email and a result: the current streak and the day's shortcuts. Every number
 * shown is one the API returned for this participant.
 */
export default function ParticipantHomeScreen() {
  const colors = useColors();
  const router = useRouter();
  const { me } = useStore();
  const [attempts, setAttempts] = useState<AssessmentAttemptDetail[] | null>(null);
  const [audience, setAudience] = useState<ParticipantAudience | null>(null);
  const [streak, setStreak] = useState<StreakSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [stop, setStop] = useState<ParticipantStop | null>(null);
  const [ageBand, setAgeBand] = useState<string | null>(null);
  const [sex, setSex] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Set when a publish made the gate stale: the participant confirms the new choices again. */
  const [stale, setStale] = useState(false);

  const load = useCallback(async () => {
    const live = accountGuard();
    setFailed(false);
    try {
      const [gate, mine] = await Promise.all([
        participantApi.audience(),
        participantApi.attempts(),
      ]);
      if (!live()) return;
      setAudience(gate);
      setAttempts(mine);
    } catch (cause) {
      if (!live()) return;
      const next = participantHalt(requestProblem(cause));
      if (next === "unavailable" || next === "staff" || next === "under18") setStop(next);
      else if (next !== "consent") setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const verified = me?.emailVerified === true;
  const hasResult = (attempts ?? []).some((attempt) => attempt.status === "submitted");
  const dashboard = verified && hasResult && !stale && audience !== null;

  // The streak belongs to the dashboard only; a failed read leaves the tile out, nothing is guessed.
  useEffect(() => {
    if (!dashboard) return;
    const live = accountGuard();
    participantApi.streak().then(
      (summary) => {
        if (live()) setStreak(summary);
      },
      () => undefined,
    );
  }, [dashboard]);

  const start = async () => {
    if (busy || !audience || !ageBand) return;
    const live = accountGuard();
    setBusy(true);
    setFailed(false);
    setStale(false);
    try {
      // The under-18 answer goes to the server too: it is the server that refuses and stores
      // nothing. The sex is sent because the body requires it, and it is never recorded for a
      // refused start. The version is the one the gate above was drawn from (D36).
      const attempt = await participantApi.start({
        assessmentVersionId: audience.assessmentVersionId,
        ageBand,
        sex: sex ?? audience.sex[0]?.value ?? "",
      });
      if (!live()) return;
      router.push(attemptRoute(attempt.attemptId));
    } catch (cause) {
      if (!live()) return;
      const next = participantHalt(requestProblem(cause));
      if (next === "audience") {
        // Nothing was stored. Re-draw the gate from the version published now; never resubmit.
        setAgeBand(null);
        setSex(null);
        setStale(true);
        await load();
      } else if (next === "under18" || next === "unavailable" || next === "staff") setStop(next);
      else if (next !== "consent") setFailed(true);
    } finally {
      if (live()) setBusy(false);
    }
  };

  if (stop) return <ParticipantStopScreen stop={stop} />;

  const unfinished = attempts ? inProgressAttempt(attempts) : undefined;
  const under18 = audience?.under18.value ?? null;
  const ready = ageBand !== null && (sex !== null || ageBand === under18);

  const resume = unfinished ? (
    <Card>
      <Heading level={2}>{t("participant.resume.title")}</Heading>
      <Body>{t("participant.resume.body")}</Body>
      <Button
        label={t("participant.resume.action")}
        testID="participant-resume"
        onPress={() => router.push(attemptRoute(unfinished.attemptId))}
      />
    </Card>
  ) : null;

  const shortcuts = (
    <View style={{ gap: 8 }}>
      {hasResult ? (
        <Button
          variant="secondary"
          label={t("participant.nav.result")}
          testID="home-result"
          onPress={() => router.push("/participant/result")}
        />
      ) : null}
      <Button
        variant="secondary"
        label={t("emergency.title")}
        testID="home-emergency"
        onPress={() => router.push("/participant/emergency")}
      />
      <Button
        variant="secondary"
        label={t("mobile.tab.settings")}
        testID="home-settings"
        onPress={() => router.push("/participant/settings")}
      />
    </View>
  );

  if (failed) {
    return (
      <Screen testID="participant-home">
        <ReviewBanner />
        <LoadFailure onRetry={() => void load()} />
        {shortcuts}
      </Screen>
    );
  }

  if (attempts === null || audience === null) {
    return (
      <Screen testID="participant-home">
        <ReviewBanner />
        <Loading />
      </Screen>
    );
  }

  if (dashboard) {
    const hour = new Date().getHours();
    return (
      <Screen testID="participant-home">
        <ReviewBanner />
        <Caption>
          {hour >= 5 && hour < 12 ? t("home.greeting.morning") : t("home.greeting.evening")}
        </Caption>
        <Heading>{t("home.title")}</Heading>

        {streak && streak.timeZone ? (
          <View
            testID="home-streak"
            accessible
            accessibilityLabel={t("home.streak.aria", { days: String(streak.currentStreakDays) })}
            style={{ gap: 8 }}
          >
            <View style={styles.row}>
              <Tile label={t("tracking.streak.current")} value={streak.currentStreakDays} />
            </View>
            <Caption>
              {t("home.streak.meta", {
                longest: String(streak.longestStreakDays),
                total: String(streak.totalCleanDays),
              })}
            </Caption>
          </View>
        ) : null}
        {streak && !streak.timeZone ? (
          <Card>
            <Body>{t("home.zone.body")}</Body>
          </Card>
        ) : null}

        {resume}

        <Button
          label={streak && !streak.timeZone ? t("home.zone.action") : t("home.hero.action")}
          testID="home-checkin"
          onPress={() => router.push("/participant/tracking")}
        />
        {shortcuts}
      </Screen>
    );
  }

  return (
    <Screen testID="participant-home">
      <ReviewBanner />
      {resume}

      <Card>
        <Heading>{t("participant.gate.title")}</Heading>
        {stale ? <Notice testID="gate-stale">{t("participant.gate.stale")}</Notice> : null}

        {/* Both questions, every choice and every label are the server's. */}
        <Text style={[type.small, styles.rtl, { color: colors.ink }]}>{audience.ageQuestion}</Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={audience.ageQuestion}
          style={{ gap: 8 }}
        >
          {[...audience.ageBands, audience.under18].map((choice) => (
            <Choice
              key={choice.value}
              label={choice.label}
              selected={ageBand === choice.value}
              testID={`gate-age-${choice.value}`}
              onPress={() => setAgeBand(choice.value)}
            />
          ))}
        </View>

        <Text style={[type.small, styles.rtl, { color: colors.ink }]}>{audience.sexQuestion}</Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={audience.sexQuestion}
          style={{ gap: 8 }}
        >
          {audience.sex.map((choice) => (
            <Choice
              key={choice.value}
              label={choice.label}
              selected={sex === choice.value}
              testID={`gate-sex-${choice.value}`}
              onPress={() => setSex(choice.value)}
            />
          ))}
        </View>

        <Button
          label={busy ? t("common.loading") : t("participant.gate.start")}
          testID="gate-start"
          disabled={!ready || busy}
          onPress={() => void start()}
        />
        {ready ? null : <Caption>{t("participant.gate.choose")}</Caption>}
      </Card>

      {shortcuts}
    </Screen>
  );
}
