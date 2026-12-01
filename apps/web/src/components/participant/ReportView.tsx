"use client";

import type { TherapistReport } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { Card, ExperimentalBadge } from "@/components/ui/Fields";
import { n } from "@/components/participant/TrackingForms";

/**
 * The therapist report as HTML (ARENA-011). Shared by the participant's page and the public shared
 * page. Every label is the server's (verbatim from each pinned version) or neutral client copy;
 * numbers are formatted like the rest of the product.
 */
export function ReportView({ report }: { report: TherapistReport }) {
  const value = (v: number | null) => (v === null ? t("report.none") : n(v));
  const row = (label: string, v: string, testId?: string) => (
    <div
      className="flex items-baseline justify-between gap-4 border-b border-line py-2 last:border-b-0"
      data-testid={testId}
    >
      <dt className="text-small text-ink2">{label}</dt>
      <dd className="text-body font-semibold text-ink">{v}</dd>
    </div>
  );
  const latestScores = report.scoreHistory[report.scoreHistory.length - 1]?.scores ?? {};
  const tiles: [string, number][] = [
    [t("report.checkIns"), report.tracking.checkIns],
    [t("report.lapses"), report.tracking.lapses],
    [t("report.completedSessions"), report.adherence.completedSessions],
    [t("report.currentStreak"), report.tracking.currentStreakDays],
  ];
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2"
      data-testid="report-view"
    >
      {/* D58 (Oura / Credit references): the window at a glance — the same numbers the lists below
          carry, never a new score. Hidden from assistive tech, which reads the full lists. */}
      {report.today ? (
        <div
          aria-hidden="true"
          className="flex flex-col gap-2 lg:col-span-2 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
        >
          <div className="rounded-xl bg-accentFill p-5 text-onAccent">
            <p className="text-small">{t("report.meanCraving")}</p>
            <p className="mt-1 font-display text-display font-bold leading-none">
              {value(report.tracking.meanCraving)}
              <span className="text-h3"> / 10</span>
            </p>
            <p className="mt-2 text-caption">
              {t("report.window").replace("{days}", n(report.windowDays || 28))}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {tiles.map(([label, v]) => (
              <div key={label} className="rounded-lg bg-surface2 p-4">
                <p className="text-caption text-ink2">{label}</p>
                <p className="mt-2 font-dots text-h1 font-black leading-none text-ink">{n(v)}</p>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-display text-h3 font-bold text-ink">{t("report.profile")}</h2>
          <ExperimentalBadge label={t("common.experimental")} />
        </div>
        <p className="mt-1 text-small text-ink3">{t("report.experimental")}</p>
        {!report.profile ? (
          <p className="mt-3 text-body text-ink2" data-testid="report-no-attempt">
            {t("report.noAttempt")}
          </p>
        ) : (
          <dl className="mt-3" data-testid="report-profile">
            {row(t("report.submittedOn"), report.profile.submittedOn)}
            {report.profile.pathwayState === "REFERRAL_ACTIVE" ? (
              <p className="py-2 text-body text-ink2" data-testid="report-referral">
                {t("report.referral")}
              </p>
            ) : (
              row(t("report.stage"), report.profile.stageLabel ?? t("report.none"))
            )}
            {report.dimensions.map((d) => row(d.label, value(latestScores[d.key] ?? null)))}
          </dl>
        )}
      </Card>

      <Card>
        <h2 className="font-display text-h3 font-bold text-ink">
          {t("report.window").replace("{days}", n(report.windowDays || 28))}
        </h2>
        {!report.today ? (
          <p className="mt-3 text-body text-ink2" data-testid="report-no-tracking">
            {t("report.noTracking")}
          </p>
        ) : (
          <dl className="mt-3" data-testid="report-tracking">
            {row(t("report.checkIns"), n(report.tracking.checkIns), "report-checkins")}
            {row(t("report.meanCraving"), value(report.tracking.meanCraving))}
            {row(t("report.meanMood"), value(report.tracking.meanMood))}
            {row(t("report.lapses"), n(report.tracking.lapses), "report-lapses")}
            {row(t("report.lapseDays"), n(report.tracking.lapseDays))}
            {row(t("report.currentStreak"), n(report.tracking.currentStreakDays))}
            {row(t("report.longestStreak"), n(report.tracking.longestStreakDays))}
            {row(t("report.cleanDays"), n(report.tracking.totalCleanDays))}
            {row(t("report.completedSessions"), n(report.adherence.completedSessions))}
            {row(t("report.activeDays"), n(report.adherence.activeDays))}
          </dl>
        )}
      </Card>

      <Card>
        <h2 className="font-display text-h3 font-bold text-ink">{t("report.triggers")}</h2>
        {report.topTriggers.length === 0 ? (
          <p className="mt-3 text-body text-ink2">{t("report.noTriggers")}</p>
        ) : (
          <dl className="mt-3" data-testid="report-triggers">
            {report.topTriggers.map((trigger) =>
              row(trigger.title, t("report.mentions").replace("{count}", n(trigger.mentions))),
            )}
          </dl>
        )}
      </Card>

      {report.scoreHistory.length > 0 && (
        <Card>
          <h2 className="font-display text-h3 font-bold text-ink">{t("report.history")}</h2>
          <ol className="mt-3 flex flex-col gap-3" data-testid="report-history">
            {report.scoreHistory.map((entry, i) => (
              <li key={`${entry.submittedOn}-${i}`} className="rounded-md bg-surface2 p-3">
                <p className="text-body font-semibold text-ink">
                  {entry.submittedOn}
                  {entry.stageLabel ? ` — ${entry.stageLabel}` : ""}
                </p>
                <dl className="mt-1">
                  {Object.entries(entry.scores).map(([key, score]) =>
                    row(entry.labels[key] ?? key, n(score)),
                  )}
                </dl>
              </li>
            ))}
          </ol>
        </Card>
      )}
    </div>
  );
}
