import Image from "next/image";
import Link from "next/link";
import { ReviewBanner } from "@/components/shell/ReviewBanner";
import { t } from "@/lib/copy";
import { PARTICIPANT_SURFACE_ENABLED } from "@/lib/participant-flag";

/**
 * The landing page (D58): what RIFQ is, how it works and how it keeps things private — the intro
 * from the «البداية» screen of the design canvas at the top. Neutral wording only (nothing names
 * the topic) and no diagnosis or treatment claim (AGENTS §11, D13). A build without the participant
 * surface (the review image) offers only the sign-in, never a way into the participant screens.
 */
export default function Landing() {
  // Literal keys only (scripts/ci/check-i18n.mjs resolves every one against the Arabic catalog).
  const scenes = [
    {
      key: "emergency",
      src: "/images/emergency-orb.webp",
      orb: true,
      title: t("landing.features.emergency.title"),
      body: t("landing.features.emergency.body"),
    },
    {
      key: "library",
      src: "/images/library-peak.webp",
      orb: false,
      title: t("landing.features.library.title"),
      body: t("landing.features.library.body"),
    },
    {
      key: "insights",
      src: "/images/insights-blur.webp",
      orb: false,
      title: t("landing.features.insights.title"),
      body: t("landing.features.insights.body"),
    },
    {
      key: "exercises",
      src: "/images/breathing-still.webp",
      orb: false,
      title: t("landing.features.exercises.title"),
      body: t("landing.features.exercises.body"),
    },
  ];
  const steps = [
    { n: 1, title: t("landing.how.1.title"), body: t("landing.how.1.body") },
    { n: 2, title: t("landing.how.2.title"), body: t("landing.how.2.body") },
    { n: 3, title: t("landing.how.3.title"), body: t("landing.how.3.body") },
  ];
  const privacy = [
    t("landing.privacy.1"),
    t("landing.privacy.2"),
    t("landing.privacy.3"),
    t("landing.privacy.4"),
    t("landing.privacy.5"),
  ];

  return (
    <div className="mx-auto flex min-h-dvh max-w-content flex-col gap-6 px-4 py-4 sm:px-6">
      <header className="glass flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2 shadow-1 sm:rounded-pill">
        <span className="flex items-center gap-2 font-display text-h3 font-bold text-ink">
          <span aria-hidden="true" className="orb-primary inline-block h-7 w-7 rounded-pill" />
          {t("app.title")}
        </span>
        <nav aria-label={t("participant.nav.bar")} className="flex items-center gap-1">
          <a
            href="#how"
            className="hidden rounded-pill px-3 py-2 text-small font-medium text-ink2 hover:bg-surface2 sm:inline-block"
          >
            {t("landing.nav.how")}
          </a>
          <a
            href="#privacy"
            className="hidden rounded-pill px-3 py-2 text-small font-medium text-ink2 hover:bg-surface2 sm:inline-block"
          >
            {t("landing.nav.privacy")}
          </a>
          <Link
            href="/login"
            className="rounded-pill bg-ink px-4 py-2 text-small font-semibold text-bg hover:opacity-90"
          >
            {t("landing.nav.signIn")}
          </Link>
        </nav>
      </header>
      <ReviewBanner />

      <main className="flex flex-col gap-16 pb-10">
        {/* Intro (canvas «البداية»): headline and actions beside a calm landscape card. */}
        <section className="grid items-center gap-8 lg:grid-cols-2" aria-labelledby="landing-title">
          <div className="flex flex-col gap-5">
            <span className="self-start rounded-pill bg-primarySoft px-4 py-1 text-caption font-semibold text-primary">
              {t("landing.hero.kicker")}
            </span>
            <h1
              id="landing-title"
              className="text-h1 font-medium leading-tight text-ink sm:text-display"
            >
              {t("landing.hero.title1")}
              <br />
              <span className="font-bold">{t("landing.hero.title2")}</span>
            </h1>
            <p className="max-w-reading text-body-lg text-ink2">{t("landing.hero.body")}</p>
            <div className="flex flex-wrap gap-3">
              {PARTICIPANT_SURFACE_ENABLED ? (
                <>
                  <Link
                    href="/participant"
                    className="inline-flex min-h-[56px] items-center rounded-pill bg-primary px-8 text-body font-semibold text-onPrimary hover:bg-primaryHover"
                  >
                    {t("landing.hero.start")}
                  </Link>
                  <Link
                    href="/login"
                    className="glass inline-flex min-h-[56px] items-center rounded-pill px-8 text-body font-medium text-ink"
                  >
                    {t("landing.hero.signIn")}
                  </Link>
                </>
              ) : (
                <Link
                  href="/login"
                  className="inline-flex min-h-[56px] items-center rounded-pill bg-primary px-8 text-body font-semibold text-onPrimary hover:bg-primaryHover"
                >
                  {t("landing.hero.reviewers")}
                </Link>
              )}
            </div>
          </div>
          <div className="relative h-[340px] overflow-hidden rounded-xl bg-surface2 sm:h-[420px]">
            <Image
              src="/images/hero-dawn.webp"
              alt=""
              fill
              priority
              unoptimized
              sizes="(max-width: 1024px) 100vw, 600px"
              className="object-cover [[data-theme=dark]_&]:brightness-75"
            />
            <span
              className="glass absolute bottom-5 flex h-12 items-center gap-2 rounded-pill pe-4 ps-2"
              style={{ insetInlineStart: "1.25rem" }}
            >
              <span aria-hidden="true" className="orb-primary inline-block h-8 w-8 rounded-pill" />
              <span className="font-display text-h3 font-bold text-ink">{t("app.title")}</span>
            </span>
          </div>
        </section>

        {/* How it works: three steps, the numbers in the dotted face. */}
        <section
          id="how"
          aria-labelledby="landing-how"
          className="flex scroll-mt-24 flex-col gap-6"
        >
          <h2 id="landing-how" className="text-h1 font-bold text-ink">
            {t("landing.how.title")}
          </h2>
          <ol className="grid gap-4 md:grid-cols-3">
            {steps.map((step) => (
              <li key={step.n} className="rounded-xl bg-surface p-6 shadow-1">
                <span
                  aria-hidden="true"
                  className="font-dots text-display font-black leading-none text-primary"
                >
                  {step.n}
                </span>
                <h3 className="mt-4 text-h3 font-semibold text-ink">{step.title}</h3>
                <p className="mt-2 text-body text-ink2">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Features: a bento of the main tools, each with its scene. */}
        <section aria-labelledby="landing-features" className="flex flex-col gap-6">
          <h2 id="landing-features" className="text-h1 font-bold text-ink">
            {t("landing.features.title")}
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {scenes.map((scene) => (
              <li
                key={scene.key}
                className="flex flex-col gap-3 rounded-xl bg-surface p-4 shadow-1"
              >
                <div
                  aria-hidden="true"
                  className={`relative h-40 overflow-hidden ${scene.orb ? "" : "rounded-lg"}`}
                  style={
                    scene.orb
                      ? {
                          maskImage: "radial-gradient(circle, #000 50%, transparent 68%)",
                          WebkitMaskImage: "radial-gradient(circle, #000 50%, transparent 68%)",
                        }
                      : undefined
                  }
                >
                  <Image
                    src={scene.src}
                    alt=""
                    fill
                    unoptimized
                    sizes="(max-width: 640px) 100vw, 300px"
                    className={scene.orb ? "object-contain" : "object-cover"}
                  />
                </div>
                <h3 className="text-h3 font-semibold text-ink">{scene.title}</h3>
                <p className="text-small text-ink2">{scene.body}</p>
              </li>
            ))}
            <li className="flex flex-col justify-between gap-3 rounded-xl bg-accentFill p-6 text-onAccent sm:col-span-2 lg:col-span-4">
              <h3 className="text-h2 font-bold">{t("landing.features.report.title")}</h3>
              <p className="max-w-reading text-body">{t("landing.features.report.body")}</p>
            </li>
          </ul>
        </section>

        {/* Privacy: the forest card. */}
        <section
          id="privacy"
          aria-labelledby="landing-privacy"
          className="scroll-mt-24 rounded-xl bg-primary p-8 text-onPrimary"
        >
          <h2 id="landing-privacy" className="text-h1 font-bold">
            {t("landing.privacy.title")}
          </h2>
          <ul className="mt-6 grid gap-3 sm:grid-cols-2">
            {privacy.map((line) => (
              <li key={line} className="flex items-start gap-3 text-body">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="mt-1 h-5 w-5 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                >
                  <path d="M5 12l5 5 9-10" />
                </svg>
                {line}
              </li>
            ))}
          </ul>
        </section>

        {/* The honest note: what this is not. */}
        <section aria-labelledby="landing-note" className="glass rounded-xl p-6">
          <h2 id="landing-note" className="text-h3 font-semibold text-ink">
            {t("landing.note.title")}
          </h2>
          <p className="mt-2 max-w-reading text-body text-ink2">{t("landing.note.body")}</p>
        </section>

        <section className="flex flex-col items-center gap-5 text-center">
          <p className="font-display text-h1 font-bold text-ink">{t("landing.cta.title")}</p>
          <Link
            href={PARTICIPANT_SURFACE_ENABLED ? "/participant" : "/login"}
            className="inline-flex min-h-[56px] items-center rounded-pill bg-ink px-8 text-body font-semibold text-bg hover:opacity-90"
          >
            {PARTICIPANT_SURFACE_ENABLED ? t("landing.hero.start") : t("landing.hero.reviewers")}
          </Link>
        </section>
      </main>

      <footer className="border-t border-line py-6 text-center text-caption text-ink3">
        {t("landing.footer")}
      </footer>
    </div>
  );
}
