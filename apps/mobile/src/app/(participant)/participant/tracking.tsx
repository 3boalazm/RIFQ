import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  ApiError,
  type StreakSummary,
  type TrackingOptions,
  type TrackingSettings,
} from "@masaha/contracts";
import { t } from "@/lib/copy";
import { participantApi } from "@/lib/participant";
import { PARTICIPANT_HOME } from "@/lib/account";
import { accountGuard } from "@/lib/store";
import { useStore } from "@/lib/use-store";
import { useColors, type } from "@/lib/theme";
import { LoadFailure } from "@/components/ParticipantStates";
import {
  Body,
  Button,
  Caption,
  Card,
  Choice,
  Field,
  Heading,
  Loading,
  Notice,
  NumberScale,
  ReviewBanner,
  Screen,
  Tile,
  styles,
} from "@/components/kit";

const code = (error: unknown) => (error instanceof ApiError ? error.code : undefined);

/** The tracking refusals the contract names, in the catalog's words (same table as the web). */
function errorCopy(error: unknown): string {
  switch (code(error)) {
    case "TRACKING_OPTIONS_STALE":
      return t("tracking.error.options.stale");
    case "TRACKING_KEY_INVALID":
      return t("tracking.error.key.invalid");
    case "OCCURRED_AT_OUT_OF_RANGE":
      return t("tracking.error.occurredAt.range");
    case "TIME_ZONE_LOCKED":
      return t("tracking.error.timezone.locked");
    case "TIME_ZONE_INVALID":
      return t("tracking.error.timezone.invalid");
    default:
      return t("common.error.generic");
  }
}

/** The device's IANA zone, or "" when the runtime cannot name it (the field is then typed). */
function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    return "";
  }
}

/**
 * The daily check-in (same behaviour as the web's tracking screen). Nothing here is free text:
 * every trigger is a key from the server's options with the server's title, and the two scales
 * carry numbers only. The time zone is asked once, defaulting to the device's, and cannot change
 * afterwards. The counters are the API's; nothing is kept on the device.
 */
export default function ParticipantTrackingScreen() {
  const router = useRouter();
  const { me } = useStore();
  const verified = me?.emailVerified === true;
  const [settings, setSettings] = useState<TrackingSettings | null>(null);
  const [options, setOptions] = useState<TrackingOptions | null>(null);
  const [streak, setStreak] = useState<StreakSummary | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const live = accountGuard();
    setFailed(false);
    try {
      const [nextSettings, nextOptions, nextStreak] = await Promise.all([
        participantApi.trackingSettings(),
        participantApi.trackingOptions(),
        participantApi.streak(),
      ]);
      if (!live()) return;
      setSettings(nextSettings);
      setOptions(nextOptions);
      setStreak(nextStreak);
    } catch (cause) {
      // A stale notice is the layout's to show; anything else is a failed read.
      if (live() && code(cause) !== "CONSENT_VERSION_STALE") setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (verified) void load();
  }, [load, verified]);

  const home = (
    <Button
      variant="secondary"
      label={t("mobile.tab.home")}
      testID="tracking-home"
      onPress={() => router.replace(PARTICIPANT_HOME)}
    />
  );

  if (!verified) {
    return (
      <Screen testID="participant-tracking">
        <ReviewBanner />
        <Card>
          <Heading level={2}>{t("tracking.title")}</Heading>
          <Body>{t("tracking.verify.body")}</Body>
          <Button
            label={t("tracking.verify.link")}
            testID="tracking-register"
            onPress={() => router.push("/participant/register")}
          />
        </Card>
        {home}
      </Screen>
    );
  }

  return (
    <Screen testID="participant-tracking">
      <ReviewBanner />
      <Heading>{t("tracking.title")}</Heading>
      <Body>{t("tracking.intro")}</Body>

      {failed ? <LoadFailure onRetry={() => void load()} /> : null}
      {!failed && (!settings || !options || !streak) ? <Loading /> : null}

      {settings && !settings.timeZone ? <TimeZoneSetup onSaved={load} /> : null}

      {settings?.timeZone && options && streak ? (
        <>
          <StreakView streak={streak} />
          <CheckInForm options={options} onStale={load} onSaved={load} />
        </>
      ) : null}
      {home}
    </Screen>
  );
}

function TimeZoneSetup({ onSaved }: { onSaved: () => Promise<void> }) {
  const [zone, setZone] = useState(deviceTimeZone);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const live = accountGuard();
    setSaving(true);
    setError(null);
    try {
      await participantApi.saveTimeZone(zone.trim());
      if (live()) await onSaved();
    } catch (cause) {
      if (live()) setError(errorCopy(cause));
    } finally {
      if (live()) setSaving(false);
    }
  };

  return (
    <Card testID="tracking-zone">
      <Heading level={2}>{t("tracking.settings.title")}</Heading>
      <Body>{t("tracking.settings.timezone.help")}</Body>
      <Field
        testID="tracking-zone-input"
        label={t("tracking.settings.timezone")}
        value={zone}
        onChangeText={setZone}
        autoCapitalize="none"
        autoCorrect={false}
      />
      {error ? <Notice tone="attention">{error}</Notice> : null}
      <Button
        label={saving ? t("common.loading") : t("tracking.settings.submit")}
        testID="tracking-zone-save"
        disabled={saving || !zone.trim()}
        onPress={() => void save()}
      />
    </Card>
  );
}

