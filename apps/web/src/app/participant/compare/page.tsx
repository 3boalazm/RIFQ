"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatNumber } from "@masaha/i18n";
import type { Me, ParticipantResult, Problem } from "@masaha/contracts";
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
import { Card, EmptyState, ExperimentalBadge, Loading } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import { requestProblem } from "@/lib/api";
import { consentsPath, participantApi, participantHalt } from "@/lib/participant";
import { useParticipantSession } from "@/lib/participant-session";

/**
 * Screen 4 of the participant flow — two attempts side by side (ARENA-005b).
 *
 * Both profiles come from the server (contract 0.8.0-draft, D36): the attempt list gives the ids of
 * the submitted attempts, and `GET /assessment/attempts/{attemptId}/result` returns each one shaped
 * exactly like the current result. Nothing clinical is kept in the browser — no `localStorage`, no
 * `sessionStorage`, no IndexedDB — so signing in as another account on the same tab shows that
 * account's attempts and nothing of the first one's.
 *
 * That endpoint follows the LIVE pathway state, so once a referral is active every earlier attempt
 * answers with the referral variant. A comparison of a self-guided profile against a referral is not
 * a comparison of like with like, so the screen says so instead of drawing two columns.
 */
export default function ParticipantComparePage() {
  return (
    <ParticipantSurface>
      <CompareGate />
    </ParticipantSurface>
  );
}

function CompareGate() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <CompareScreen me={me} />}</ParticipantGate>;
}

type Halt = "unavailable" | "staff" | "under18" | null;

interface Comparison {
  previous: ParticipantResult;
  latest: ParticipantResult;
}

