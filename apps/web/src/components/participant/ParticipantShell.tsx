"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Me } from "@masaha/contracts";
import { ReviewBanner } from "@/components/shell/ReviewBanner";
import { ThemeSwitch } from "@/components/shell/ThemeSwitch";
import { Button } from "@/components/ui/Button";
import { t } from "@/lib/copy";
import { clearDeviceReminder } from "@/lib/device-reminder";

/**
 * The participant shell (design-guidelines §6: one neutral bar, the review banner underneath).
 *
 * It only carries participant destinations. Staff navigation (`AppShell`) has no link here and this
 * shell has no link to the reviewer screens, so the two surfaces cannot cross (addendum 2).
 */
export function ParticipantShell({ me, children }: { me: Me | null; children: React.ReactNode }) {
  const pathname = usePathname();
  const nav = [
    { href: "/participant", label: t("participant.nav.start") },
    { href: "/participant/emergency", label: t("emergency.nav") },
    ...(me?.emailVerified
      ? [
          { href: "/participant/result", label: t("participant.nav.result") },
          { href: "/participant/compare", label: t("participant.nav.compare") },
          { href: "/participant/tracking", label: t("tracking.title") },
          { href: "/participant/exercises", label: t("participant.nav.exercises") },
          { href: "/participant/library", label: t("participant.nav.library") },
          { href: "/participant/report", label: t("report.nav") },
        ]
      : []),
  ];

  return (
    <div className="mx-auto flex min-h-dvh max-w-content flex-col gap-4 px-4 py-4 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-pill border border-line bg-surface px-4 py-2 shadow-1">
        <Link href="/participant" className="font-display text-h3 font-bold text-ink">
          {t("app.title")}
        </Link>
        <nav aria-label={t("participant.nav.start")} className="flex flex-wrap items-center gap-1">
          {nav.map((item) => {
            // The start link is the entry screen only: every participant screen shares its prefix,
            // so a prefix match would mark it active everywhere.
            const active =
              item.href === "/participant"
                ? pathname === "/participant"
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`rounded-pill px-4 py-2 text-small font-medium ${
                  active ? "bg-primarySoft text-primary" : "text-ink2 hover:bg-surface2"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          <ThemeSwitch />
          {me ? (
            <Link
              href="/participant/privacy"
              aria-current={pathname === "/participant/privacy" ? "page" : undefined}
              className="rounded-pill px-3 py-2 text-small font-medium text-ink2 hover:bg-surface2"
              data-testid="nav-privacy"
            >
              {t("privacy.nav")}
            </Link>
          ) : null}
          {me ? (
            <Button
              variant="secondary"
              className="min-h-[44px] px-4 text-small"
              onClick={async () => {
                await clearDeviceReminder().catch(() => undefined);
                await fetch("/api/auth/logout", {
                  method: "POST",
                  headers: { "x-masaha-csrf": csrf() },
                });
                window.location.assign("/login");
              }}
            >
              {t("nav.logout")}
            </Button>
          ) : null}
        </div>
      </header>
      <ReviewBanner />
      <main className="flex flex-1 flex-col gap-4 pb-10">{children}</main>
    </div>
  );
}

function csrf(): string {
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("masaha_csrf="));
  return match ? match.slice("masaha_csrf=".length) : "";
}
