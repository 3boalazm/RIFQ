"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { AssessmentAttemptDetail, Me, Problem } from "@masaha/contracts";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { DailyArticleCard } from "@/components/participant/DailyArticleCard";
import { Hero } from "@/components/participant/Hero";
import { HomeDashboard } from "@/components/participant/HomeDashboard";
import { ReminderBanner } from "@/components/participant/ReminderBanner";
import {
  ParticipantGate,
  ParticipantSurface,
  StaffAccount,
  SurfaceUnavailable,
  Under18Stop,
} from "@/components/participant/ParticipantStates";
import { Button } from "@/components/ui/Button";
import { Card, Loading } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import { requestProblem } from "@/lib/api";
import {
  consentsPath,
  inProgressAttempt,
  participantApi,
  participantHalt,
  type ParticipantAudience,
} from "@/lib/participant";
import { useParticipantSession } from "@/lib/participant-session";

/**
 * Screen 1 of the participant flow — the age and sex gate (ARENA-005b).
 *
 * The gate is the server's: `GET /assessment/audience` returns the two questions, every choice and
 * its label, and the under-18 choice, verbatim from the version a start made now would pin (D34,
 * contract 0.8.0-draft). Nothing here types a question, a label or a code.
 *
 * The start sends that `assessmentVersionId` back with the choices. If a version was published after
 * the gate was drawn the server answers 409 `AUDIENCE_STALE` and stored nothing, so this screen
 * re-reads the audience, clears the choices and asks the participant to confirm again — it never
 * resubmits on its own. An under-18 answer is still refused first, with 403 `UNDER_18`, and ends the
 * flow with nothing stored (AGENTS §7).
 */
export default function ParticipantStartPage() {
  return (
    <ParticipantSurface>
      <ParticipantStart />
    </ParticipantSurface>
  );
}

type Halt = "unavailable" | "staff" | "under18" | null;

function ParticipantStart() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <StartScreen me={me} />}</ParticipantGate>;
}

