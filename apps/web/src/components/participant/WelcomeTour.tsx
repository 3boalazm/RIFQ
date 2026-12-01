"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { t } from "@/lib/copy";

/** A device-level interface preference, like the theme: it says nothing about the participant. */
const SEEN_KEY = "rifq.tour.seen";

/**
 * Three cards the first time a participant reaches the home (D58): where to log the day, where the
 * emergency tools are, and the plan and summary. Inline, not a dialog: it never blocks the screen,
 * and «تخطَّ» or the last «ابدأ» puts it away for good on this device.
 */
export function WelcomeTour() {
  const [step, setStep] = useState<number | null>(null);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(SEEN_KEY) !== "1") setStep(0);
    } catch {
      // No storage (private mode): skip the tour rather than show it on every visit.
    }
  }, []);

  if (step === null) return null;
  const cards = [
    { title: t("tour.1.title"), body: t("tour.1.body"), orb: "orb-primary" },
    { title: t("tour.2.title"), body: t("tour.2.body"), orb: "orb-accent" },
    { title: t("tour.3.title"), body: t("tour.3.body"), orb: "orb-primary" },
  ];
  const card = cards[step]!;
  const close = () => {
    try {
      window.localStorage.setItem(SEEN_KEY, "1");
    } catch {
      // Nothing to remember it with; it is put away for this visit only.
    }
    setStep(null);
  };

  return (
    <section
      aria-label={t("tour.title")}
      className="glass flex flex-col gap-4 rounded-xl p-5 shadow-1 sm:flex-row sm:items-center"
      data-testid="welcome-tour"
    >
      <span aria-hidden="true" className={`${card.orb} h-12 w-12 shrink-0 rounded-pill`} />
      <div className="flex min-w-0 flex-1 flex-col gap-1" aria-live="polite">
        <h2 className="font-display text-h3 font-bold text-ink">{card.title}</h2>
        <p className="text-small text-ink2">{card.body}</p>
        <span aria-hidden="true" className="mt-2 flex items-center gap-1.5">
          {cards.map((_, index) => (
            <span
              key={index}
              className={`h-2 rounded-pill ${index === step ? "w-6 bg-primary" : "w-2 bg-line"}`}
            />
          ))}
        </span>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {step < cards.length - 1 ? (
          <>
            <Button onClick={() => setStep(step + 1)}>{t("tour.next")}</Button>
            <Button variant="secondary" onClick={close}>
              {t("tour.skip")}
            </Button>
          </>
        ) : (
          <Button onClick={close}>{t("tour.done")}</Button>
        )}
      </div>
    </section>
  );
}
