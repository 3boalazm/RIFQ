"use client";

import Link from "next/link";
import { PageHeader } from "@/components/participant/PageHeader";
import { useCallback, useEffect, useState } from "react";
import type { Me, components } from "@masaha/contracts";
import { BreathingTimer } from "@/app/participant/emergency/BreathingTimer";
import { FocusGame, PushPull } from "@/components/participant/EmergencyInteractive";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { Button } from "@/components/ui/Button";
import { Card, Loading } from "@/components/ui/Fields";
import { api, ApiError } from "@/lib/api";
import { t } from "@/lib/copy";
import { readDeviceReminder, saveDeviceReminder } from "@/lib/device-reminder";

type EmergencyTools = components["schemas"]["EmergencyTools"];
type EmergencyTool = components["schemas"]["EmergencyTool"];
type Preferences = components["schemas"]["ParticipantPreferences"];

/**
 * The emergency screen for one identity. The page mounts it keyed by account id, so a different
 * identity never inherits this one's state; reads that resolve late are discarded (GPT on #34).
 */
export function EmergencyScreen({ me }: { me: Me }) {
  const [data, setData] = useState<EmergencyTools | null>(null);
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [zoneReady, setZoneReady] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reminder, setReminder] = useState("");
  const [reminderSaved, setReminderSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<EmergencyTool | null>(null);
  // The version the pending use started on: it is logged against that version or not at all.
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [before, setBefore] = useState<number | null>(null);
  const [after, setAfter] = useState<number | "">("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const tools = await api.request<EmergencyTools>("/emergency/tools");
      setData(tools);
      if (me.emailVerified) {
        const [prefs, settings] = await Promise.all([
          api.request<Preferences>("/participant/preferences"),
          api.request<{ timeZone: string | null }>("/tracking/settings"),
        ]);
        setPreferences(prefs);
        setZoneReady(!!settings.timeZone);
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [me.emailVerified]);

  useEffect(() => {
    void load();
  }, [load]);

  // The reminder is bound to this identity on this device; another identity's record is deleted.
  // The screen is keyed by account (a new identity mounts a new screen), and a read that resolves
  // after its identity was replaced or the screen unmounted is discarded, never applied.
  useEffect(() => {
    let current = true;
    setReminder("");
    setReminderSaved(false);
    void readDeviceReminder(me.accountId)
      .then((text) => {
        if (current) setReminder(text);
      })
      .catch(() => {
        if (current) setReminder("");
      });
    return () => {
      current = false;
    };
  }, [me.accountId]);

  // A newly published version invalidates a use started on the previous one.
  useEffect(() => {
    if (data && selectedVersion && data.versionId !== selectedVersion) {
      setSelected(null);
      setSelectedVersion(null);
    }
  }, [data, selectedVersion]);

  const choose = (tool: EmergencyTool) => {
    if (!data) return;
    setSelected(tool);
    setSelectedVersion(data.versionId);
    setStartedAt(new Date().toISOString());
    setBefore(null);
    setAfter("");
    setMessage("");
  };
  const savePreference = async (faith: string) => {
    try {
      const value = await api.request<Preferences>("/participant/preferences", {
        method: "PUT",
        body: { faith },
      });
      setPreferences(value);
      await load();
    } catch {
      setMessage(t("common.error.generic"));
    }
  };
  const record = async () => {
    if (!selected || !selectedVersion || before === null || !startedAt) return;
    setSaving(true);
    setMessage("");
    try {
      await api.request("/emergency/uses", {
        method: "POST",
        body: {
          versionId: selectedVersion,
          toolKey: selected.key,
          cravingBefore: before,
          cravingAfter: after === "" ? null : after,
          startedAt,
          endedAt: new Date().toISOString(),
        },
      });
      setMessage(t("emergency.recorded"));
      setSelected(null);
      setSelectedVersion(null);
    } catch (e) {
      if (e instanceof ApiError && e.problem.code === "CONTENT_VERSION_STALE") {
        // The tool changed in a newly published version: drop the pending use and reload.
        setSelected(null);
        setSelectedVersion(null);
        setMessage(t("emergency.stale"));
        await load();
        return;
      }
      setMessage(t("common.error.generic"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ParticipantShell me={me}>
      <PageHeader
        title={t("emergency.title")}
        intro={t("emergency.intro")}
        image="/images/emergency-orb.webp"
        orb
      />
      {loading ? (
        <Loading label={t("common.loading")} />
      ) : failed ? (
        <Card>
          <p className="text-danger" role="alert">
            {t("common.error.generic")}
          </p>
          <Button className="mt-3" onClick={() => void load()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {me.emailVerified && zoneReady === false && (
        <Card>
          <p className="text-body text-ink2">{t("emergency.zone")}</p>
          <Link
            className="mt-3 inline-block font-semibold text-primary underline"
            href="/participant/tracking"
          >
            {t("tracking.title")}
          </Link>
        </Card>
      )}
      {preferences && preferences.faithOptions.length > 0 && (
        <Card>
          <label className="text-small font-medium text-ink" htmlFor="faith-choice">
            {t("emergency.faith")}
          </label>
          <select
            id="faith-choice"
            className="mt-2 min-h-11 w-full rounded-lg border border-line bg-surface px-3 text-ink"
            value={preferences.faith}
            onChange={(event) => void savePreference(event.target.value)}
          >
            {preferences.faithOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.title}
              </option>
            ))}
          </select>
        </Card>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2">
        {data?.tools.map((tool) => {
          const unavailable =
            (tool.kind === "breathing" && tool.breathing === null) ||
            (tool.kind !== "reminder" && tool.steps.every((step) => step.text === null));
          return (
            <Card key={tool.key}>
              {/* Wadood reference: each tool is a lit round button beside its name. */}
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className={`${tool.kind === "breathing" ? "orb-accent" : "orb-primary"} inline-block h-11 w-11 shrink-0 rounded-pill`}
                />
                <h2 className="font-display text-h3 font-bold text-ink">{tool.title}</h2>
              </div>
              {tool.kind === "reminder" ? (
                <div className="mt-3">
                  <label htmlFor="device-reminder" className="text-small font-medium text-ink">
                    {t("emergency.reminder")}
                  </label>
                  <textarea
                    id="device-reminder"
                    className="mt-2 min-h-28 w-full rounded-lg border border-line bg-surface p-3 text-body text-ink"
                    value={reminder}
                    onChange={(event) => {
                      setReminder(event.target.value);
                      setReminderSaved(false);
                    }}
                  />
                  <Button
                    className="mt-3"
                    onClick={() => {
                      void saveDeviceReminder(me.accountId, reminder).then(() =>
                        setReminderSaved(true),
                      );
                    }}
                  >
                    {t("emergency.reminder.save")}
                  </Button>
                  {reminderSaved && (
                    <p role="status" className="mt-2 text-small text-success">
                      {t("emergency.saved")}
                    </p>
                  )}
                  {/* Logging records that the reminder was used (tool key, craving, times) — never its text. */}
                  {me.emailVerified && zoneReady ? (
                    <Button className="mt-3 ms-2" variant="secondary" onClick={() => choose(tool)}>
                      {t("emergency.use")}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <>
                  {tool.kind === "breathing" && tool.breathing ? (
                    <BreathingTimer breathing={tool.breathing} />
                  ) : null}
                  <ol className="mt-3 list-decimal space-y-2 ps-6 text-body text-ink2">
                    {tool.steps.map((step, index) => (
                      <li key={`${tool.key}-${index}`}>
                        {step.text ?? t("emergency.unavailable")}
                      </li>
                    ))}
                  </ol>
                  {/* The interactive shells follow the consultant's steps, never replace them. */}
                  {!unavailable && tool.kind === "focusGame" ? <FocusGame /> : null}
                  {!unavailable && tool.kind === "approachAvoidance" ? (
                    <PushPull reminder={reminder} />
                  ) : null}
                  {unavailable ? (
                    <p className="mt-2 text-small text-ink3">{t("emergency.unavailable")}</p>
                  ) : me.emailVerified && zoneReady ? (
                    <Button className="mt-3" onClick={() => choose(tool)}>
                      {t("emergency.use")}
                    </Button>
                  ) : null}
                </>
              )}
            </Card>
          );
        })}
      </div>
      {!me.emailVerified && (
        <Card>
          <p className="text-body text-ink2">{t("emergency.guest")}</p>
          <Link
            className="mt-4 inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
            href="/participant/register"
          >
            {t("emergency.register")}
          </Link>
        </Card>
      )}
      {selected && me.emailVerified && (
        <Card>
          <h2 className="font-display text-h3 font-bold text-ink">{selected.title}</h2>
          <Scale label={t("emergency.craving.before")} value={before} onChange={setBefore} />
          <Scale
            label={t("emergency.craving.after")}
            value={typeof after === "number" ? after : null}
            onChange={(value) => setAfter(value ?? "")}
            optional
          />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button disabled={saving || before === null} onClick={() => void record()}>
              {saving ? t("common.loading") : t("emergency.log")}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setSelected(null);
                setSelectedVersion(null);
              }}
            >
              {t("tracking.lapse.delete.no")}
            </Button>
          </div>
        </Card>
      )}
      {message && (
        <p role="status" className="text-small text-ink2">
          {message}
        </p>
      )}
    </ParticipantShell>
  );
}

function Scale({
  label,
  value,
  onChange,
  optional = false,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  optional?: boolean;
}) {
  return (
    <fieldset className="mt-4">
      <legend className="text-small font-medium text-ink">{label}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {Array.from({ length: 11 }, (_, n) => (
          <label
            key={n}
            className={`inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-pill border px-3 ${value === n ? "border-primary bg-primarySoft text-primary" : "border-line bg-surface2 text-ink2"}`}
          >
            <input
              className="sr-only"
              type="radio"
              name={label}
              checked={value === n}
              onChange={() => onChange(n)}
            />
            {n}
          </label>
        ))}
        {optional && (
          <button
            type="button"
            className="min-h-11 rounded-pill border border-line px-3 text-small"
            onClick={() => onChange(null)}
          >
            {t("common.clear")}
          </button>
        )}
      </div>
    </fieldset>
  );
}
