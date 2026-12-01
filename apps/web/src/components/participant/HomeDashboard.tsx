"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { CheckIn, Me, StreakSummary } from "@masaha/contracts";
import { DailyArticleCard } from "@/components/participant/DailyArticleCard";
import { ICONS, icon } from "@/components/participant/ParticipantShell";
import { ReminderBanner } from "@/components/participant/ReminderBanner";
import { WelcomeTour } from "@/components/participant/WelcomeTour";
import { Card } from "@/components/ui/Fields";
import { api } from "@/lib/api";
import { t } from "@/lib/copy";

/**
 * The participant home once there is a result (D58, canvas «الرئيسية»): the greeting and hero
 * (Aisha), the current streak in the dotted face over the week's urge line (Aero), today's two
 * check-in moments (Pulsetto) and the four shortcuts. Every number is one the participant already
 * has — the streak counters and their own check-ins — nothing is scored or invented here.
 */
export function HomeDashboard({ me, children }: { me: Me; children?: React.ReactNode }) {
  const [streak, setStreak] = useState<StreakSummary | null>(null);
  const [checkIns, setCheckIns] = useState<CheckIn[]>([]);

  useEffect(() => {
    let live = true;
    (async () => {
      const summary = await api.request<StreakSummary>("/tracking/streak");
      if (!live) return;
      setStreak(summary);
      if (!summary.today) return;
      const list = await api.request<{ checkIns: CheckIn[] }>(
        `/tracking/check-ins?from=${shiftDate(summary.today, -6)}&to=${summary.today}`,
      );
      if (live) setCheckIns(list.checkIns);
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const hour = new Date().getHours();
  const zone = streak?.timeZone ?? null;
  const today = streak?.today ?? null;
  const todays = today ? checkIns.filter((c) => c.localDate === today) : [];
  const morning = zone ? todays.some((c) => localHour(c.occurredAt, zone) < 12) : false;
  const evening = zone ? todays.some((c) => localHour(c.occurredAt, zone) >= 12) : false;
  const done = Number(morning) + Number(evening);

  return (
    <>
      <header className="flex flex-col gap-1 px-1">
        <p className="text-small text-ink2">
          {hour >= 5 && hour < 12 ? t("home.greeting.morning") : t("home.greeting.evening")}
        </p>
        <h1 className="font-display text-h1 font-bold leading-tight text-ink">{t("home.title")}</h1>
      </header>

      <WelcomeTour />

      {/* Desktop: the hero beside the two day cards; phones stack them. */}
      <div
        className={`grid grid-cols-[minmax(0,1fr)] gap-3 sm:gap-4 ${
          streak && zone ? "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""
        }`}
      >
        {/* Hero: the dawn scene with the day's one action. */}
        <section
          aria-labelledby="home-hero-title"
          className="relative h-[180px] overflow-hidden rounded-xl bg-surface2 sm:h-[220px] lg:h-auto lg:min-h-[320px]"
        >
          <Image
            src="/images/hero-dawn.webp"
            alt=""
            fill
            priority
            unoptimized
            sizes="(max-width: 768px) 100vw, 900px"
            className="object-cover [[data-theme=dark]_&]:brightness-[.45] [[data-theme=oled]_&]:brightness-[.4]"
          />
          <div className="absolute start-5 top-5 flex flex-col gap-3">
            <h2
              id="home-hero-title"
              className="font-display text-h2 font-bold leading-snug text-ink"
            >
              {t("participant.hero.title")}
            </h2>
            <Link
              href="/participant/tracking"
              className="inline-flex min-h-[44px] items-center gap-2 self-start rounded-pill bg-ink px-5 text-small font-semibold text-bg hover:opacity-90"
            >
              {t("home.hero.action")}
              {icon(ICONS.arrow, "h-4 w-4")}
            </Link>
          </div>
        </section>

        {streak && zone ? (
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:h-full">
            <section
              aria-label={t("home.streak.aria", { days: String(streak.currentStreakDays) })}
              className="flex flex-col gap-1 rounded-xl bg-surface p-4 shadow-1 sm:p-6"
              data-testid="home-streak"
            >
              <span className="text-caption text-ink2">{t("tracking.streak.current")}</span>
              <span
                aria-hidden="true"
                className="font-dots text-[64px] font-black leading-none text-primary"
              >
                {streak.currentStreakDays}
              </span>
              <Wave checkIns={checkIns} today={today} />
              <span className="text-caption text-ink3">
                {t("home.streak.meta", {
                  longest: String(streak.longestStreakDays),
                  total: String(streak.totalCleanDays),
                })}
              </span>
            </section>

            <section
              aria-labelledby="home-today-title"
              className="flex flex-col gap-3 rounded-xl bg-primary p-4 text-onPrimary sm:p-6"
              data-testid="home-today"
            >
              <h2 id="home-today-title" className="font-ui text-caption font-medium opacity-80">
                {t("home.today.title")}
              </h2>
              <div className="flex flex-1 items-center justify-center">
                <Moment filled={morning} label={t("home.today.morning")} />
                <Moment filled={evening} label={t("home.today.evening")} overlap />
              </div>
              <p className="text-caption opacity-80" role="status">
                {done === 2
                  ? t("home.today.both")
                  : done === 1
                    ? t("home.today.one")
                    : t("home.today.none")}
              </p>
            </section>
          </div>
        ) : null}
      </div>

      {children}

      {streak && !zone ? (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-body text-ink2">{t("home.zone.body")}</p>
          <Link
            href="/participant/tracking"
            className="inline-flex min-h-[44px] items-center rounded-pill bg-primary px-5 text-small font-semibold text-onPrimary"
          >
            {t("home.zone.action")}
          </Link>
        </Card>
      ) : null}

      <nav aria-label={t("home.shortcuts")} className="grid grid-cols-4 gap-2 sm:gap-3">
        {[
          { href: "/participant/tracking", label: t("home.shortcut.tracking"), d: ICONS.tracking },
          { href: "/participant/exercises", label: t("home.shortcut.exercises"), d: ICONS.leaf },
          { href: "/participant/library", label: t("home.shortcut.library"), d: ICONS.book },
          { href: "/participant/plan", label: t("home.shortcut.plan"), d: ICONS.checklist },
        ].map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="flex h-[84px] flex-col items-center justify-center gap-2 rounded-lg bg-surface text-caption font-medium text-ink shadow-1 hover:bg-surface2 sm:h-24 sm:text-small"
          >
            <span className="text-primary">{icon(item.d)}</span>
            {item.label}
          </Link>
        ))}
      </nav>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2 [&>*:only-child]:lg:col-span-2">
        <ReminderBanner me={me} />
        <DailyArticleCard me={me} />
      </div>

      {/* The rest of the destinations, for phones where the bottom bar holds only four. */}
      <ul className="flex flex-col overflow-hidden rounded-xl bg-surface shadow-1 md:hidden">
        {[
          { href: "/participant/compare", label: t("home.more.compare"), d: ICONS.compare },
          { href: "/participant/report", label: t("home.more.report"), d: ICONS.report },
        ].map((item) => (
          <li key={item.href} className="border-b border-line last:border-b-0">
            <Link
              href={item.href}
              className="flex min-h-[56px] items-center gap-3 px-5 text-body text-ink hover:bg-surface2"
            >
              <span className="text-primary">{icon(item.d)}</span>
              <span className="flex-1">{item.label}</span>
              <span className="text-ink3">{icon(ICONS.arrow, "h-4 w-4")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Two overlapping circles, one per half of the day; filled once a check-in falls in it. */
function Moment({ filled, label, overlap }: { filled: boolean; label: string; overlap?: boolean }) {
  return (
    <span className={`flex flex-col items-center gap-1 ${overlap ? "-ms-2" : ""}`}>
      <span
        aria-hidden="true"
        className={`flex h-14 w-14 items-center justify-center rounded-pill sm:h-16 sm:w-16 ${
          filled
            ? "bg-onPrimary text-primary"
            : "border-2 border-dotted border-onPrimary opacity-60"
        }`}
      >
        {filled ? icon("M5 12l5 5 9-10", "h-5 w-5") : null}
      </span>
      <span className="text-caption">{label}</span>
    </span>
  );
}

/** The average urge (0–10) of each of the last seven days, as a thin line; days without a check-in are gaps. */
function Wave({ checkIns, today }: { checkIns: CheckIn[]; today: string | null }) {
  if (!today) return null;
  const days = Array.from({ length: 7 }, (_, i) => shiftDate(today, i - 6));
  const values = days.map((day) => {
    const list = checkIns.filter((c) => c.localDate === day);
    return list.length ? list.reduce((sum, c) => sum + c.craving, 0) / list.length : null;
  });
  if (values.every((v) => v === null)) return <span className="h-9" aria-hidden="true" />;
  const x = (i: number) => 4 + (i * 112) / 6;
  // A sparkline shows the week's shape: the top is the week's highest day (at least 3 on the 0–10
  // scale, so a calm week stays low instead of being stretched into peaks).
  const top = Math.max(3, ...values.map((v) => v ?? 0));
  const y = (v: number) => 32 - (v / top) * 26;
  const segments: string[] = [];
  let current = "";
  values.forEach((v, i) => {
    if (v === null) {
      if (current) segments.push(current);
      current = "";
    } else current += `${current ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
  });
  if (current) segments.push(current);
  return (
    <svg
      viewBox="0 0 120 36"
      className="h-9 w-full text-accent"
      aria-label={t("home.streak.wave")}
      role="img"
      preserveAspectRatio="none"
    >
      {segments.map((d) => (
        <path
          key={d}
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {values.map((v, i) =>
        v === null ? null : (
          <circle key={days[i]} cx={x(i)} cy={y(v)} r={1.6} fill="currentColor" />
        ),
      )}
    </svg>
  );
}

function shiftDate(date: string, days: number): string {
  const ms = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function localHour(instant: string, timeZone: string): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { timeZone, hour: "numeric", hourCycle: "h23" }).format(
      new Date(instant),
    ),
  );
}