function StartScreen({ me }: { me: Me }) {
  const router = useRouter();
  const [attempts, setAttempts] = useState<AssessmentAttemptDetail[] | null>(null);
  const [audience, setAudience] = useState<ParticipantAudience | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [halt, setHalt] = useState<Halt>(null);
  const [ageBand, setAgeBand] = useState<string | null>(null);
  const [sex, setSex] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Set when a publish made the gate stale: the participant confirms the new choices again. */
  const [stale, setStale] = useState(false);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      const [gate, mine] = await Promise.all([
        participantApi.audience(),
        participantApi.attempts(),
      ]);
      setAudience(gate);
      setAttempts(mine);
    } catch (cause) {
      const next = participantHalt(requestProblem(cause));
      if (next === "unavailable" || next === "staff" || next === "under18") setHalt(next);
      else if (next === "consent") router.replace(consentsPath("/participant"));
      else setProblem(requestProblem(cause));
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  const start = async () => {
    if (busy || !audience || !ageBand) return;
    setBusy(true);
    setProblem(null);
    setStale(false);
    try {
      // The under-18 answer goes to the server too: it is the server that refuses and stores
      // nothing. The sex is sent because the body requires it, and it is never recorded for a
      // refused start. The version is the one the gate above was drawn from (D36).
      const attempt = await participantApi.start({
        assessmentVersionId: audience.assessmentVersionId,
        ageBand,
        sex: sex ?? audience.sex[0]?.value ?? "",
      });
      router.push(`/participant/attempt/${encodeURIComponent(attempt.attemptId)}`);
    } catch (cause) {
      const reported = requestProblem(cause);
      const next = participantHalt(reported);
      if (next === "audience") {
        // Nothing was stored (contract: "409 AUDIENCE_STALE and nothing is written"). Re-draw the
        // gate from the version published now and let the participant confirm; never resubmit.
        setAgeBand(null);
        setSex(null);
        setStale(true);
        await load();
      } else if (next === "under18" || next === "unavailable" || next === "staff") setHalt(next);
      else if (next === "consent") router.replace(consentsPath("/participant"));
      else setProblem(reported);
      setBusy(false);
    }
  };

  if (halt === "unavailable") return <SurfaceUnavailable />;
  if (halt === "staff") return <StaffAccount />;
  if (halt === "under18") return <Under18Stop />;
  if (problem) {
    return (
      <ParticipantShell me={me}>
        <Card className="mx-auto max-w-reading">
          <h1 className="text-h2 font-semibold">{t("state.error.title")}</h1>
          <p className="mt-2 text-body text-ink2">{t("common.error.generic")}</p>
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          </div>
        </Card>
      </ParticipantShell>
    );
  }

  const unfinished = attempts ? inProgressAttempt(attempts) : undefined;
  const under18 = audience?.under18.value ?? null;
  const ready = ageBand !== null && (sex !== null || ageBand === under18);

  const resume = unfinished ? (
    <Card className="mx-auto w-full max-w-reading" data-testid="participant-resume">
      <h1 className="text-h2 font-semibold">{t("participant.resume.title")}</h1>
      <p className="mt-2 text-body text-ink2">{t("participant.resume.body")}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button
          onClick={() =>
            router.push(`/participant/attempt/${encodeURIComponent(unfinished.attemptId)}`)
          }
        >
          {t("participant.resume.action")}
        </Button>
        <Link
          href="/participant/result"
          className="inline-flex min-h-[48px] items-center rounded-pill border border-line px-6 font-semibold text-ink"
        >
          {t("participant.nav.result")}
        </Link>
      </div>
    </Card>
  ) : null;

  // A registered participant with a result lands on the home dashboard; the reassessment
  // starts from the result screen. Everyone else gets the gate.
  if (
    attempts &&
    audience &&
    me.emailVerified &&
    !stale &&
    attempts.some((a) => a.status === "submitted")
  ) {
    return (
      <ParticipantShell me={me}>
        <HomeDashboard me={me}>{resume}</HomeDashboard>
      </ParticipantShell>
    );
  }

  return (
    <ParticipantShell me={me}>
      {attempts === null || audience === null ? (
        <Loading label={t("common.loading")} />
      ) : (
        // Desktop: the scene beside the gate, so the first screen is one composed view, not a
        // narrow column; phones keep the stacked order.
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-6">
          <Hero />
          <div className="flex flex-col gap-4">
            {resume}

            <Card className="w-full">
              <h1 className="font-display text-h1 font-bold">{t("participant.gate.title")}</h1>

              {stale ? (
                <p role="status" className="mt-3 rounded-md bg-surface2 p-3 text-small text-ink2">
                  {t("participant.gate.stale")}
                </p>
              ) : null}

              {/* Both questions, every choice and every label are the server's (contract 0.8.0-draft). */}
              <fieldset className="mt-6 flex flex-col gap-2">
                <legend className="text-small font-medium text-ink">{audience.ageQuestion}</legend>
                <div className="flex flex-wrap gap-2">
                  {[...audience.ageBands, audience.under18].map((choice) => (
                    <label
                      key={choice.value}
                      className={`inline-flex min-h-[44px] cursor-pointer items-center rounded-pill border px-4 text-small font-medium ${
                        ageBand === choice.value
                          ? "border-primary bg-primarySoft text-primary"
                          : "border-line bg-surface2 text-ink2"
                      }`}
                    >
                      <input
                        type="radio"
                        name="ageBand"
                        className="sr-only"
                        value={choice.value}
                        checked={ageBand === choice.value}
                        onChange={() => setAgeBand(choice.value)}
                        data-testid={`gate-age-${choice.value}`}
                      />
                      {choice.label}
                    </label>
                  ))}
                </div>
              </fieldset>

              <fieldset className="mt-5 flex flex-col gap-2">
                <legend className="text-small font-medium text-ink">{audience.sexQuestion}</legend>
                <div className="flex flex-wrap gap-2">
                  {audience.sex.map((choice) => (
                    <label
                      key={choice.value}
                      className={`inline-flex min-h-[44px] cursor-pointer items-center rounded-pill border px-4 text-small font-medium ${
                        sex === choice.value
                          ? "border-primary bg-primarySoft text-primary"
                          : "border-line bg-surface2 text-ink2"
                      }`}
                    >
                      <input
                        type="radio"
                        name="sex"
                        className="sr-only"
                        value={choice.value}
                        checked={sex === choice.value}
                        onChange={() => setSex(choice.value)}
                        data-testid={`gate-sex-${choice.value}`}
                      />
                      {choice.label}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Button
                  onClick={() => void start()}
                  disabled={!ready || busy}
                  data-testid="gate-start"
                  aria-describedby={ready ? undefined : "gate-choose"}
                >
                  {busy ? t("common.loading") : t("participant.gate.start")}
                </Button>
                {ready ? null : (
                  <p id="gate-choose" className="text-small text-ink3">
                    {t("participant.gate.choose")}
                  </p>
                )}
              </div>
            </Card>
            {/* ARENA-010: the reminders due now, under the main card. It is a line or two when
              something is due and nothing at all otherwise, so the gate above never moves. */}
            <ReminderBanner me={me} />
            {/* Below the main card: it loads on its own, so placing it first would shift the gate
              while the participant is choosing (seen as a flaky e2e on #39). */}
            <DailyArticleCard me={me} />
          </div>
        </div>
      )}
    </ParticipantShell>
  );
}
