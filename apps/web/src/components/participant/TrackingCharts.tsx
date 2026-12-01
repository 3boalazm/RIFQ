"use client";

import { useEffect, useState } from "react";
import type { CheckIn, Lapse } from "@masaha/contracts";
import { n } from "@/components/participant/TrackingForms";
import { Card } from "@/components/ui/Fields";
import { api } from "@/lib/api";
import { t } from "@/lib/copy";

const DAY_MS = 86_400_000;
const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
/** Saturday-first column (0–6) of a local date. */
const column = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 1) % 7;

/**
 * The month at a glance and the 28-day trend, under the streak counters (D58: only the
 * participant's own records — a day's lapse and check-ins, the daily average of what they entered —
 * never a score). A lapse day is a neutral ring: not red (urgent emergencies only) and not orange.
 */
export function TrackingOverview({
  today,
  startedOn,
  refresh,
}: {
  today: string;
  startedOn: string | null;
  refresh: unknown;
}) {
  const [checkIns, setCheckIns] = useState<CheckIn[] | null>(null);
  const [lapses, setLapses] = useState<Lapse[] | null>(null);

  useEffect(() => {
    let live = true;
    const range = `from=${shift(today, -34)}&to=${today}`;
    Promise.all([
      api.request<{ lapses: Lapse[] }>(`/tracking/lapses?${range}`),
      api.request<{ checkIns: CheckIn[] }>(`/tracking/check-ins?${range}`),
    ])
      .then(([l, c]) => {
        if (!live) return;
        setLapses(l.lapses);
        setCheckIns(c.checkIns);
      })
      .catch(() => undefined); // The counters above still stand; this card just stays out.
    return () => {
      live = false;
    };
  }, [today, refresh]);

  if (!checkIns || !lapses) return null;

  return (
    <>
      <MonthCalendar today={today} startedOn={startedOn} checkIns={checkIns} lapses={lapses} />
      <Trend today={today} checkIns={checkIns} />
    </>
  );
}

type DayState = "outside" | "lapse" | "checkedIn" | "clean";

function MonthCalendar({
  today,
  startedOn,
  checkIns,
  lapses,
}: {
  today: string;
  startedOn: string | null;
  checkIns: CheckIn[];
  lapses: Lapse[];
}) {
  // Five full weeks ending with the week that holds today.
  const first = shift(today, -column(today) - 28);
  const days = Array.from({ length: 35 }, (_, index) => shift(first, index));
  const lapseDays = new Set(lapses.map((lapse) => lapse.localDate));
  const checkInDays = new Set(checkIns.map((checkIn) => checkIn.localDate));
  const stateOf = (day: string): DayState =>
    day > today || (startedOn !== null && day < startedOn)
      ? "outside"
      : lapseDays.has(day)
        ? "lapse"
        : checkInDays.has(day)
          ? "checkedIn"
          : "clean";
  const label: Record<Exclude<DayState, "outside">, string> = {
    lapse: t("tracking.calendar.lapse"),
    checkedIn: t("tracking.calendar.checkedIn"),
    clean: t("tracking.calendar.clean"),
  };
  const weekday = new Intl.DateTimeFormat("ar", { weekday: "narrow", timeZone: "UTC" });

  return (
    <Card data-testid="tracking-calendar">
      <h2 className="font-display text-h3 font-bold text-ink">{t("tracking.calendar.title")}</h2>
      <div aria-hidden="true" className="mt-4 grid grid-cols-7 gap-1.5 text-center sm:gap-2">
        {days.slice(0, 7).map((day) => (
          <span key={day} className="text-caption text-ink3">
            {weekday.format(new Date(`${day}T00:00:00Z`))}
          </span>
        ))}
      </div>
      <ol className="mt-2 grid grid-cols-7 gap-1.5 sm:gap-2">
        {days.map((day) => {
          const state = stateOf(day);
          return (
            <li
              key={day}
              data-state={state}
              className={`numeric relative flex aspect-square items-center justify-center rounded-lg text-caption font-medium ${
                state === "checkedIn"
                  ? "bg-primary text-onPrimary"
                  : state === "clean"
                    ? "bg-primarySoft text-primary"
                    : state === "lapse"
                      ? "border-2 border-ink2 bg-surface text-ink"
                      : "bg-surface2"
              } ${day === today ? "outline outline-2 outline-offset-2 outline-focus" : ""}`}
            >
              {state === "outside" ? null : <span aria-hidden="true">{Number(day.slice(8))}</span>}
              <span className="sr-only">
                {day}
                {state === "outside" ? "" : `: ${label[state]}`}
              </span>
            </li>
          );
        })}
      </ol>
      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-caption text-ink2" aria-hidden="true">
        <li className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-sm bg-primary" />
          {label.checkedIn}
        </li>
        <li className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-sm bg-primarySoft" />
          {label.clean}
        </li>
        <li className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-sm border-2 border-ink2" />
          {label.lapse}
        </li>
      </ul>
    </Card>
  );
}

