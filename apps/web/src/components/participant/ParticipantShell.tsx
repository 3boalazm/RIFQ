"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Me } from "@masaha/contracts";
import { QuickHideButton, useQuickHideShortcut } from "@/components/shell/QuickHide";
import { ReviewBanner } from "@/components/shell/ReviewBanner";
import { ThemeSwitch } from "@/components/shell/ThemeSwitch";
import { Button } from "@/components/ui/Button";
import { t } from "@/lib/copy";
import { clearDeviceReminder } from "@/lib/device-reminder";

/**
 * The participant shell (design-guidelines §6, D58): a slim frosted bar with the neutral logo and
 * the account controls, the review banner underneath, a rail on the start side from tablets up and a
 * floating bar on phones.
 *
 * It only carries participant destinations. Staff navigation (`AppShell`) has no link here and this
 * shell has no link to the reviewer screens, so the two surfaces cannot cross (addendum 2).
 */
export function ParticipantShell({ me, children }: { me: Me | null; children: React.ReactNode }) {
  const pathname = usePathname();
  useQuickHideShortcut();
  const verified = Boolean(me?.emailVerified);
  // Closed only once the account is known to be unconfirmed: while it loads (`me` is null) the
  // links stay real, so a click during loading never lands on the registration by mistake.
  const open = !me || verified;
  // The invitation to register stays out of the registration itself and out of the questionnaire,
  // where the only next step is the next question.
  const guestInvite =
    Boolean(me) &&
    !verified &&
    pathname !== "/participant/register" &&
    !pathname.startsWith("/participant/attempt/");
  // One navigation for every participant (D58): a signed-in participant who has not confirmed the
  // email yet sees the same destinations, the closed ones marked and leading to the registration,
  // so the product looks the same before and after it.
  const nav = [
    { href: "/participant", label: t("participant.nav.start"), icon: ICONS.home, open: true },
    {
      href: "/participant/tracking",
      label: t("tracking.title"),
      icon: ICONS.tracking,
      open,
    },
    {
      href: "/participant/result",
      label: t("participant.nav.result"),
      icon: ICONS.plan,
      open,
    },
    { href: "/participant/plan", label: t("result.plan.title"), icon: ICONS.checklist, open },
    {
      href: "/participant/exercises",
      label: t("participant.nav.exercises"),
      icon: ICONS.leaf,
      open,
    },
    {
      href: "/participant/library",
      label: t("participant.nav.library"),
      icon: ICONS.book,
      open,
    },
    {
      href: "/participant/compare",
      label: t("participant.nav.compare"),
      icon: ICONS.compare,
      open,
    },
    { href: "/participant/report", label: t("report.nav"), icon: ICONS.report, open },
  ];

  return (
    <div className="mx-auto flex min-h-dvh max-w-content flex-col gap-4 px-4 py-4 sm:px-6">
      <header className="glass flex flex-wrap items-center justify-between gap-2 rounded-xl py-2 pe-2 ps-3 shadow-1 sm:rounded-pill sm:ps-4">
        <Link
          href="/participant"
          className="flex min-h-[44px] items-center gap-2 font-display text-h3 font-bold text-ink sm:min-w-[44px]"
        >
          <span aria-hidden="true" className="orb-primary inline-block h-7 w-7 rounded-pill" />
          {/* Phones show the orb alone so the bar stays on one line; the name is still read out. */}
          <span className="sr-only sm:not-sr-only">{t("app.title")}</span>
        </Link>
        <div className="flex items-center gap-1 sm:gap-2">
          <QuickHideButton />
          <ThemeSwitch />
          {me ? (
            <Link
              href="/participant/privacy"
              aria-current={pathname === "/participant/privacy" ? "page" : undefined}
              className={`inline-flex min-h-[44px] w-10 items-center justify-center rounded-pill text-small font-medium sm:w-auto sm:px-3 ${
                pathname === "/participant/privacy"
                  ? "bg-primarySoft text-primary"
                  : "text-ink2 hover:bg-surface2"
              }`}
              data-testid="nav-privacy"
            >
              <span className="sr-only sm:not-sr-only">{t("privacy.nav")}</span>
              <span className="sm:hidden">
                {icon("M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9.5 12l2 2 3.5-4")}
              </span>
            </Link>
          ) : null}
          {me ? (
            <Button
              variant="secondary"
              className="min-h-[44px] w-11 !px-0 text-small sm:w-auto sm:!px-4"
              onClick={async () => {
                await clearDeviceReminder().catch(() => undefined);
                await fetch("/api/auth/logout", {
                  method: "POST",
                  headers: { "x-masaha-csrf": csrf() },
                });
                window.location.assign("/login");
              }}
            >
              <span className="sr-only sm:not-sr-only">{t("nav.logout")}</span>
              <span className="sm:hidden">{icon("M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10")}</span>
            </Button>
          ) : null}
        </div>
      </header>
      <ReviewBanner />
      <div className="flex flex-1 items-start gap-6">
        {/* Tablets and up: every destination in a rail on the start side, the emergency tools
            first as the lit orange pill (never red, design-guidelines §2). */}
        <aside className="sticky top-14 hidden w-56 shrink-0 md:block">
          <nav
            aria-label={t("participant.nav.bar")}
            className="glass flex flex-col gap-1 rounded-xl p-3 shadow-1"
          >
            <Link
              href="/participant/emergency"
              aria-current={pathname.startsWith("/participant/emergency") ? "page" : undefined}
              className="orb-accent mb-2 flex min-h-[48px] items-center gap-3 rounded-pill px-4 text-small font-semibold text-onAccent shadow-1"
            >
              {icon(ICONS.emergency)}
              {t("emergency.nav")}
            </Link>
            {nav.map((item) => {
              const active = item.open && isActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.open ? item.href : "/participant/register"}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-[44px] items-center gap-3 rounded-pill px-4 text-small ${
                    active
                      ? "bg-primarySoft font-semibold text-primary"
                      : item.open
                        ? "font-medium text-ink2 hover:bg-surface2"
                        : "font-medium text-ink3 hover:bg-surface2"
                  }`}
                >
                  {icon(item.icon)}
                  <span className="flex-1">{item.label}</span>
                  {item.open ? null : (
                    <>
                      {icon(ICONS.lock, "h-4 w-4")}
                      <span className="sr-only">{t("participant.nav.locked")}</span>
                    </>
                  )}
                </Link>
              );
            })}
          </nav>
          {guestInvite ? <GuestCard className="mt-3" /> : null}
        </aside>
        <main className="flex min-w-0 flex-1 flex-col gap-4 pb-28 md:pb-10">
          {children}
          {/* Phones have no rail: the same invitation closes the page instead. */}
          {guestInvite ? <GuestCard className="md:hidden" /> : null}
        </main>
      </div>
      <BottomBar verified={open} pathname={pathname} />
    </div>
  );
}

/** The invitation to confirm the email: what opens after it, and the way there. */
function GuestCard({ className = "" }: { className?: string }) {
  return (
    <div
      className={`flex flex-col gap-3 rounded-xl bg-primary p-4 text-onPrimary shadow-1 ${className}`}
    >
      <p className="font-display text-h3 font-bold leading-snug">{t("participant.guest.title")}</p>
      <p className="text-caption opacity-80">{t("participant.guest.body")}</p>
      <Link
        href="/participant/register"
        className="inline-flex min-h-[44px] items-center justify-center rounded-pill bg-onPrimary px-4 text-small font-semibold text-primary"
      >
        {t("tracking.verify.link")}
      </Link>
    </div>
  );
}

/** The start link is the entry screen only: every participant screen shares its prefix. */
function isActive(pathname: string, href: string): boolean {
  return href === "/participant"
    ? pathname === "/participant"
    : pathname === href || pathname.startsWith(`${href}/`);
}

/** Line icons (24px grid) shared by the rail, the bottom bar and the home shortcuts. */
export const ICONS = {
  home: "M4 11l8-7 8 7v9H4z",
  tracking: "M4 19V9M10 19V5M16 19v-7M22 19H2",
  plan: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  leaf: "M12 20c-4.5-1.5-7-5-7-11 4 0 7 2.5 7 6.5M12 20c4.5-1.5 7-5 7-11-4 0-7 2.5-7 6.5M12 20v-9",
  book: "M4 5h7a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H4zM20 5h-4a2 2 0 0 0-2 2v10a2 2 0 0 1 2-2h4z",
  compare: "M4 8h13l-3-3M20 16H7l3 3",
  report: "M6 4h12v16H6zM9 9h6M9 13h6M9 17h3",
  checklist:
    "M10 6h10M10 12h10M10 18h10M3.5 6l1.5 1.5L7.5 5M3.5 12l1.5 1.5L7.5 11M3.5 18l1.5 1.5L7.5 17",
  arrow: "M15 6l-6 6 6 6",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z",
  emergency:
    "M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1",
} as const;

export function icon(d: string, size = "h-[22px] w-[22px]") {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`${size} shrink-0`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}

/**
 * Phones only (D58, Aisha / Aivo references): a floating frosted pill with the main destinations
 * and the emergency tools as the lit orange orb in the middle — never red (design-guidelines §2).
 */
function BottomBar({ verified, pathname }: { verified: boolean; pathname: string }) {
  const item = (href: string, label: string, d: string) => {
    const active = isActive(pathname, href);
    return (
      <Link
        key={label}
        href={href}
        aria-current={active ? "page" : undefined}
        className={`flex min-w-[56px] flex-col items-center gap-1 text-caption ${
          active ? "font-semibold text-ink" : "text-ink2"
        }`}
      >
        {icon(d)}
        {label}
      </Link>
    );
  };
  return (
    <nav
      aria-label={t("participant.nav.bar")}
      data-testid="participant-bottom-bar"
      className="glass fixed inset-x-4 bottom-4 z-20 flex h-[68px] items-center justify-around rounded-pill shadow-2 md:hidden"
    >
      {item("/participant", t("participant.nav.start"), ICONS.home)}
      {item(
        verified ? "/participant/tracking" : "/participant/register",
        t("tracking.title"),
        ICONS.tracking,
      )}
      <Link
        href="/participant/emergency"
        aria-label={t("emergency.nav")}
        aria-current={pathname.startsWith("/participant/emergency") ? "page" : undefined}
        className="orb-accent -mt-8 flex h-[60px] w-[60px] items-center justify-center rounded-pill text-onAccent shadow-2"
      >
        {icon(ICONS.emergency)}
      </Link>
      {item(
        verified ? "/participant/library" : "/participant/register",
        t("participant.nav.library"),
        ICONS.book,
      )}
      {item(
        verified ? "/participant/report" : "/participant/register",
        t("report.nav"),
        ICONS.report,
      )}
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
