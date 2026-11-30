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
      className="relative mx-auto h-[180px] w-full max-w-reading overflow-hidden rounded-xl bg-surface2"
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
        className="absolute top-6 font-display text-h2 font-bold text-ink"
        style={{ insetInlineStart: "1.5rem" }}
      >
        {t("participant.hero.title")}
      </h2>
    </section>
  );
}
