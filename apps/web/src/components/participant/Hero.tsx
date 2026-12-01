import Image from "next/image";
import { t } from "@/lib/copy";

/**
 * The participant home hero (D58, Aisha reference): a calm landscape with no people. The image is
 * dimmed in the dark themes so the heading keeps its contrast. Fixed in height, so it never shifts
 * the gate below it while that loads.
 */
export function Hero() {
  return (
    <section
      aria-labelledby="participant-hero-title"
      className="relative h-[180px] w-full overflow-hidden rounded-xl bg-surface2 sm:h-[220px] lg:sticky lg:top-14 lg:h-[min(560px,calc(100dvh-10rem))]"
    >
      <Image
        src="/images/hero-dawn.webp"
        alt=""
        fill
        priority
        unoptimized
        sizes="(max-width: 768px) 100vw, 640px"
        className="object-cover [[data-theme=dark]_&]:brightness-[.45] [[data-theme=oled]_&]:brightness-[.4]"
      />
      <h2
        id="participant-hero-title"
        className="absolute start-6 top-6 font-display text-h2 font-bold text-ink"
      >
        {t("participant.hero.title")}
      </h2>
    </section>
  );
}