function Trend({ today, checkIns }: { today: string; checkIns: CheckIn[] }) {
  const days = Array.from({ length: 28 }, (_, index) => shift(today, index - 27));
  const average = (day: string, pick: (checkIn: CheckIn) => number) => {
    const list = checkIns.filter((checkIn) => checkIn.localDate === day);
    return list.length ? list.reduce((sum, c) => sum + pick(c), 0) / list.length : null;
  };
  const craving = days.map((day) => average(day, (c) => c.craving));
  const mood = days.map((day) => average(day, (c) => c.mood));
  const empty = craving.every((value) => value === null);

  return (
    <Card data-testid="tracking-trend">
      <h2 className="font-display text-h3 font-bold text-ink">{t("tracking.trend.title")}</h2>
      {empty ? (
        <p className="mt-2 text-body text-ink2">{t("tracking.trend.empty")}</p>
      ) : (
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2">
          <Line
            label={t("tracking.trend.craving")}
            values={craving}
            min={0}
            max={10}
            tone="accent"
          />
          <Line label={t("tracking.trend.mood")} values={mood} min={1} max={5} tone="primary" />
        </div>
      )}
      {empty ? null : (
        <p className="numeric mt-3 flex justify-between text-caption text-ink3" dir="ltr">
          <span>{days[0]}</span>
          <span>{days[27]}</span>
        </p>
      )}
    </Card>
  );
}

/** One daily-average line on its own fixed scale; days without a check-in are gaps. */
function Line({
  label,
  values,
  min,
  max,
  tone,
}: {
  label: string;
  values: (number | null)[];
  min: number;
  max: number;
  tone: "accent" | "primary";
}) {
  const known = values.filter((value): value is number => value !== null);
  const low = Math.min(...known);
  const high = Math.max(...known);
  const x = (index: number) => 4 + (index * 272) / (values.length - 1);
  const y = (value: number) => 56 - ((value - min) / (max - min)) * 52;
  const segments: string[] = [];
  const dots: string[] = [];
  let current = "";
  values.forEach((value, index) => {
    if (value === null) {
      if (current) segments.push(current);
      current = "";
      return;
    }
    const point = `${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
    current += `${current ? "L" : "M"}${point}`;
    // A zero-length stroke with a round cap draws a dot that does not stretch with the chart.
    dots.push(`M${point}h0.01`);
  });
  if (current) segments.push(current);
  const round = (value: number) => n(Math.round(value * 10) / 10);

  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-small font-medium text-ink">{label}</figcaption>
      <svg
        viewBox="0 0 280 60"
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label}: ${t("tracking.trend.range", { min: round(low), max: round(high) })}`}
        className={`h-24 w-full rounded-lg bg-surface2 ${tone === "accent" ? "text-accent" : "text-primary"}`}
      >
        {[0.25, 0.5, 0.75].map((part) => (
          <path
            key={part}
            d={`M0 ${(4 + part * 52).toFixed(1)}H280`}
            className="text-line"
            stroke="currentColor"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        ))}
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
        <path
          d={dots.join("")}
          fill="none"
          stroke="currentColor"
          strokeWidth={5}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <p className="numeric text-caption text-ink2">
        {t("tracking.trend.range", { min: round(low), max: round(high) })}
      </p>
    </figure>
  );
}
