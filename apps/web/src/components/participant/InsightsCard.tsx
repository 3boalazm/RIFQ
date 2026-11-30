"use client";

import Link from "next/link";
import { SceneImage } from "@/components/participant/SceneImage";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Insights, Problem } from "@masaha/contracts";
import { ApiError, api } from "@/lib/api";
import { t } from "@/lib/copy";
import { Card, ExperimentalBadge } from "@/components/ui/Fields";
import { n } from "@/components/participant/TrackingForms";

/**
 * Pattern insights in daily tracking (ARENA-010, contract 0.13.0-draft /insights, D47).
 *
 * Everything shown here is the server's: the peak hours are integers in the participant's own
 * tracking zone (rendered as wall-clock times), the trigger is the server's title, and the numbers
 * are computed on read. The two empty states are deliberately different — "not enough data yet"
 * (below the sufficiency limit) and "no peak hour yet" (enough events, spread over hours) — because
 * they mean different things to the participant.
 *
 * During a referral the read answers 409 PATHWAY_REFERRAL_ACTIVE: insights are self-guided plan
 * support, so the card says the summary is paused and points at the result. All copy is neutral and
 * carries no topic word; the titles themselves are the participant's own choices.
 */
export function InsightsCard({ refresh }: { refresh?: unknown } = {}) {
  const [insights, setInsights] = useState<Insights | null>(null);
  const [referral, setReferral] = useState(false);
  const [failed, setFailed] = useState(false);
  // Only the newest read may land: a slow answer to an older read never overwrites a newer one.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const next = await api.request<Insights>("/insights");
      if (ticket !== latest.current) return;
      setFailed(false);
      setReferral(false);
      setInsights(next);
    } catch (error) {
      if (ticket !== latest.current) return;
      const problem = error instanceof ApiError ? (error.problem as Problem) : null;
      setReferral(problem?.code === "PATHWAY_REFERRAL_ACTIVE");
      setFailed(problem?.code !== "PATHWAY_REFERRAL_ACTIVE");
    }
  }, []);

  // `refresh` changes after every saved check-in, lapse or deletion (the page passes the streak it
  // gets back), so a threshold crossed on this page shows at once, in either direction.
  useEffect(() => {
    void load();
  }, [load, refresh]);

  // Nothing is rendered until the read answers: a card that appears with stale numbers and then
  // rewrites itself would be worse than a card that arrives once.
  if (!insights && !referral && !failed) return null;

  if (failed) {
    return (
      <Card data-testid="insights-error">
        <p role="alert" className="text-small text-danger">
          {t("insights.error")}
        </p>
      </Card>
    );
  }

  if (referral) {
    return (
      <Card data-testid="insights-referral">
        <h2 className="font-display text-h3 font-bold text-ink">{t("insights.title")}</h2>
        <p className="mt-2 text-small text-ink2">{t("insights.referral")}</p>
        <Link
          href="/participant/result"
          className="mt-3 inline-flex min-h-[44px] items-center text-small font-semibold text-primary underline"
        >
          {t("library.referral.result")}
        </Link>
      </Card>
    );
  }

  if (!insights) return null;

  return (
    <Card data-testid="insights-card">
      <SceneImage src="/images/insights-blur.webp" className="mb-4 h-20" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-h3 font-bold text-ink">{t("insights.title")}</h2>
        <ExperimentalBadge label={t("common.experimental")} />
      </div>
      <p className="mt-2 text-small text-ink2">
        {t("insights.intro", { days: n(insights.windowDays) })}
      </p>

      {!insights.sufficient ? (
        <div data-testid="insights-empty" className="mt-4 rounded-md bg-surface2 p-3">
          <p className="text-small font-medium text-ink">{t("insights.notEnough")}</p>
          <p className="mt-1 text-caption text-ink2">{t("insights.notEnough.help")}</p>
        </div>
      ) : insights.peakHours.length === 0 ? (
        <div data-testid="insights-no-peak" className="mt-4 rounded-md bg-surface2 p-3">
          <p className="text-small font-medium text-ink">{t("insights.noPeak")}</p>
          <p className="mt-1 text-caption text-ink2">{t("insights.noPeak.help")}</p>
        </div>
      ) : (
        <section className="mt-4" aria-labelledby="insights-peak">
          <h3 id="insights-peak" className="text-small font-semibold text-ink">
            {t("insights.peak.title")}
          </h3>
          {/* Activity / Bookings references: frosted tiles, the hour in the dotted numeral face. */}
          <ul
            className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3"
            data-testid="insights-peak-hours"
          >
            {insights.peakHours.map((peak) => (
              <li
                key={peak.hour}
                className="glass flex flex-col gap-1 rounded-lg p-3 text-small text-ink"
              >
                <span className="numeric font-dots text-h2 font-black leading-none" dir="ltr">
                  {wallTime(peak.hour)}
                </span>
                <span className="text-ink2">
                  {t("insights.peak.events", { events: n(peak.events) })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {insights.topTrigger ? (
        <p
          data-testid="insights-trigger"
          className="bubble-warm mt-4 rounded-lg p-3 text-small text-ink"
        >
          <span className="text-ink2">{t("insights.top.label")} </span>
          <span className="font-semibold">{insights.topTrigger.title}</span>
          <span className="text-ink3">
            {" · "}
            {t("insights.top.mentions", { mentions: n(insights.topTrigger.mentions) })}
          </span>
        </p>
      ) : null}
    </Card>
  );
}

/** A wall-clock hour in the participant's tracking zone, as `HH:00` (never a browser-local time). */
export function wallTime(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}