function CompareScreen({ me }: { me: Me }) {
  const router = useRouter();
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [referral, setReferral] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [halt, setHalt] = useState<Halt>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    setProblem(null);
    setReferral(false);
    try {
      const attempts = await participantApi.attempts();
      const submitted = attempts.filter((attempt) => attempt.status === "submitted");
      const latest = submitted[0];
      const earlier = latest?.previousAttemptId
        ? submitted.find((attempt) => attempt.attemptId === latest.previousAttemptId)
        : submitted[1];
      if (!latest || !earlier) {
        setComparison(null);
        return;
      }
      const [latestResult, earlierResult] = await Promise.all([
        participantApi.attemptResult(latest.attemptId),
        participantApi.attemptResult(earlier.attemptId),
      ]);
      if (
        latestResult.pathwayState === "REFERRAL_ACTIVE" ||
        earlierResult.pathwayState === "REFERRAL_ACTIVE"
      ) {
        setReferral(true);
        setComparison(null);
        return;
      }
      setComparison({ previous: earlierResult, latest: latestResult });
    } catch (cause) {
      const reported = requestProblem(cause);
      const next = participantHalt(reported);
      // The staff refusal is the server's first answer after the surface check, so it is decided
      // before the consent redirect (D36 review, #22 finding): a staff account is not sent to a
      // notice it cannot accept.
      if (next === "unavailable" || next === "staff" || next === "under18") {
        setHalt(next);
        return;
      }
      if (next === "consent") {
        router.replace(consentsPath("/participant/compare"));
        return;
      }
      if (reported.status === 403 && reported.code === "EMAIL_VERIFICATION_REQUIRED") {
        router.replace("/participant/register");
        return;
      }
      // 404 (not the caller's own / unknown) and 409 ATTEMPT_NOT_SUBMITTED both mean "no second
      // profile to show", not an error the participant could act on.
      if (reported.status === 404 || reported.code === "ATTEMPT_NOT_SUBMITTED") {
        setComparison(null);
        return;
      }
      setProblem(reported);
    } finally {
      setLoaded(true);
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  if (halt === "unavailable") return <SurfaceUnavailable />;
  if (halt === "staff") return <StaffAccount />;
  if (halt === "under18") return <Under18Stop />;

  return (
    <ParticipantShell me={me}>
      <PageHeader
        title={t("participant.compare.title")}
        intro={t("participant.compare.intro")}
        image="/images/library-peak.webp"
        experimental={false}
      />

      {problem ? (
        <Card className="mx-auto max-w-reading">
          <h2 className="text-h2 font-semibold">{t("state.error.title")}</h2>
          <p className="mt-2 text-body text-ink2">{t("common.error.generic")}</p>
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          </div>
        </Card>
      ) : !loaded ? (
        <Loading label={t("common.loading")} />
      ) : referral ? (
        <EmptyState
          title={t("participant.compare.referral.title")}
          body={t("participant.compare.referral.body")}
          action={
            <Link
              href="/participant/result"
              className="inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
            >
              {t("participant.nav.result")}
            </Link>
          }
        />
      ) : !comparison ? (
        <EmptyState
          title={t("participant.compare.none.title")}
          body={t("participant.compare.none.body")}
          action={
            <Link
              href="/participant/result"
              className="inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
            >
              {t("participant.nav.result")}
            </Link>
          }
        />
      ) : (
        <div className="flex flex-col gap-4" data-testid="participant-compare">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
            <AttemptColumn
              result={comparison.previous}
              label={t("participant.compare.previous")}
              slot="previous"
            />
            <AttemptColumn
              result={comparison.latest}
              label={t("participant.compare.latest")}
              slot="latest"
              baseline={comparison.previous}
            />
          </div>
          <RulesDiff previous={comparison.previous} latest={comparison.latest} />
        </div>
      )}
    </ParticipantShell>
  );
}

/**
 * One attempt's numbers. Every title — the stage name, the distress source, the dimensions — is the
 * server's (`labels`, D36); the client adds only the two totals' wording, which it also reads from
 * the contract's own keys rather than naming a dimension itself.
 */
function AttemptColumn({
  result,
  label,
  slot,
  baseline,
}: {
  result: ParticipantResult;
  label: string;
  slot: "previous" | "latest";
  /** The earlier attempt: the latest column shows each score's change from it. */
  baseline?: ParticipantResult;
}) {
  if (result.pathwayState !== "SELF_GUIDED") return null;
  const scores = result.scores ?? {};
  const latest = slot === "latest";
  // The change is plain arithmetic on the two attempts' own numbers: no colour, no verdict.
  const before = baseline?.pathwayState === "SELF_GUIDED" ? (baseline.scores ?? {}) : null;
  const figures: { key: string; label: string; value: string; delta?: number }[] = [
    {
      key: "distressSource",
      label: t("result.distressSource"),
      value: result.labels.distressSource ?? "—",
    },
    ...Object.entries(result.labels.scores ?? {}).map(([key, title]) => ({
      key,
      label: title,
      value: formatNumber(scores[key] ?? 0, "ar"),
      ...(before && key in before ? { delta: (scores[key] ?? 0) - (before[key] ?? 0) } : {}),
    })),
  ];

  return (
    <Card data-testid={`participant-compare-${slot}`} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-h2 font-bold">{label}</h2>
        <ExperimentalBadge label={t("common.experimental")} />
      </div>

      {/* The stage as the column's lead, lit on the latest attempt; the ladder in the dotted face. */}
      <div
        className={`flex items-end justify-between gap-3 rounded-lg p-4 ${
          latest ? "bg-primary text-onPrimary" : "bg-surface2 text-ink"
        }`}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-caption opacity-80">{t("result.stage")}</span>
          <span className="font-display text-h3 font-bold">{result.labels.stage}</span>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="text-caption opacity-80">{t("result.ladder")}</span>
          <span className="font-dots text-h1 font-black leading-none numeric">
            {formatNumber(result.ladder ?? 0, "ar")}
          </span>
        </div>
      </div>

      <dl className="flex flex-col text-small">
        {figures.map((figure) => (
          <div
            key={figure.key}
            className="flex items-center justify-between gap-3 border-b border-line py-2 last:border-b-0"
          >
            <dt className="text-ink2">{figure.label}</dt>
            <dd className="numeric flex items-center gap-2 font-semibold text-ink">
              {figure.delta ? (
                <span
                  dir="ltr"
                  className="rounded-pill bg-surface2 px-2 py-0.5 text-caption font-medium text-ink2"
                  title={t("participant.compare.delta")}
                  data-testid="compare-delta"
                >
                  <span className="sr-only">{t("participant.compare.delta")} </span>
                  {figure.delta > 0 ? "+" : "−"}
                  {formatNumber(Math.abs(figure.delta), "ar")}
                </span>
              ) : null}
              {figure.value}
            </dd>
          </div>
        ))}
      </dl>

      <p className="text-caption text-ink3">
        {t("participant.compare.attempt")}: <span dir="ltr">{result.attemptId}</span>
        <br />
        {t("result.pinnedVersion")}: <span dir="ltr">{result.assessmentVersionId}</span>
      </p>
    </Card>
  );
}

/** Which recommendations appeared, which stopped: the rules of each result, by id. */
function RulesDiff({
  previous,
  latest,
}: {
  previous: ParticipantResult;
  latest: ParticipantResult;
}) {
  const before = new Map((previous.matchedRules ?? []).map((rule) => [rule.ruleId, rule]));
  const after = new Map((latest.matchedRules ?? []).map((rule) => [rule.ruleId, rule]));
  const added = [...after.values()].filter((rule) => !before.has(rule.ruleId));
  const removed = [...before.values()].filter((rule) => !after.has(rule.ruleId));

  return (
    <Card data-testid="participant-compare-rules">
      <h2 className="font-display text-h2 font-bold">{t("participant.compare.change")}</h2>
      {added.length === 0 && removed.length === 0 ? (
        <p className="mt-2 text-body text-ink2">{t("participant.compare.unchanged")}</p>
      ) : null}
      {added.length > 0 ? (
        <>
          <h3 className="mt-3 text-h3 font-semibold">{t("participant.compare.added")}</h3>
          <ul className="mt-2 flex flex-col gap-2">
            {added.map((rule) => (
              <li
                key={rule.ruleId}
                className="flex flex-wrap items-center gap-2 rounded-md border-s-4 border-primary bg-surface2 p-3 text-body text-ink2"
              >
                <span dir="ltr" className="text-caption text-ink3">
                  {rule.ruleId}
                </span>
                <span>{rule.title}</span>
                <ExperimentalBadge label={t("common.experimental")} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {removed.length > 0 ? (
        <>
          <h3 className="mt-3 text-h3 font-semibold">{t("participant.compare.removed")}</h3>
          <ul className="mt-2 flex flex-col gap-2">
            {removed.map((rule) => (
              <li
                key={rule.ruleId}
                className="flex flex-wrap items-center gap-2 rounded-md border-s-4 border-line bg-surface2 p-3 text-body text-ink2"
              >
                <span dir="ltr" className="text-caption text-ink3">
                  {rule.ruleId}
                </span>
                <span>{rule.title}</span>
                <ExperimentalBadge label={t("common.experimental")} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Card>
  );
}
