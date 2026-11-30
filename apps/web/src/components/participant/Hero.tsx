import { t } from "@/lib/copy";

/**
 * The participant home hero (D58, Aisha reference): a calm landscape with no people, drawn from the
 * tokens so it follows light, dark and OLED. Static and fixed in height, so it never shifts the
 * gate below it while that loads.
 */
export function Hero() {
  return (
    <section
      aria-labelledby="participant-hero-title"
      className="relative mx-auto h-[168px] w-full max-w-reading overflow-hidden rounded-xl"
      style={{
        background: "linear-gradient(180deg, var(--effect-glow), var(--color-surface-2) 78%)",
      }}
    >
      <span
        aria-hidden="true"
        className="orb-accent absolute top-[76px] h-12 w-12 rounded-pill"
        style={{ insetInlineEnd: "14%" }}
      />
      <svg
        aria-hidden="true"
        viewBox="0 0 640 168"
        preserveAspectRatio="none"
        className="absolute inset-0 h-full w-full"
      >
        <path
          d="M0 120 L110 70 L190 100 L300 48 L420 104 L520 66 L640 92 L640 168 L0 168 Z"
          fill="var(--color-primary-soft)"
        />
        <path
          d="M0 146 L140 116 L260 144 L400 112 L640 140 L640 168 L0 168 Z"
          fill="var(--color-primary)"
        />
      </svg>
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
