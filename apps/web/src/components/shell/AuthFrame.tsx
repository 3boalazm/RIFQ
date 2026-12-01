import Image from "next/image";
import Link from "next/link";
import { ReviewBanner } from "@/components/shell/ReviewBanner";
import { t } from "@/lib/copy";

/**
 * The frame of the account screens (sign-in, invitation), in the landing page's voice (D58): the
 * neutral orb logo back to the landing page, the form in a narrow column, and on wide screens the
 * dawn scene beside it with the product's one line. The scene is decoration only; everything a
 * screen reader needs is in the form column.
 */
export function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-content flex-col gap-4 px-4 py-4 sm:px-6">
      <ReviewBanner />
      <div className="grid flex-1 gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-8 py-2 lg:py-6">
          <Link
            href="/"
            className="flex min-h-[44px] items-center gap-2 self-start font-display text-h3 font-bold text-ink"
          >
            <span aria-hidden="true" className="orb-primary inline-block h-8 w-8 rounded-pill" />
            {t("app.title")}
          </Link>
          <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col justify-center gap-4">
            {children}
          </div>
        </div>
        <div
          aria-hidden="true"
          className="relative hidden min-h-[560px] overflow-hidden rounded-xl bg-surface2 lg:block"
        >
          <Image
            src="/images/hero-dawn.webp"
            alt=""
            fill
            priority
            unoptimized
            sizes="50vw"
            className="object-cover [[data-theme=dark]_&]:brightness-[.45] [[data-theme=oled]_&]:brightness-[.4]"
          />
          <div className="glass absolute inset-x-6 bottom-6 flex items-center gap-4 rounded-xl p-6 shadow-1">
            <span className="orb-primary inline-block h-12 w-12 shrink-0 rounded-pill" />
            <p className="font-display text-h2 font-bold leading-snug text-ink">
              {t("app.tagline")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
