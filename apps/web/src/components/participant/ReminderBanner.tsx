"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Me, Reminder, ReminderList } from "@masaha/contracts";
import { api } from "@/lib/api";
import { t } from "@/lib/copy";

/**
 * The in-app reminders due now, as a small banner on the participant home (ARENA-010, contract
 * 0.13.0-draft /reminders, D47).
 *
 * The server decides what is due by the wall clock in the participant's tracking zone; this banner
 * only renders it, below the home screen's main card, and renders nothing at all when nothing is
 * due. Nothing is stored or pushed: the reminder exists for the moment the page is drawn, and a
 * reload simply asks again.
 */
export function ReminderBanner({ me }: { me: Me }) {
  const [reminders, setReminders] = useState<Reminder[]>([]);

  useEffect(() => {
    if (!me.emailVerified) return;
    let active = true;
    api
      .request<ReminderList>("/reminders")
      .then((res) => {
        if (active) setReminders(res.reminders);
      })
      .catch(() => {
        // A reminder is an extra: if the read fails (a referral, a network blip) the home screen is
        // unchanged instead of showing an error where a reminder would have been.
        if (active) setReminders([]);
      });
    return () => {
      active = false;
    };
  }, [me.emailVerified]);

  if (!me.emailVerified || reminders.length === 0) return null;

  return (
    <aside
      aria-labelledby="reminder-banner-title"
      data-testid="reminder-banner"
      className="mx-auto w-full max-w-reading rounded-lg border border-line bg-surface2 px-4 py-3"
    >
      <h2 id="reminder-banner-title" className="text-small font-semibold text-ink">
        {t("reminders.banner.title")}
      </h2>
      <ul className="mt-1 space-y-1">
        {reminders.map((reminder) => (
          <li
            key={reminder.kind}
            className="text-small text-ink2"
            data-testid={`reminder-${reminder.kind}`}
          >
            {reminder.kind === "riskWindow"
              ? t("reminders.banner.risk")
              : t("reminders.banner.checkIn")}
          </li>
        ))}
      </ul>
      <Link
        href="/participant/tracking"
        className="mt-2 inline-flex min-h-[44px] items-center text-small font-semibold text-primary underline"
      >
        {t("reminders.banner.open")}
      </Link>
    </aside>
  );
}
