"use client";

import { useEffect } from "react";
import { t } from "@/lib/copy";

/**
 * Leaves at once for a neutral page. It replaces this screen in the history, so Back does not
 * reopen it; an earlier screen of the same visit is still behind Back, as in any browser.
 */
export function quickHide(): void {
  window.location.replace("/quiet");
}

/** Escape twice within a moment does the same from the keyboard. */
export function useQuickHideShortcut(): void {
  useEffect(() => {
    let last = 0;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const now = Date.now();
      if (now - last < 600) quickHide();
      last = now;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * «إخفاء سريع» (privacy, design-guidelines §11): one press swaps the screen for a blank page. The
 * session stays; nothing is deleted. An icon on phones (the bar has no room for a word), the icon
 * and its name from tablets up. It sits in the bar, never floating over the page.
 */
export function QuickHideButton() {
  return (
    <button
      type="button"
      onClick={quickHide}
      title={t("quickHide.hint")}
      data-testid="quick-hide"
      className="inline-flex min-h-[44px] w-10 items-center justify-center gap-2 rounded-pill text-small font-medium text-ink2 hover:bg-surface2 md:w-auto md:px-3"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="h-5 w-5 shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 3l18 18M10.6 6.2A9.5 9.5 0 0 1 12 6c5 0 8.5 4 9.5 6a13 13 0 0 1-3 3.8M6.5 7.6A13 13 0 0 0 2.5 12c1 2 4.5 6 9.5 6a9 9 0 0 0 3.3-.6M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      </svg>
      <span className="sr-only md:not-sr-only">{t("quickHide.label")}</span>
    </button>
  );
}
