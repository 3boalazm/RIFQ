"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type {
  CheckIn,
  Lapse,
  Me,
  StreakSummary,
  TrackingOptions,
  TrackingSettings,
} from "@masaha/contracts";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { InsightsCard } from "@/components/participant/InsightsCard";
import { PageHeader } from "@/components/participant/PageHeader";
import { ReminderSettingsCard } from "@/components/participant/ReminderSettingsCard";
import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { Button } from "@/components/ui/Button";
import { Card, Loading } from "@/components/ui/Fields";
import { ApiError, api } from "@/lib/api";
import { t } from "@/lib/copy";
import { useParticipantSession } from "@/lib/participant-session";
import { TrackingOverview } from "@/components/participant/TrackingCharts";
import { CheckInForm, LapseForm, chip, errorCopy, n } from "@/components/participant/TrackingForms";

/**
 * Daily tracking (ARENA-007, contract 0.10.0-draft, D5, D40). Nothing here is free text: every
 * choice is a key from the server's options, every title is the server's, and nothing is kept in
 * browser storage. The time zone is asked once, defaulting to the browser's, and cannot change.
 */
export default function TrackingPage() {
  return (
    <ParticipantSurface>
      <TrackingGate />
    </ParticipantSurface>
  );
}

function TrackingGate() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <TrackingScreen me={me} />}</ParticipantGate>;
}

const INPUT = "mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-body text-ink";

type Tab = "streak" | "checkin" | "lapse" | "history";

function TrackingScreen({ me }: { me: Me }) {
  const [settings, setSettings] = useState<TrackingSettings | null>(null);
  const [options, setOptions] = useState<TrackingOptions | null>(null);
  const [streak, setStreak] = useState<StreakSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>("streak");

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const [s, o, st] = await Promise.all([
        api.request<TrackingSettings>("/tracking/settings"),
        api.request<TrackingOptions>("/tracking/options"),
        api.request<StreakSummary>("/tracking/streak"),
      ]);
      setSettings(s);
      setOptions(o);
      setStreak(st);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (me.emailVerified) void load();
  }, [load, me.emailVerified]);

  if (!me.emailVerified) {
    return (
      <ParticipantShell me={me}>
        <PageHeader
          title={t("tracking.title")}
          intro={t("tracking.verify.body")}
          image="/images/insights-blur.webp"
          experimental={false}
        >
          <Link
            className="mt-2 inline-flex min-h-[48px] items-center self-start rounded-pill bg-primary px-6 text-body font-semibold text-onPrimary"
            href="/participant/register"
          >
            {t("tracking.verify.link")}
          </Link>
        </PageHeader>
      </ParticipantShell>
    );
  }

  return (
    <ParticipantShell me={me}>
      <PageHeader
        title={t("tracking.title")}
        intro={t("tracking.intro")}
        image="/images/insights-blur.webp"
      />

      {failed && (
        <Card>
          <p className="text-body text-danger" role="alert">{t("common.error.generic")}</p>
          <div className="mt-3">
            <Button onClick={() => void load()}>{t("common.retry")}</Button>
          </div>
        </Card>
      )}

      {!failed && (!settings || !options || !streak) && <Loading label={t("common.loading")} />}

      {settings && !settings.timeZone && <TimeZoneSetup onSaved={load} />}

      {/* Desktop: the day's tabs in the main column, insights and reminders beside them. */}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
      <div className="flex min-w-0 flex-col gap-4">
      {settings?.timeZone && options && streak && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" role="tablist" aria-label={t("tracking.title")}>
            {(["streak", "checkin", "lapse", "history"] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={chip(tab === key)}
              >
                {
                  (
                    {
                      streak: t("tracking.streak.title"),
                      checkin: t("tracking.checkin.title"),
                      lapse: t("tracking.lapse.title"),
                      history: t("tracking.history.title"),
                    } satisfies Record<typeof key, string>
                  )[key]
                }
              </button>
            ))}
          </div>
          <div role="tabpanel">
            {tab === "streak" && (
              <div className="flex flex-col gap-4">
                <StreakView streak={streak} />
                {streak.today ? (
                  <TrackingOverview today={streak.today} startedOn={settings.startedOn ?? null} refresh={streak} />
                ) : null}
              </div>
            )}
            {tab === "checkin" && <CheckInForm options={options} onStale={load} onSaved={load} />}
            {tab === "lapse" && (
              <LapseForm options={options} settings={settings} onStale={load} onSaved={(s) => setStreak(s)} />
            )}
            {tab === "history" && <HistoryView settings={settings} onStreak={setStreak} />}
          </div>
        </>
      )}
      </div>
      <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-14">
      {/* ARENA-010: computed on read from the same records, re-read after every saved change. */}
      {settings?.timeZone && options && streak && <InsightsCard refresh={streak} />}

      {/* The two reminder switches are account settings: usable before the tracking zone is set. */}
      {settings && <ReminderSettingsCard />}
      </div>
      </div>
    </ParticipantShell>
  );
}

