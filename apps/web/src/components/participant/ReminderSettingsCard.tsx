"use client";

import { useCallback, useEffect, useState } from "react";
import type { ReminderSettings } from "@masaha/contracts";
import { api } from "@/lib/api";
import { t } from "@/lib/copy";
import { Card, Loading } from "@/components/ui/Fields";
import { isSubscribed, pushDevice, subscribe, unsubscribe, type PushDevice } from "@/lib/push";

/**
 * The two in-app reminder switches (ARENA-010, contract 0.13.0-draft /participant/reminder-settings,
 * D47). Both are OFF until the participant turns them on, the server stores them on the account (so
 * they survive a device), and they are an account setting: unlike the insights they stay available
 * during a referral.
 *
 * A switch is a button with `role="switch"` and `aria-checked`, announced by the visible label next
 * to it; saving is per switch and the row keeps its height while the request is in flight.
 */
export function ReminderSettingsCard() {
  const [settings, setSettings] = useState<ReminderSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setSettings(await api.request<ReminderSettings>("/participant/reminder-settings"));
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (next: ReminderSettings) => {
    const previous = settings;
    setSettings(next);
    setSaving(true);
    setSaved(false);
    setFailed(false);
    try {
      setSettings(
        await api.request<ReminderSettings>("/participant/reminder-settings", {
          method: "PUT",
          body: next,
        }),
      );
      setSaved(true);
    } catch {
      // The switch goes back to what the server still holds, so the screen never claims a setting
      // that was not stored.
      setSettings(previous);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="reminder-settings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-h3 font-bold text-ink">{t("reminders.settings.title")}</h2>
      </div>
      <p className="mt-2 text-small text-ink2">{t("reminders.settings.intro")}</p>

      {!settings ? (
        failed ? (
          <p role="alert" className="mt-3 text-small text-danger">
            {t("reminders.settings.error")}
          </p>
        ) : (
          <Loading label={t("common.loading")} />
        )
      ) : (
        <div className="mt-3 divide-y divide-line">
          <SwitchRow
            id="reminder-risk"
            label={t("reminders.settings.risk")}
            checked={settings.riskReminder}
            disabled={saving}
            onToggle={() => void save({ ...settings, riskReminder: !settings.riskReminder })}
          />
          <SwitchRow
            id="reminder-checkin"
            label={t("reminders.settings.checkIn")}
            checked={settings.checkInReminder}
            disabled={saving}
            onToggle={() => void save({ ...settings, checkInReminder: !settings.checkInReminder })}
          />
          <PushRow />
        </div>
      )}

      <div aria-live="polite" className="min-h-[20px]">
        {saved ? (
          <p className="mt-2 text-caption text-ink2">{t("reminders.settings.saved")}</p>
        ) : null}
        {failed && settings ? (
          <p role="alert" className="mt-2 text-caption text-danger">
            {t("reminders.settings.error")}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

function SwitchRow({
  id,
  label,
  checked,
  disabled,
  onToggle,
}: {
  id: string;
  label: string;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex min-h-[52px] items-center justify-between gap-4 py-2">
      <span id={`${id}-label`} className="text-small text-ink">
        {label}
      </span>
      <button
        type="button"
        id={id}
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        disabled={disabled}
        onClick={onToggle}
        data-testid={id}
        className={`inline-flex h-11 w-16 shrink-0 items-center rounded-pill border px-1 transition-colors duration-fast ease-quiet ${
          checked
            ? "justify-end border-primary bg-primary"
            : "justify-start border-line bg-surface2"
        } ${disabled ? "opacity-60" : ""}`}
      >
        <span
          className={`inline-block h-7 w-7 rounded-pill ${checked ? "bg-onPrimary" : "bg-ink2"}`}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}

type PushState = "hidden" | "off" | "on" | "denied" | "failed";

/**
 * «أرسلها كإشعار على هذا الجهاز» (contract 0.18.0-draft, D64). Shown only on a device that can
 * receive pushes from this server (a real build with the offline worker and a server push key).
 * The notification says only «لديك تذكير»; the switches above decide which reminders exist.
 */
function PushRow() {
  const [device, setDevice] = useState<PushDevice | null>(null);
  const [state, setState] = useState<PushState>("hidden");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void pushDevice()
      .then(async (found) => {
        if (!live || !found) return;
        setDevice(found);
        setState((await isSubscribed(found)) ? "on" : "off");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!device || state === "hidden") return null;
  const toggle = async () => {
    setBusy(true);
    try {
      if (state === "on") {
        await unsubscribe(device);
        setState("off");
      } else {
        setState((await subscribe(device)) === "subscribed" ? "on" : "denied");
      }
    } catch {
      setState("failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="reminder-push">
      <SwitchRow
        id="reminder-push-switch"
        label={t("reminders.push.label")}
        checked={state === "on"}
        disabled={busy}
        onToggle={() => void toggle()}
      />
      <p className="pb-2 text-caption text-ink3">
        {state === "denied"
          ? t("reminders.push.denied")
          : state === "failed"
            ? t("reminders.settings.error")
            : t("reminders.push.hint")}
      </p>
    </div>
  );
}
