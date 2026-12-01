"use client";

import { useEffect, useState } from "react";
import type {
  CheckIn,
  LapseRecorded,
  StreakSummary,
  TrackingOptions,
  TrackingSettings,
} from "@masaha/contracts";
import { formatNumber } from "@masaha/i18n";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Fields";
import { ApiError, api } from "@/lib/api";
import { t } from "@/lib/copy";
import { wallTime, zonedToInstant } from "@/lib/zoned-time";

/**
 * The two tracking forms (ARENA-007). Every choice is a key from the options the server sent; when
 * the options change (a publish answered TRACKING_OPTIONS_STALE and they were reloaded), any
 * selection that is no longer offered is dropped, so the form can always be submitted again.
 */
export const n = (value: number) => formatNumber(value, "ar");
const CHIP =
  "inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-pill border px-4 text-small font-medium transition-colors duration-fast ease-quiet";
export const chip = (on: boolean) =>
  `${CHIP} ${on ? "border-primary bg-primarySoft text-primary" : "border-line bg-surface2 text-ink2"}`;
const INPUT = "mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-body text-ink";
const code = (error: unknown) => (error instanceof ApiError ? error.problem.code : undefined);

export function errorCopy(error: unknown): string {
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
    case "LAPSE_LOCKED":
      return t("tracking.lapse.locked");
    default:
      return t("common.error.generic");
  }
}

/**
 * The craving dial (D58, Arrive Home reference): a half arc with a knob at the chosen value and the
 * value in the dotted numeral face. Purely visual — the radios under it are the control.
 */
function Dial({ min, max, value }: { min: number; max: number; value: number | null }) {
  const f = value === null ? 0 : (value - min) / (max - min);
  const angle = Math.PI * (1 - f);
  const x = 120 + 100 * Math.cos(angle);
  const y = 124 - 100 * Math.sin(angle);
  const ticks = Array.from({ length: max - min + 1 }, (_, i) => {
    const a = Math.PI * (1 - i / (max - min));
    return { x: 120 + 86 * Math.cos(a), y: 124 - 86 * Math.sin(a) };
  });
  return (
    <div
      aria-hidden="true"
      className="glass relative mx-auto mt-3 h-[150px] w-full max-w-[300px] overflow-hidden rounded-xl"
    >
      <span className="absolute left-1/2 top-12 h-32 w-32 -translate-x-1/2 rounded-pill bg-glow blur-2xl" />
      <svg viewBox="0 0 240 140" className="absolute inset-0 h-full w-full">
        <path
          d="M20 124 A100 100 0 0 1 220 124"
          fill="none"
          stroke="var(--color-line)"
          strokeWidth="3"
        />
        {value !== null ? (
          <path
            d={`M20 124 A100 100 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}`}
            fill="none"
            stroke="var(--color-primary)"
            strokeWidth="5"
            strokeLinecap="round"
          />
        ) : null}
        {ticks.map((tk, i) => (
          <circle key={i} cx={tk.x} cy={tk.y} r="1.8" fill="var(--color-ink-3)" />
        ))}
        {value !== null ? (
          <circle
            cx={x}
            cy={y}
            r="9"
            fill="var(--color-surface)"
            stroke="var(--color-primary)"
            strokeWidth="3"
          />
        ) : null}
      </svg>
      <span className="absolute bottom-3 left-1/2 flex h-16 w-16 -translate-x-1/2 items-center justify-center rounded-pill bg-surface font-dots text-h1 font-black text-ink">
        {value === null ? "–" : n(value)}
      </span>
    </div>
  );
}

/** Mood faces (Aisha reference), saddest to happiest; the number stays visible beside each. */
const FACES = [
  "M8 16c2-2 6-2 8 0",
  "M8 15.5h8",
  "M8.5 14.5c1.5 1 5.5 1 7 0",
  "M8 14c2 2.5 6 2.5 8 0",
  "M7.5 13c2 4 7 4 9 0z",
];

function Scale({
  label,
  help,
  min,
  max,
  value,
  onChange,
  name,
  variant = "chips",
}: {
  label: string;
  help: string;
  min: number;
  max: number;
  value: number | null;
  onChange: (v: number) => void;
  name: string;
  variant?: "chips" | "dial" | "faces";
}) {
  const values: number[] = [];
  for (let v = min; v <= max; v += 1) values.push(v);
  return (
    <fieldset className="mt-5">
      <legend className="text-small font-medium text-ink">{label}</legend>
      {variant === "dial" ? <Dial min={min} max={max} value={value} /> : null}
      <div
        className={`mt-3 ${
          variant === "faces"
            ? "grid grid-cols-5 gap-2"
            : variant === "dial"
              ? "grid grid-cols-6 gap-2"
              : "flex flex-wrap gap-2"
        }`}
      >
        {values.map((v, i) => (
          <label
            key={v}
            className={
              variant === "faces"
                ? `${chip(value === v)} min-h-[64px] flex-col gap-1 rounded-xl px-2`
                : variant === "dial"
                  ? `${chip(value === v)} min-w-0 px-0`
                  : chip(value === v)
            }
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              value={v}
              checked={value === v}
              onChange={() => onChange(v)}
            />
            {variant === "faces" ? (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-7 w-7"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinecap="round"
              >
                <circle cx="12" cy="12" r="9" />
                <path d={FACES[Math.min(i, FACES.length - 1)]} />
              </svg>
            ) : null}
            <span className="numeric">{n(v)}</span>
          </label>
        ))}
      </div>
      <p className="mt-2 text-caption text-ink3">{help}</p>
    </fieldset>
  );
}

