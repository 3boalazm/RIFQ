"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Me } from "@masaha/contracts";
import { hasPermission } from "@masaha/contracts";
import { ReviewBanner } from "./ReviewBanner";
import { ThemeSwitch } from "./ThemeSwitch";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";

/**
 * Reviewer shell (design-guidelines §6): a floating pill top bar, the persistent review banner
 * underneath it. Navigation only renders what the account may actually do — permissions are never
 * implied by a role, so the invites link appears solely for `invite.manage`.
 */
export function AppShell({ me, children }: { me: Me | null; children: React.ReactNode }) {
  const pathname = usePathname();
  const nav = [
    { href: "/cases", label: t("nav.home") },
    { href: "/comments", label: t("nav.comments") },
    ...(hasPermission(me, "content.approve") || hasPermission(me, "content.publish")
      ? [{ href: "/admin/versions", label: "إصدارات التقييم" }]
      : []),
    ...(hasPermission(me, "content.approve")
      ? [{ href: "/admin/comments", label: "تعليقات المراجعين" }]
      : []),
    ...(hasPermission(me, "invite.manage") ? [{ href: "/invites", label: t("nav.invites") }] : []),
  ];

  return (
    <div className="mx-auto flex min-h-dvh max-w-content flex-col gap-4 px-4 py-4 sm:px-6">
      <header className="glass flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2 shadow-1 sm:rounded-pill">
        <Link
          href="/cases"
          className="flex min-h-[44px] items-center gap-2 font-display text-h3 font-bold text-ink"
        >
          <span aria-hidden="true" className="orb-primary inline-block h-7 w-7 rounded-pill" />
          {t("app.title")}
        </Link>
        <nav aria-label={t("nav.home")} className="flex flex-wrap items-center gap-1">
          {nav.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex min-h-[44px] items-center rounded-pill px-4 text-small font-medium ${
                  active ? "bg-primarySoft text-primary" : "text-ink2 hover:bg-surface2"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="flex items-center gap-2">
          <ThemeSwitch />
          {me ? (
            <Button
              variant="secondary"
              className="min-h-[44px] px-4 text-small"
              onClick={async () => {
                await fetch("/api/auth/logout", {
                  method: "POST",
                  headers: { "x-masaha-csrf": csrf() },
                });
                window.location.assign("/login");
              }}
            >
              {t("nav.logout")}
            </Button>
          ) : (
            <Link
              href="/login"
              className="rounded-pill px-4 py-2 text-small font-medium text-primary"
            >
              {t("login.title")}
            </Link>
          )}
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
