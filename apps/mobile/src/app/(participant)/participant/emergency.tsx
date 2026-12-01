import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { ApiError } from "@masaha/contracts";
import { t } from "@/lib/copy";
import {
  participantApi,
  type EmergencyTool,
  type EmergencyTools,
  type ParticipantPreferences,
} from "@/lib/participant";
import { readDeviceReminder, saveDeviceReminder } from "@/lib/device-reminder";
import { PARTICIPANT_HOME } from "@/lib/account";
import { accountGuard } from "@/lib/store";
import { useStore } from "@/lib/use-store";
import { useColors, type } from "@/lib/theme";
import { BreathingTimer } from "@/components/BreathingTimer";
import { LoadFailure } from "@/components/ParticipantStates";
import {
  Body,
  Button,
  Caption,
  Card,
  Choice,
  ExperimentalBadge,
  Field,
  Heading,
  Loading,
  Notice,
  NumberScale,
  Orb,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

/**
 * The emergency tools (same behaviour as the web). The list, every title and every step are the
 * API's, from the version published now; a step slot the consultant has not filled is shown as
 * waiting, never filled in by the app. The breathing timer is drawn only when the API gives its
 * timings. A guest may read the tools; logging a use needs a verified email and the tracking zone.
 *
 * The personal reminder is the one thing kept on the device, and only there: its text is never put
 * in a request. Logging that the reminder tool was used sends the tool key, the craving numbers and
 * the times — nothing else.
 */
export default function ParticipantEmergencyScreen() {
  const colors = useColors();
  const router = useRouter();
  const { me } = useStore();
  const verified = me?.emailVerified === true;
  const owner = me?.accountId ?? "";
  const [data, setData] = useState<EmergencyTools | null>(null);
  const [preferences, setPreferences] = useState<ParticipantPreferences | null>(null);
  const [zoneReady, setZoneReady] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reminder, setReminder] = useState("");
  // Read from the device's secure store once per identity (D62); nothing is read for another one.
  useEffect(() => {
    let live = true;
    void readDeviceReminder(owner).then((text) => {
      if (live) setReminder(text);
    });
    return () => {
      live = false;
    };
  }, [owner]);
  const [reminderSaved, setReminderSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<EmergencyTool | null>(null);
  // The version the pending use started on: it is logged against that version or not at all.
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [before, setBefore] = useState<number | null>(null);
  const [after, setAfter] = useState<number | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const live = accountGuard();
    setLoading(true);
    setFailed(false);
    try {
      const tools = await participantApi.emergencyTools();
      if (!live()) return;
      setData(tools);
      if (verified) {
        const [prefs, settings] = await Promise.all([
          participantApi.preferences(),
          participantApi.trackingSettings(),
        ]);
        if (!live()) return;
        setPreferences(prefs);
        setZoneReady(Boolean(settings.timeZone));
      }
    } catch (cause) {
      if (live() && !(cause instanceof ApiError && cause.code === "CONSENT_VERSION_STALE"))
        setFailed(true);
    } finally {
      if (live()) setLoading(false);
    }
  }, [verified]);

  useEffect(() => {
    void load();
  }, [load]);

  // A newly published version invalidates a use started on the previous one.
  useEffect(() => {
    if (data && selectedVersion && data.versionId !== selectedVersion) {
      setSelected(null);
      setSelectedVersion(null);
    }
  }, [data, selectedVersion]);

  const canLog = verified && zoneReady === true;

  const choose = (tool: EmergencyTool) => {
    if (!data) return;
    setSelected(tool);
    setSelectedVersion(data.versionId);
    setStartedAt(new Date().toISOString());
    setBefore(null);
    setAfter(null);
    setMessage("");
  };

  const savePreference = async (faith: string) => {
    const live = accountGuard();
    try {
      const value = await participantApi.savePreference(faith);
      if (!live()) return;
      setPreferences(value);
      await load();
    } catch {
      if (live()) setMessage(t("common.error.generic"));
    }
  };

  const record = async () => {
    if (!selected || !selectedVersion || before === null || !startedAt) return;
    const live = accountGuard();
    setSaving(true);
    setMessage("");
    try {
      await participantApi.recordEmergencyUse({
        versionId: selectedVersion,
        toolKey: selected.key,
        cravingBefore: before,
        cravingAfter: after,
        startedAt,
        endedAt: new Date().toISOString(),
      });
      if (!live()) return;
      setMessage(t("emergency.recorded"));
      setSelected(null);
      setSelectedVersion(null);
    } catch (cause) {
      if (!live()) return;
      if (cause instanceof ApiError && cause.code === "CONTENT_VERSION_STALE") {
        // The tool changed in a newly published version: drop the pending use and reload.
        setSelected(null);
        setSelectedVersion(null);
        setMessage(t("emergency.stale"));
        await load();
        return;
      }
      setMessage(t("common.error.generic"));
    } finally {
      if (live()) setSaving(false);
    }
  };

  return (
    <Screen testID="participant-emergency">
      <ReviewBanner />
      <View style={styles.row}>
        <Orb size={44} accent />
        <View style={{ flex: 1 }}>
          <Heading>{t("emergency.title")}</Heading>
        </View>
      </View>
      <Body>{t("emergency.intro")}</Body>

      {loading ? <Loading /> : failed ? <LoadFailure onRetry={() => void load()} /> : null}

      {verified && zoneReady === false ? (
        <Card>
          <Body>{t("emergency.zone")}</Body>
          <Button
            variant="secondary"
            label={t("tracking.title")}
            testID="emergency-zone"
            onPress={() => router.push("/participant/tracking")}
          />
        </Card>
      ) : null}

      {preferences && preferences.faithOptions.length > 0 ? (
        <Card testID="emergency-faith">
          <Text style={[type.small, styles.rtl, { color: colors.ink }]}>
            {t("emergency.faith")}
          </Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={t("emergency.faith")}
            style={{ gap: 8 }}
          >
            {preferences.faithOptions.map((option) => (
              <Choice
                key={option.key}
                label={option.title}
                selected={preferences.faith === option.key}
                testID={`emergency-faith-${option.key}`}
                onPress={() => void savePreference(option.key)}
              />
            ))}
          </View>
        </Card>
      ) : null}

      {data?.tools.map((tool) => {
        const unavailable =
          (tool.kind === "breathing" && tool.breathing === null) ||
          (tool.kind !== "reminder" && tool.steps.every((step) => step.text === null));
        return (
          <Card key={tool.key} testID={`tool-${tool.key}`}>
            <View style={styles.row}>
              <Orb size={44} accent={tool.kind === "breathing"} />
              <Text style={[type.h3, styles.rtl, { color: colors.ink, flex: 1 }]}>
                {tool.title}
              </Text>
            </View>
            {data.approvalStatus !== "approved" ? <ExperimentalBadge /> : null}

            {tool.kind === "reminder" ? (
              <>
                <Field
                  testID="device-reminder"
                  label={t("emergency.reminder")}
                  value={reminder}
                  onChangeText={(text) => {
                    setReminder(text);
                    setReminderSaved(false);
                  }}
                  multiline
                />
                <Caption>{t("mobile.participant.reminder.deviceOnly")}</Caption>
                <Button
                  label={t("emergency.reminder.save")}
                  testID="device-reminder-save"
                  onPress={() => {
                    void saveDeviceReminder(owner, reminder).then(() => setReminderSaved(true));
                  }}
                />
                {reminderSaved ? (
                  <Notice tone="success" testID="device-reminder-saved">
                    {t("emergency.saved")}
                  </Notice>
                ) : null}
                {/* Logging records that the reminder was used (key, craving, times) — never its text. */}
                {canLog ? (
                  <Button
                    variant="secondary"
                    label={t("emergency.use")}
                    testID={`use-${tool.key}`}
                    onPress={() => choose(tool)}
                  />
                ) : null}
              </>
            ) : (
              <>
                {tool.kind === "breathing" && tool.breathing ? (
                  <BreathingTimer breathing={tool.breathing} />
                ) : null}
                {tool.steps.map((step, index) => (
                  <View
                    key={`${tool.key}-${index}`}
                    style={[styles.row, { alignItems: "flex-start" }]}
                  >
                    <Text style={[type.body, { color: colors.ink3 }]}>{index + 1}</Text>
                    <Text style={[type.body, styles.rtl, { color: colors.ink2, flex: 1 }]}>
                      {step.text ?? t("emergency.unavailable")}
                    </Text>
                  </View>
                ))}
                {unavailable ? (
                  <Caption testID={`unavailable-${tool.key}`}>{t("emergency.unavailable")}</Caption>
                ) : canLog ? (
                  <Button
                    label={t("emergency.use")}
                    testID={`use-${tool.key}`}
                    onPress={() => choose(tool)}
                  />
                ) : null}
              </>
            )}
          </Card>
        );
      })}

      {!verified ? (
        <Card>
          <Body>{t("emergency.guest")}</Body>
          <Button
            variant="secondary"
            label={t("emergency.register")}
            testID="emergency-register"
            onPress={() => router.push("/participant/register")}
          />
        </Card>
      ) : null}

      {selected && verified ? (
        <Card testID="emergency-use">
          <Heading level={2}>{selected.title}</Heading>
          <Text style={[type.small, styles.rtl, { color: colors.ink }]}>
            {t("emergency.craving.before")}
          </Text>
          <NumberScale
            label={t("emergency.craving.before")}
            min={0}
            max={10}
            value={before}
            onChange={setBefore}
            testID="use-before"
          />
          <Text style={[type.small, styles.rtl, { color: colors.ink }]}>
            {t("emergency.craving.after")}
          </Text>
          <NumberScale
            label={t("emergency.craving.after")}
            min={0}
            max={10}
            value={after}
            onChange={setAfter}
            testID="use-after"
          />
          <Button
            variant="secondary"
            label={t("common.clear")}
            testID="use-after-clear"
            onPress={() => setAfter(null)}
          />
          <Button
            label={saving ? t("common.loading") : t("emergency.log")}
            testID="use-log"
            disabled={saving || before === null}
            onPress={() => void record()}
          />
          <Button
            variant="secondary"
            label={t("common.cancel")}
            testID="use-cancel"
            onPress={() => {
              setSelected(null);
              setSelectedVersion(null);
            }}
          />
        </Card>
      ) : null}

      {message ? <Notice testID="emergency-message">{message}</Notice> : null}
      <Button
        variant="secondary"
        label={t("mobile.tab.home")}
        testID="emergency-home"
        onPress={() => router.replace(PARTICIPANT_HOME)}
      />
    </Screen>
  );
}