/** The three counters keep equal standing, in the dotted numeral face; all three are the API's. */
function StreakView({ streak }: { streak: StreakSummary }) {
  return (
    <Card testID="streak">
      <Heading level={2}>{t("tracking.streak.title")}</Heading>
      <View style={[styles.row, { flexWrap: "wrap" }]}>
        <Tile label={t("tracking.streak.current")} value={streak.currentStreakDays} />
        <Tile label={t("tracking.streak.longest")} value={streak.longestStreakDays} />
        <Tile label={t("tracking.streak.total")} value={streak.totalCleanDays} />
      </View>
      <Caption>{t("tracking.streak.note")}</Caption>
    </Card>
  );
}

function CheckInForm({
  options,
  onStale,
  onSaved,
}: {
  options: TrackingOptions;
  onStale: () => Promise<void>;
  onSaved: () => Promise<void>;
}) {
  const colors = useColors();
  const [craving, setCraving] = useState<number | null>(null);
  const [mood, setMood] = useState<number | null>(null);
  const [triggers, setTriggers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Drop a selection the refreshed options no longer offer (its choice is gone, so it could not be
  // deselected and every submit would fail with TRACKING_KEY_INVALID).
  useEffect(() => {
    const offered = new Set(options.triggers.map((option) => option.key));
    setTriggers((previous) =>
      previous.every((key) => offered.has(key))
        ? previous
        : previous.filter((key) => offered.has(key)),
    );
  }, [options]);

  const toggle = (key: string) =>
    setTriggers((previous) =>
      previous.includes(key)
        ? previous.filter((other) => other !== key)
        : previous.length < 7
          ? [...previous, key]
          : previous,
    );

  const submit = async () => {
    if (craving === null || mood === null) return;
    const live = accountGuard();
    setSaving(true);
    setMessage(null);
    try {
      await participantApi.recordCheckIn({
        versionId: options.versionId,
        occurredAt: new Date().toISOString(),
        craving,
        mood,
        // Only keys these options offer, even before the effect above has re-rendered.
        triggerKeys: triggers.filter((key) =>
          options.triggers.some((option) => option.key === key),
        ),
      });
      if (!live()) return;
      setCraving(null);
      setMood(null);
      setTriggers([]);
      setMessage({ ok: true, text: t("tracking.checkin.saved") });
      await onSaved();
    } catch (cause) {
      if (!live()) return;
      setMessage({ ok: false, text: errorCopy(cause) });
      if (code(cause) === "TRACKING_OPTIONS_STALE") await onStale();
    } finally {
      if (live()) setSaving(false);
    }
  };

  return (
    <Card testID="checkin">
      <Heading level={2}>{t("tracking.checkin.title")}</Heading>

      <Text style={[type.small, styles.rtl, { color: colors.ink }]}>
        {t("tracking.checkin.craving")}
      </Text>
      <NumberScale
        label={t("tracking.checkin.craving")}
        min={0}
        max={10}
        value={craving}
        onChange={setCraving}
        testID="checkin-craving"
      />
      <Caption>{t("tracking.checkin.craving.help")}</Caption>

      <Text style={[type.small, styles.rtl, { color: colors.ink }]}>
        {t("tracking.checkin.mood")}
      </Text>
      <NumberScale
        label={t("tracking.checkin.mood")}
        min={1}
        max={5}
        value={mood}
        onChange={setMood}
        testID="checkin-mood"
      />
      <Caption>{t("tracking.checkin.mood.help")}</Caption>

      <Text style={[type.small, styles.rtl, { color: colors.ink }]}>
        {t("tracking.checkin.triggers")}
      </Text>
      <Caption>{t("tracking.checkin.triggers.help")}</Caption>
      <View style={{ gap: 8 }}>
        {options.triggers.map((trigger) => (
          <Choice
            key={trigger.key}
            role="checkbox"
            label={trigger.title}
            selected={triggers.includes(trigger.key)}
            testID={`checkin-trigger-${trigger.key}`}
            onPress={() => toggle(trigger.key)}
          />
        ))}
      </View>

      {message ? (
        <Notice tone={message.ok ? "success" : "attention"} testID="checkin-message">
          {message.text}
        </Notice>
      ) : null}
      <Button
        label={saving ? t("common.loading") : t("tracking.checkin.submit")}
        testID="checkin-submit"
        disabled={saving || craving === null || mood === null}
        onPress={() => void submit()}
      />
    </Card>
  );
}
