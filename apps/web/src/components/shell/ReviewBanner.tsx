/**
 * Persistent review banner (design-guidelines §6, ARENA-003 screen 4).
 * Non-dismissable: it states the build is mock data and unapproved experimental content.
 */
import { t } from "@/lib/copy";

export function ReviewBanner() {
  return (
    <div
      role="status"
      data-testid="review-banner"
      className="sticky top-0 z-10 flex items-center justify-center gap-2 rounded-pill border border-warning/40 bg-[color-mix(in_srgb,var(--color-warning)_10%,var(--color-bg))] px-4 py-2 text-center text-caption font-medium text-warning"
    >
      {t("review.banner")}
    </div>
  );
}
