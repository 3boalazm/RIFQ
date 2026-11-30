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
      <header className="glass flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2 shadow-1 sm:rounded-pill">
        <Link
          href="/participant"
          className="flex items-center gap-2 font-display text-h3 font-bold text-ink"
        >
          <span aria-hidden="true" className="orb-primary inline-block h-7 w-7 rounded-pill" />
          {t("app.title")}
        </Link>
        <nav
          aria-label={t("participant.nav.start")}
          className="hidden flex-wrap items-center gap-1 sm:flex"
        >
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
      <main className="flex flex-1 flex-col gap-4 pb-28 sm:pb-10">{children}</main>
      <BottomBar verified={Boolean(me?.emailVerified)} pathname={pathname} />
    </div>
  );
}

/**
 * Phones only (D58, Aisha / Aivo references): a floating frosted pill with the main destinations
 * and the emergency tools as the lit orange orb in the middle — never red (design-guidelines §2).
 */
function BottomBar({ verified, pathname }: { verified: boolean; pathname: string }) {
  const item = (href: string, label: string, icon: React.ReactNode) => {
    const active =
      href === "/participant"
        ? pathname === "/participant"
        : pathname === href || pathname.startsWith(`${href}/`);
    return (
      <Link
        key={href}
        href={href}
        aria-current={active ? "page" : undefined}
        className={`flex min-w-[56px] flex-col items-center gap-1 text-caption ${
          active ? "font-semibold text-ink" : "text-ink2"
        }`}
      >
        {icon}
        {label}
      </Link>
    );
  };
  const svg = (d: string) => (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-[22px] w-[22px]"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
  return (
    <nav
      aria-label={t("participant.nav.bar")}
      data-testid="participant-bottom-bar"
      className="glass fixed inset-x-4 bottom-4 z-20 flex h-[68px] items-center justify-around rounded-pill shadow-2 sm:hidden"
    >
      {item("/participant", t("participant.nav.start"), svg("M4 11l8-7 8 7v9H4z"))}
      {verified
        ? item(
            "/participant/tracking",
            t("tracking.title"),
            svg("M4 19V9M10 19V5M16 19v-7M22 19H2"),
          )
        : null}
      <Link
        href="/participant/emergency"
        aria-label={t("emergency.nav")}
        aria-current={pathname.startsWith("/participant/emergency") ? "page" : undefined}
        className="orb-accent -mt-8 flex h-[60px] w-[60px] items-center justify-center rounded-pill text-onAccent shadow-2"
      >
        {svg(
          "M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1",
        )}
      </Link>
      {verified
        ? item(
            "/participant/library",
            t("participant.nav.library"),
            svg("M4 5h7a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H4zM20 5h-4a2 2 0 0 0-2 2"),
          )
        : null}
      {verified
        ? item("/participant/report", t("report.nav"), svg("M6 4h12v16H6zM9 9h6M9 13h6M9 17h3"))
        : null}
    </nav>
  );
}

function csrf(): string {
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("masaha_csrf="));
  return match ? match.slice("masaha_csrf=".length) : "";
}