function TimeZoneSetup({ onSaved }: { onSaved: () => Promise<void> }) {
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.request<TrackingSettings>("/tracking/settings", { method: "PUT", body: { timeZone: zone } });
      await onSaved();
    } catch (e) {
      setError(errorCopy(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <h2 className="font-display text-h3 font-bold text-ink">{t("tracking.settings.title")}</h2>
      <p className="mt-2 text-body text-ink2">{t("tracking.settings.timezone.help")}</p>
      <label className="mt-4 block">
        <span className="text-small font-medium text-ink">{t("tracking.settings.timezone")}</span>
        <input type="text" value={zone} onChange={(e) => setZone(e.target.value)} className={INPUT} dir="ltr" />
      </label>
      {error && <p className="mt-2 text-small text-danger" role="alert">{error}</p>}
      <div className="mt-4">
        <Button onClick={() => void save()} disabled={saving || !zone}>
          {saving ? t("common.loading") : t("tracking.settings.submit")}
        </Button>
      </div>
    </Card>
  );
}

function StreakView({ streak }: { streak: StreakSummary }) {
  const items: [string, number][] = [
    [t("tracking.streak.current"), streak.currentStreakDays],
    [t("tracking.streak.longest"), streak.longestStreakDays],
    [t("tracking.streak.total"), streak.totalCleanDays],
  ];
  return (
    <Card>
      <h2 className="font-display text-h3 font-bold text-ink">{t("tracking.streak.title")}</h2>
      {/* D58 (Aero reference): the three counts keep equal standing — no flame, no trophy — and are
          set in the dotted numeral face (Latin digits only, design-guidelines §3). */}
      <dl className="mt-4 grid grid-cols-3 gap-4" data-testid="streak">
        {items.map(([label, value]) => (
          <div key={label} className="text-center">
            <dt className="text-small text-ink2">{label}</dt>
            <dd className="numeric font-dots text-display font-black leading-none text-primary">
              {n(value)}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-caption text-ink3">{t("tracking.streak.note")}</p>
    </Card>
  );
}

/** How many days of check-ins the history shows before «اعرض الأيام الأقدم». */
const RECENT_DAYS = 7;

function HistoryView({ settings, onStreak }: { settings: TrackingSettings; onStreak: (s: StreakSummary) => void }) {
  const [lapses, setLapses] = useState<Lapse[] | null>(null);
  const [checkIns, setCheckIns] = useState<CheckIn[] | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [confirmingCheckIn, setConfirmingCheckIn] = useState<string | null>(null);

  const load = useCallback(async () => {
    const zone = settings.timeZone ?? "UTC";
    const day = (ms: number) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
    const range = `from=${day(Date.now() - 29 * 86_400_000)}&to=${day(Date.now())}`;
    const [l, c] = await Promise.all([
      api.request<{ lapses: Lapse[] }>(`/tracking/lapses?${range}`),
      api.request<{ checkIns: CheckIn[] }>(`/tracking/check-ins?${range}`),
    ]);
    setLapses(l.lapses);
    setCheckIns(c.checkIns);
  }, [settings.timeZone]);

  useEffect(() => {
    load().catch(() => setError(t("common.error.generic")));
  }, [load]);

  // 0.18.0-draft (D63): a check-in recorded by mistake can be removed for 24 h, then entered again.
  const removeCheckIn = async (checkInId: string) => {
    setError(null);
    try {
      await api.request(`/tracking/check-ins/${encodeURIComponent(checkInId)}`, { method: "DELETE" });
      setConfirmingCheckIn(null);
      await load();
    } catch (e) {
      setError(
        e instanceof ApiError && e.isProblemCode("CHECK_IN_LOCKED")
          ? t("tracking.checkin.locked")
          : errorCopy(e),
      );
      setConfirmingCheckIn(null);
    }
  };

  const remove = async (lapseId: string) => {
    setError(null);
    try {
      onStreak(await api.request<StreakSummary>(`/tracking/lapses/${lapseId}`, { method: "DELETE" }));
      setConfirming(null);
      await load();
    } catch (e) {
      setError(errorCopy(e));
      setConfirming(null);
    }
  };

  const days = [...new Set((checkIns ?? []).map((c) => c.localDate))];
  if (!lapses || !checkIns) return error ? <p role="alert" className="text-danger">{error}</p> : <Loading label={t("common.loading")} />;

  return (
    <Card>
      <h2 className="font-display text-h3 font-bold text-ink">{t("tracking.history.title")}</h2>
      {error && <p className="mt-2 text-small text-danger" role="alert">{error}</p>}
      {lapses.length === 0 && checkIns.length === 0 && <p className="mt-2 text-body text-ink2">{t("tracking.history.empty")}</p>}
      {lapses.length > 0 && (
        <section className="mt-4" aria-labelledby="history-lapses">
          <h3 id="history-lapses" className="text-small font-semibold text-ink">{t("tracking.history.lapses")}</h3>
          <ul className="mt-2 space-y-3">
            {lapses.map((lapse) => {
              const deletable = Date.now() < Date.parse(lapse.deletableUntil);
              return (
                <li key={lapse.lapseId} className="rounded-lg border border-line bg-surface p-3" data-testid="history-lapse">
                  <p className="text-small text-ink">
                    <span className="numeric">{lapse.localDate}</span> · {lapse.channel.title} · {lapse.trigger.title} ·{" "}
                    {t("tracking.history.minutes", { minutes: n(lapse.durationMinutes) })}
                  </p>
                  <p className="mt-1 text-caption text-ink2">{lapse.action.counterAction}</p>
                  {deletable && confirming !== lapse.lapseId && (
                    <button type="button" className="mt-2 text-small font-medium text-danger underline" onClick={() => setConfirming(lapse.lapseId)}>
                      {t("tracking.lapse.delete")}
                    </button>
                  )}
                  {confirming === lapse.lapseId && (
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      <span className="text-small text-ink2">{t("tracking.lapse.delete.confirm")}</span>
                      <button type="button" className="text-small font-semibold text-danger underline" onClick={() => void remove(lapse.lapseId)}>
                        {t("tracking.lapse.delete.yes")}
                      </button>
                      <button type="button" className="text-small text-ink2 underline" onClick={() => setConfirming(null)}>
                        {t("tracking.lapse.delete.no")}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {checkIns.length > 0 && (
        <section className="mt-4" aria-labelledby="history-checkins">
          <h3 id="history-checkins" className="text-small font-semibold text-ink">{t("tracking.history.checkins")}</h3>
          {/* One block per day, newest first; a week at a time so a month is not one long list. */}
          <ul className="mt-2 flex flex-col gap-2">
            {(showAll ? days : days.slice(0, RECENT_DAYS)).map((day) => (
              <li key={day} className="rounded-lg bg-surface2 p-3">
                <p className="numeric text-caption font-semibold text-ink2">{day}</p>
                <ul className="mt-2 flex flex-col gap-2">
                  {checkIns
                    .filter((c) => c.localDate === day)
                    .map((c) => (
                      <li
                        key={c.checkInId}
                        className="flex flex-wrap items-center gap-2 text-small text-ink2"
                        data-testid="history-checkin"
                      >
                        <span
                          aria-hidden="true"
                          className="inline-flex h-9 min-w-9 items-center justify-center rounded-pill bg-surface px-2 font-dots text-body font-black text-primary"
                        >
                          {n(c.craving)}
                        </span>
                        <span>
                          {t("tracking.history.checkin.line", { craving: n(c.craving), mood: n(c.mood) })}
                        </span>
                        {c.triggers.map((x) => (
                          <span key={x.key} className="rounded-pill bg-surface px-3 py-1 text-caption">
                            {x.title}
                          </span>
                        ))}
                        {c.deletableUntil && Date.now() < Date.parse(c.deletableUntil) ? (
                          confirmingCheckIn === c.checkInId ? (
                            <span className="flex w-full flex-wrap items-center gap-3">
                              <span className="text-caption text-ink2">{t("tracking.checkin.delete.confirm")}</span>
                              <button
                                type="button"
                                className="min-h-[44px] text-small font-semibold text-danger underline"
                                onClick={() => void removeCheckIn(c.checkInId)}
                              >
                                {t("tracking.checkin.delete.yes")}
                              </button>
                              <button
                                type="button"
                                className="min-h-[44px] text-small text-ink2 underline"
                                onClick={() => setConfirmingCheckIn(null)}
                              >
                                {t("tracking.lapse.delete.no")}
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="ms-auto min-h-[44px] text-caption font-medium text-ink2 underline"
                              onClick={() => setConfirmingCheckIn(c.checkInId)}
                              data-testid="history-checkin-delete"
                            >
                              {t("tracking.checkin.delete")}
                            </button>
                          )
                        ) : null}
                      </li>
                    ))}
                </ul>
              </li>
            ))}
          </ul>
          {!showAll && days.length > RECENT_DAYS ? (
            <Button variant="secondary" className="mt-3" onClick={() => setShowAll(true)}>
              {t("tracking.history.more")}
            </Button>
          ) : null}
        </section>
      )}
    </Card>
  );
}
