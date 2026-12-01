"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatNumber } from "@masaha/i18n";
import type { Me, MatchedRule, ParticipantResult, PlanPhase, Problem } from "@masaha/contracts";
import { PageHeader } from "@/components/participant/PageHeader";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import {
  ParticipantGate,
  ParticipantSurface,
  StaffAccount,
  SurfaceUnavailable,
  Under18Stop,
} from "@/components/participant/ParticipantStates";
import { Button } from "@/components/ui/Button";
import { Card, EmptyState, ExperimentalBadge, FillBar, Loading } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import { requestProblem } from "@/lib/api";
import { consentsPath, participantApi, participantHalt } from "@/lib/participant";
import { useParticipantSession } from "@/lib/participant-session";

/**
 * Screen 3 of the participant flow — the case profile (ARENA-005b).
 *
 * Every clinical string on this screen comes from `ParticipantResult`, i.e. from the attempt's
 * pinned version through the engine: the stage name, the distress source and every dimension title
 * arrive in `labels` (contract 0.8.0-draft, D36), and the plan phase titles, plan items, rule
 * titles, advice and referral texts come with the result itself. The screen types no clinical copy
 * of its own — not even a label for a score the server did not name.
 *
 * In REFERRAL_ACTIVE the contract sends no plan, no stage, no scores and no labels: the referral
 * replaces the self-guided plan completely, and the screen does not pretend otherwise
 * (design-guidelines §7, data-model §5).
 */
export default function ParticipantResultPage() {
  return (
    <ParticipantSurface>
      <ResultGate />
    </ParticipantSurface>
  );
}

function ResultGate() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <ResultScreen me={me} />}</ParticipantGate>;
}

type Halt = "unavailable" | "staff" | "under18" | null;

function ResultScreen({ me }: { me: Me }) {
  const router = useRouter();
  const [result, setResult] = useState<ParticipantResult | null>(null);
  const [none, setNone] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [halt, setHalt] = useState<Halt>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setProblem(null);
    setNone(false);
    try {
      setResult(await participantApi.result());
    } catch (cause) {
      const reported = requestProblem(cause);
      const next = participantHalt(reported);
      if (next === "consent") {
        router.replace(consentsPath("/participant/result"));
        return;
      }
      if (reported.status === 403 && reported.code === "EMAIL_VERIFICATION_REQUIRED") {
        router.replace("/participant/register");
        return;
      }
      if (next === "unavailable" || next === "staff" || next === "under18") {
        setHalt(next);
        return;
      }
      if (reported.status === 404) {
        setNone(true);
        return;
      }
      setProblem(reported);
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * A reassessment is a new attempt pinned to the version published now. Nothing about the previous
   * result is kept in the browser: the comparison screen reads both attempts back from the API
   * (`GET /assessment/attempts/{attemptId}/result`, D36).
   */
  const reassess = async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const attempt = await participantApi.reassess();
      router.push(`/participant/attempt/${encodeURIComponent(attempt.attemptId)}`);
    } catch (cause) {
      const reported = requestProblem(cause);
      const next = participantHalt(reported);
      if (next === "consent") router.replace(consentsPath("/participant/result"));
      else if (next === "unavailable" || next === "staff" || next === "under18") setHalt(next);
      else if (reported.status === 409 && reported.code === "REASSESSMENT_TOO_EARLY")
        setNotice(t("participant.reassess.tooEarly"));
      else setProblem(reported);
      setBusy(false);
    }
  };

  if (halt === "unavailable") return <SurfaceUnavailable />;
  if (halt === "staff") return <StaffAccount />;
  if (halt === "under18") return <Under18Stop />;

  return (
    <ParticipantShell me={me}>
      {problem ? (
        <Card className="mx-auto max-w-reading">
          <h1 className="text-h2 font-semibold">{t("state.error.title")}</h1>
          <p className="mt-2 text-body text-ink2">{t("common.error.generic")}</p>
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          </div>
        </Card>
      ) : none ? (
        <EmptyState
          title={t("participant.result.title")}
          body={t("participant.resume.body")}
          action={
            <Link
              href="/participant"
              className="inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
            >
              {t("participant.gate.start")}
            </Link>
          }
        />
      ) : !result ? (
        <Loading label={t("common.loading")} />
      ) : (
        <div className="flex flex-col gap-4">
          <PageHeader
            title={t("participant.result.title")}
            image="/images/hero-dawn.webp"
            badge={t("result.approval.experimental")}
          >
            <p className="text-small text-ink3">
              {t("result.pinnedVersion")}: <span dir="ltr">{result.assessmentVersionId}</span>
            </p>
          </PageHeader>

          {notice ? (
            <p role="status" className="text-small text-ink2">
              {notice}
            </p>
          ) : null}

          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
            <div className="flex flex-col gap-4">
              {result.pathwayState === "REFERRAL_ACTIVE" ? (
                <ReferralCard result={result} />
              ) : (
                <ProfileCard result={result} />
              )}
            </div>
            <div className="flex flex-col gap-4">
              {result.pathwayState === "REFERRAL_ACTIVE" ? null : <PlanCard result={result} />}
              <WhySection rules={result.matchedRules ?? []} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface2 p-4">
            <Button onClick={() => void reassess()} disabled={busy} data-testid="reassess">
              {busy ? t("common.loading") : t("participant.reassess.action")}
            </Button>
            <Link
              href="/participant/compare"
              className="inline-flex min-h-[48px] items-center rounded-pill border border-line px-6 font-semibold text-ink"
            >
              {t("participant.nav.compare")}
            </Link>
          </div>
        </div>
      )}
    </ParticipantShell>
  );
}