/** Trigger bubbles (Pulsetto reference): three soft tints in turn, the chosen one ringed. */
const BUBBLES = ["bubble-warm", "bubble-cool", "bubble-sage"];

export function CheckInForm({
  options,
  onStale,
  onSaved,
}: {
  options: TrackingOptions;
  onStale: () => Promise<void>;
  onSaved: () => Promise<void>;
}) {
  const [craving, setCraving] = useState<number | null>(null);
  const [mood, setMood] = useState<number | null>(null);
  const [triggers, setTriggers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Drop a selection the refreshed options no longer offer (its chip is gone, so it could not be
  // deselected and every submit would fail with TRACKING_KEY_INVALID).
  useEffect(() => {
    const offered = new Set(options.triggers.map((o) => o.key));
    setTriggers((prev) =>
      prev.every((k) => offered.has(k)) ? prev : prev.filter((k) => offered.has(k)),
    );
  }, [options]);

  const toggle = (key: string) =>
    setTriggers((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : prev.length < 7 ? [...prev, key] : prev,
    );

  const submit = async () => {
    if (craving === null || mood === null) return;
    setSaving(true);
    setMessage(null);
    try {
      await api.request<CheckIn>("/tracking/check-ins", {
        method: "POST",
        body: {
          versionId: options.versionId,
          occurredAt: new Date().toISOString(),
          craving,
          mood,
          // Only keys these options offer, even before the effect above has re-rendered.
          triggerKeys: triggers.filter((k) => options.triggers.some((o) => o.key === k)),
        },
      });
      setCraving(null);
      setMood(null);
      setTriggers([]);
      setMessage({ ok: true, text: t("tracking.checkin.saved") });
      await onSaved();
    } catch (e) {
      setMessage({ ok: false, text: errorCopy(e) });
      if (code(e) === "TRACKING_OPTIONS_STALE") await onStale();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <h2 className="font-display text-h3 font-bold text-ink">{t("tracking.checkin.title")}</h2>
      <Scale
        name="craving"
        variant="dial"
        label={t("tracking.checkin.craving")}
        help={t("tracking.checkin.craving.help")}
        min={0}
        max={10}
        value={craving}
        onChange={setCraving}
      />
      <Scale
        name="mood"
        variant="faces"
        label={t("tracking.checkin.mood")}
        help={t("tracking.checkin.mood.help")}
        min={1}
        max={5}
        value={mood}
        onChange={setMood}
      />
      <fieldset className="mt-5">
        <legend className="text-small font-medium text-ink">
          {t("tracking.checkin.triggers")}
        </legend>
        <p className="text-caption text-ink3">{t("tracking.checkin.triggers.help")}</p>
        <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4">
          {options.triggers.map((trigger, i) => {
            const on = triggers.includes(trigger.key);
            return (
              <label
                key={trigger.key}
                className={`${BUBBLES[i % BUBBLES.length]} flex aspect-square cursor-pointer items-center justify-center rounded-pill p-2 text-center text-caption font-medium leading-snug text-ink transition-shadow duration-fast ease-quiet ${
                  on ? "font-bold ring-2 ring-accentFill ring-offset-2 ring-offset-surface" : ""
                }`}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on}
                  onChange={() => toggle(trigger.key)}
                />
                {trigger.title}
              </label>
            );
          })}
        </div>
      </fieldset>
      {message && (
        <p
          className={`mt-3 text-small ${message.ok ? "text-success" : "text-danger"}`}
          role={message.ok ? "status" : "alert"}
        >
          {message.text}
        </p>
      )}
      <div className="mt-5">
        <Button
          variant="ink"
          className="w-full sm:w-auto"
          onClick={() => void submit()}
          disabled={saving || craving === null || mood === null}
        >
          {saving ? t("common.loading") : t("tracking.checkin.submit")}
        </Button>
      </div>
    </Card>
  );
}

export function LapseForm({
  options,
  settings,
  onStale,
  onSaved,
}: {
  options: TrackingOptions;
  settings: TrackingSettings;
  onStale: () => Promise<void>;
  onSaved: (streak: StreakSummary) => void;
}) {
  // Entered and shown in the TRACKING zone (the one the server dates lapses in), never the browser's.
  const zone = settings.timeZone ?? "UTC";
  const [when, setWhen] = useState(() => {
    const now = Date.now();
    // The field has minute precision: if the seven-day cutoff falls partway through this minute,
    // initialize it to the first selectable minute rather than a value already outside its min.
    const startedOn = zonedToInstant(`${settings.startedOn}T00:00`, zone) ?? 0;
    const earliest = Math.ceil(Math.max(now - 7 * 86_400_000, startedOn) / 60_000) * 60_000;
    return wallTime(Math.max(Math.floor(now / 60_000) * 60_000, earliest), zone);
  });
  const [duration, setDuration] = useState(15);
  const [channelKey, setChannelKey] = useState<string | null>(null);
  const [triggerKey, setTriggerKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const channel = options.channels.find((c) => c.key === channelKey) ?? null;
  // The input selects whole minutes: show the first one at or after the lower bound.
  const lowerBound = () =>
    Math.max(Date.now() - 7 * 86_400_000, zonedToInstant(`${settings.startedOn}T00:00`, zone) ?? 0);
  const earliest = Math.ceil(lowerBound() / 60_000) * 60_000;

  // Drop a selection only if it is absent from the CURRENT options. Functional updates, so an
  // effect that runs after a newer choice was made (React may flush it later) never clears that
  // choice with the value its closure captured (the CI flake on #34).
  useEffect(() => {
    setChannelKey((prev) => (prev && !options.channels.some((c) => c.key === prev) ? null : prev));
    setTriggerKey((prev) => (prev && !options.triggers.some((o) => o.key === prev) ? null : prev));
  }, [options]);

  const submit = async () => {
    const occurredAt = zonedToInstant(when, zone);
    const trigger = options.triggers.find((o) => o.key === triggerKey);
    if (!channel || !trigger) return;
    // The editor's bounds are enforced here too, not only shown: a typed time outside them (in the
    // future, more than 7 days back, before startedOn) is refused before any request.
    if (occurredAt === null || occurredAt > Date.now() || occurredAt < lowerBound()) {
      setMessage({ ok: false, text: t("tracking.error.occurredAt.range") });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const recorded = await api.request<LapseRecorded>("/tracking/lapses", {
        method: "POST",
        body: {
          versionId: options.versionId,
          occurredAt: new Date(occurredAt).toISOString(),
          durationMinutes: duration,
          channelKey: channel.key,
          triggerKey: trigger.key,
          actionChannelKey: channel.key,
        },
      });
      setMessage({ ok: true, text: t("tracking.lapse.saved") });
      onSaved(recorded.streak);
    } catch (e) {
      setMessage({ ok: false, text: errorCopy(e) });
      if (code(e) === "TRACKING_OPTIONS_STALE") await onStale();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <h2 className="font-display text-h3 font-bold text-ink">{t("tracking.lapse.title")}</h2>
      <p className="mt-2 text-body text-ink2">{t("tracking.lapse.intro")}</p>
      <label className="mt-4 block">
        <span className="text-small font-medium text-ink">{t("tracking.lapse.time")}</span>
        <span className="ms-2 text-caption text-ink3">
          {t("tracking.lapse.time.zone", { zone })}
        </span>
        <input
          type="datetime-local"
          data-testid="lapse-time"
          className={INPUT}
          dir="ltr"
          value={when}
          min={wallTime(earliest, zone)}
          max={wallTime(Date.now(), zone)}
          onChange={(e) => setWhen(e.target.value)}
        />
      </label>
      <label className="mt-4 block">
        <span className="text-small font-medium text-ink">{t("tracking.lapse.duration")}</span>
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={1440}
          className={INPUT}
          value={duration}
          onChange={(e) =>
            setDuration(Math.max(1, Math.min(1440, Math.trunc(Number(e.target.value) || 1))))
          }
        />
      </label>
      <fieldset className="mt-4">
        <legend className="text-small font-medium text-ink">{t("tracking.lapse.channel")}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {options.channels.map((c) => (
            <label key={c.key} className={chip(channelKey === c.key)}>
              <input
                type="radio"
                className="sr-only"
                name="channel"
                checked={channelKey === c.key}
                onChange={() => setChannelKey(c.key)}
              />
              {c.title}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="mt-4">
        <legend className="text-small font-medium text-ink">{t("tracking.lapse.trigger")}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {options.triggers.map((tr) => (
            <label key={tr.key} className={chip(triggerKey === tr.key)}>
              <input
                type="radio"
                className="sr-only"
                name="trigger"
                checked={triggerKey === tr.key}
                onChange={() => setTriggerKey(tr.key)}
              />
              {tr.title}
            </label>
          ))}
        </div>
      </fieldset>
      {channel && (
        <div
          className="mt-4 rounded-lg border border-line bg-surface2 p-3"
          data-testid="lapse-action"
        >
          <p className="text-small font-medium text-ink">{t("tracking.lapse.action")}</p>
          <p className="mt-1 text-body text-ink">{channel.counterAction}</p>
          <p className="mt-1 text-caption text-ink3">{t("tracking.lapse.action.help")}</p>
        </div>
      )}
      {message && (
        <p
          className={`mt-3 text-small ${message.ok ? "text-success" : "text-danger"}`}
          role={message.ok ? "status" : "alert"}
        >
          {message.text}
        </p>
      )}
      <div className="mt-4">
        <Button onClick={() => void submit()} disabled={saving || !channel || !triggerKey}>
          {saving ? t("common.loading") : t("tracking.lapse.submit")}
        </Button>
      </div>
    </Card>
  );
}
