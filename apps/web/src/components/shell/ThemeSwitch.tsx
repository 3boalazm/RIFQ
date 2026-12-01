"use client";

import { useEffect, useState } from "react";
import { THEMES, THEME_STORAGE_KEY, type Theme } from "@masaha/ui-tokens";

/**
 * Light / dark / OLED (design-guidelines §2). Device-local only — no analytics, no server call.
 * The choice is an explicit `data-theme` attribute so OLED can differ from dark.
 */
export function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY) as Theme | null;
    const initial: Theme = stored && THEMES.includes(stored) ? stored : "light";
    setTheme(initial);
    document.documentElement.dataset.theme = initial;
  }, []);

  const choose = (next: Theme) => {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  };

  const labels: Record<Theme, string> = { light: "فاتح", dark: "داكن", oled: "OLED" };

  return (
    <div
      role="group"
      aria-label="المظهر"
      className="flex items-center gap-1 rounded-pill border border-line bg-surface2 p-1"
    >
      {THEMES.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={theme === option}
          onClick={() => choose(option)}
          className={`min-h-[36px] rounded-pill px-1.5 text-caption font-medium sm:min-h-[44px] sm:px-3 ${
            theme === option ? "bg-primary text-onPrimary" : "text-ink2"
          }`}
        >
          {labels[option]}
        </button>
      ))}
    </div>
  );
}