/**
 * Stage, ladder, distress source and the profile's own numbers — every title from `labels`.
 *
 * The server names the stage, the distress source and each dimension or domain it scores; a score it
 * does not name is not given a title here (the totals and indices in `scores` carry no label and are
 * left out rather than labelled by the client).
 */
function ProfileCard({ result }: { result: ParticipantResult }) {
  if (result.pathwayState !== "SELF_GUIDED") return null;
  const scores = result.scores ?? {};
  const labels = result.labels;
  const named = Object.entries(labels.scores ?? {})
    .map(([key, title]) => ({ key, title, value: scores[key] ?? 0 }))
    .sort((left, right) => left.key.localeCompare(right.key));
  // Bars are relative to the largest named score: a visual cue only, the number is the value.
  const maxScore = Math.max(1, ...named.map((row) => row.value));

  return (
    <Card data-testid="participant-profile">
      <div className="-m-2 rounded-lg bg-primary p-5 text-onPrimary">
        <h2 className="text-small font-medium">{t("result.stage")}</h2>
        <p className="mt-1 font-display text-h2 font-bold" data-testid="participant-stage">
          {labels.stage}
        </p>
      </div>

      {labels.distressSource ? (
        <>
          <h3 className="mt-6 font-display text-h3 font-semibold">{t("result.distressSource")}</h3>
          <p className="mt-1 text-body text-ink2" data-testid="participant-distress">
            {labels.distressSource}
          </p>
        </>
      ) : null}

      <h3 className="mt-6 font-display text-h3 font-semibold">{t("result.ladder")}</h3>
      <p
        className="mt-2 font-dots text-display font-black leading-none text-primary numeric"
        data-testid="participant-ladder"
      >
        {result.ladder === undefined ? "—" : formatNumber(result.ladder, "ar")}
      </p>

      {named.length > 0 ? (
        <>
          <h3 className="mt-6 font-display text-h3 font-semibold">{t("result.scores")}</h3>
          <ul className="mt-3 flex flex-col gap-3 text-small" data-testid="participant-scores">
            {named.map((row) => (
              <li key={row.key} className="flex flex-col gap-1">
                <span className="flex items-center justify-between gap-3">
                  <span className="text-ink2">{row.title}</span>
                  <span className="numeric font-semibold text-ink">
                    {formatNumber(row.value, "ar")}
                  </span>
                </span>
                <FillBar percent={Math.round((row.value / maxScore) * 100)} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Card>
  );
}

/** «خطة التعافي»: phases and items from the pinned version, grouped as `planPhases` says. */
function PlanCard({ result }: { result: ParticipantResult }) {
  if (result.pathwayState !== "SELF_GUIDED") return null;
  // A phase the version leaves without items for this profile is not drawn as a bare heading.
  const plan: PlanPhase[] = (result.plan ?? []).filter((phase) => phase.items.length > 0);
  return (
    <Card data-testid="participant-plan">
      <h2 className="font-display text-h2 font-semibold">{t("result.plan.title")}</h2>
      {plan.length === 0 ? (
        <p className="mt-2 text-body text-ink2">{t("result.plan.empty")}</p>
      ) : (
        <ol className="mt-4 flex flex-col gap-5">
          {plan.map((phase) => (
            <li key={phase.phase}>
              <h3 className="inline-flex rounded-pill bg-primarySoft px-4 py-1 text-small font-semibold text-primary">
                {phase.title}
              </h3>
              {/* Aisha reference: a timeline, one hollow marker per item on a thin rule. */}
              <ul className="mt-3 flex flex-col border-s-2 border-line ps-5">
                {phase.items.map((item, index) => (
                  <li
                    key={`${phase.phase}-${index}`}
                    data-testid="plan-item"
                    className="relative pb-4 text-body text-ink2 last:pb-0"
                  >
                    <span
                      aria-hidden="true"
                      className="absolute -start-[1.85rem] top-1.5 h-4 w-4 rounded-pill border-2 border-primary bg-surface"
                    />
                    {item.text} <ExperimentalBadge label={t("common.experimental")} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {plan.length > 0 ? (
        <Link
          href="/participant/plan"
          className="mt-5 inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
          data-testid="open-plan"
        >
          {t("plan.open")}
        </Link>
      ) : null}
    </Card>
  );
}

/**
 * The referral screen.
 *
 * `referral.texts`, `referral.ruleIds` and the referral's own state are the server's words, shown
 * exactly as they arrive (design-guidelines §7). `urgent` is only visual prominence — a stronger
 * border and a status line — and never changes, adds or reorders a single word of the referral.
 */
function ReferralCard({ result }: { result: ParticipantResult }) {
  if (result.pathwayState !== "REFERRAL_ACTIVE") return null;
  const referral = result.referral;
  return (
    <Card
      className={referral.urgent ? "border-danger/50" : undefined}
      data-testid="participant-referral"
      data-urgent={referral.urgent ? "true" : "false"}
    >
      <h2 className="text-h2 font-semibold">{t("participant.result.referral.heading")}</h2>
      <p className="mt-2 max-w-reading text-body text-ink2">
        {t("participant.result.referral.planStopped")}
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {referral.texts.map((text, index) => (
          <li
            key={index}
            className={`rounded-md p-3 text-body text-ink2 ${
              referral.urgent ? "border border-danger/50 bg-danger/10" : "bg-surface2"
            }`}
          >
            {text} <ExperimentalBadge label={t("common.experimental")} />
          </li>
        ))}
      </ul>
      <p className="mt-3 text-caption text-ink3">
        {t("result.referral.ruleIds")}: <span dir="ltr">{referral.ruleIds.join(", ")}</span>
      </p>
    </Card>
  );
}

/** «لماذا هذه التوصيات»: the rule's own title, advice and readable condition (never the expression). */
function WhySection({ rules }: { rules: MatchedRule[] }) {
  if (rules.length === 0) return null;
  return (
    <section aria-labelledby="participant-why" className="flex flex-col gap-3">
      <h2 id="participant-why" className="text-h2 font-semibold">
        {t("participant.result.why")}
      </h2>
      {rules.map((rule) => (
        <article
          key={rule.ruleId}
          className="glass rounded-xl p-5 shadow-1"
          data-testid={`participant-rule-${rule.ruleId}`}
        >
          <header className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-caption text-ink3" dir="ltr">
                {rule.ruleId}
              </p>
              <h3 className="mt-1 text-h3 font-semibold text-ink">{rule.title}</h3>
            </div>
            <ExperimentalBadge label={t("common.experimental")} />
          </header>
          <p className="mt-3 max-w-reading text-body text-ink2">{rule.advice}</p>
          <p className="mt-2 text-small text-ink2">
            {t("result.condition")} {rule.reason.condition}
          </p>
        </article>
      ))}
    </section>
  );
}
