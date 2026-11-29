"use client";

import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { formatNumber } from "@masaha/i18n";
import {
  hasPermission,
  type CaseResult,
  type MatchedRule,
  type ReviewTarget,
  type ReviewTargets,
} from "@masaha/contracts";
import type { PlanItem, PlanPhaseResult as PlanPhase } from "@masaha/assessment";
import { AppShell } from "@/components/shell/AppShell";
import { RequestFailure, ScreenGate } from "@/components/shell/ScreenState";
import { ExperimentalBadge, Card, Loading, ProblemNotice } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import { ReviewTargetGroups } from "@/components/review/ReviewTargetGroups";
import { RecommendationCard } from "@/components/review/RecommendationCard";
import { CommentDrawer, type CommentTarget } from "@/components/review/CommentDrawer";
import { api, requestProblem, type Problem } from "@/lib/api";
import { DIMENSION_LABELS, DISTRESS_LABELS, IMPACT_AXES, SEVERITY_AXES } from "@/lib/profile-labels";
import { useSession } from "@/lib/session";

/**
 * Screen 5 — the case result. Layout follows design-guidelines §6: two columns on desktop
 * (profile on the inline-start side, recommendations on the other), one column on mobile.
 *
 * In REFERRAL_ACTIVE the referral card replaces the self-guided plan entirely for participants;
 * reviewers additionally see the full «التطابق الخام» list in its own labelled section.
 */
export default function CaseResultPage() {
  const params = useParams<{ caseId: string }>();
  const search = useSearchParams();
  const caseId = params?.caseId ?? "";
  const attemptId = search?.get("attempt") ?? "";
  const session = useSession();
  const { result, error, retry } = useAttemptResult(session.status === "ready" ? attemptId : "");
  const matchedRules = result?.matchedRules ?? [];
  const [target, setTarget] = useState<CommentTarget | null>(null);
  const [savedItem, setSavedItem] = useState<string | null>(null);
  const canComment = session.status === "ready" && hasPermission(session.me, "review.comment");
  const pinnedVersion = result?.assessmentVersionId;
  const review = usePinnedReviewTargets(canComment ? attemptId : "", pinnedVersion);

  const openComment = (entry: ReviewTarget) => {
    if (!review.data) return;
    setTarget({
      attemptId: review.data.attemptId,
      assessmentVersionId: review.data.assessmentVersionId,
      itemType: entry.itemType,
      itemKey: entry.itemKey,
      title: entry.label,
    });
  };

  return (
    <AppShell me={session.status === "ready" ? session.me : null}>
      <ScreenGate state={session} error={error} onRetry={retry}>
        {!attemptId ? (
          <ProblemNotice title={t("state.error.title")} detail={t("result.attempt")} />
        ) : !result ? (
          <Loading label={t("result.loading")} />
        ) : (
          <>
            <header className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-h1 font-bold">{t("result.title")}</h1>
                <p className="mt-1 text-small text-ink3">
                  {t("result.pinnedVersion")}: <span dir="ltr">{result.assessmentVersionId}</span>
                  {" · "}
                  {t("result.stage")}:{" "}
                  {t("result.stageLabel").replace("{stage}", formatNumber(result.stage, "ar"))}
                </p>
              </div>
              <ExperimentalBadge label={t("result.approval.experimental")} />
            </header>

            <div
              className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]"
              data-testid="result-grid"
            >
              <div className="flex flex-col gap-4">
                <ProfileCard result={result} caseId={caseId} />
              </div>

              <div className="flex flex-col gap-4">
                {result.pathwayState === "REFERRAL_ACTIVE" ? (
                  <ReferralCard result={result} />
                ) : (
                  <PlanCard result={result} />
                )}

                <section aria-labelledby="recommendations-heading" className="flex flex-col gap-3">
                  <h2 id="recommendations-heading" className="text-h2 font-semibold">
                    {t("result.recommendations")}
                  </h2>
                  {savedItem ? (
                    <p className="text-small text-success" role="status">
                      {t("comment.saved")} ({savedItem})
                    </p>
                  ) : null}
                  {matchedRules.length === 0 ? (
                    <p className="text-body text-ink2">{t("result.plan.empty")}</p>
                  ) : (
                    matchedRules.map((rule: MatchedRule) => {
                      const entry = review.data?.targets.find(
                        (target) =>
                          target.group === "rules" && target.itemKey === `rule:${rule.ruleId}`,
                      );
                      return (
                        <RecommendationCard
                          key={rule.ruleId}
                          rule={rule}
                          assessmentVersionId={result.assessmentVersionId}
                          onComment={entry ? () => openComment(entry) : undefined}
                        />
                      );
                    })
                  )}
                </section>

                {result.rawMatchedRules ? <RawMatchedSection result={result} /> : null}
              </div>
            </div>

            {canComment ? (
              review.problem ? (
                <RequestFailure problem={review.problem} onRetry={review.retry} />
              ) : review.data ? (
                <ReviewTargetGroups
                  key={attemptId}
                  targets={review.data.targets}
                  onComment={openComment}
                />
              ) : (
                <Loading label={t("review.targets.loading")} />
              )
            ) : null}

            {review.data && target?.attemptId === attemptId ? (
              <CommentDrawer
                key={target.itemKey}
                target={target}
                onClose={() => setTarget(null)}
                onSaved={(comment) => setSavedItem(comment.itemKey)}
              />
            ) : null}
          </>
        )}
      </ScreenGate>
    </AppShell>
  );
}

function useAttemptResult(attemptId: string) {
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<{
    attemptId: string;
    revision: number;
    result?: CaseResult;
    error?: Problem;
  }>();

  useEffect(() => {
    if (!attemptId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api.review.result(attemptId, signal).then(
      (result) => {
        if (signal.aborted) return;
        if (result.attemptId !== attemptId) {
          setRead({ attemptId, revision, error: requestProblem(null) });
          return;
        }
        setRead({ attemptId, revision, result });
      },
      (error: unknown) => {
        if (!signal.aborted) setRead({ attemptId, revision, error: requestProblem(error) });
      },
    );
    return () => controller.abort();
  }, [attemptId, revision]);

  const current = read?.attemptId === attemptId && read.revision === revision ? read : undefined;
  return {
    ...current,
    retry: () => setRevision((value) => value + 1),
  };
}

function usePinnedReviewTargets(attemptId: string, versionId: string | undefined) {
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<{
    attemptId: string;
    versionId: string;
    data?: ReviewTargets;
    problem?: Problem;
  }>();

  useEffect(() => {
    if (!attemptId || !versionId) return;
    let cancelled = false;
    void api.review.targets(attemptId).then(
      (data) => {
        if (cancelled) return;
        if (data.attemptId !== attemptId || data.assessmentVersionId !== versionId) {
          setRead({ attemptId, versionId, problem: requestProblem(null) });
          return;
        }
        setRead({ attemptId, versionId, data });
      },
      (error: unknown) => {
        if (!cancelled) setRead({ attemptId, versionId, problem: requestProblem(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attemptId, versionId, revision]);

  const current = read?.attemptId === attemptId && read.versionId === versionId ? read : undefined;
  return {
    ...current,
    retry: () => {
      setRead(undefined);
      setRevision((value) => value + 1);
    },
  };
}

function ProfileCard({ result, caseId }: { result: CaseResult; caseId: string }) {
  const scores = result.scores ?? {};
  const distressSource = result.distressSource ?? "none";
  const dimensions = SEVERITY_AXES;
  const impact = IMPACT_AXES;
  return (
    <Card>
      <h2 className="text-h2 font-semibold">{t("result.stage")}</h2>
      <p className="mt-1 text-body text-ink2">
        {DISTRESS_LABELS[distressSource] ?? distressSource}
      </p>
      <p className="mt-3 text-caption text-ink3" dir="ltr">
        {caseId}
      </p>

      <h3 className="mt-6 text-h3 font-semibold">{t("result.severity")}</h3>
      <ScoreList
        items={dimensions.map((key) => ({
          key,
          label: DIMENSION_LABELS[key] ?? key,
          value: scores[key] ?? 0,
        }))}
        total={{ label: t("result.score.total"), value: scores.total ?? 0 }}
      />

      <h3 className="mt-6 text-h3 font-semibold">{t("result.impact")}</h3>
      <ScoreList
        items={impact.map((key) => ({
          key,
          label: DIMENSION_LABELS[key] ?? key,
          value: scores[`impact.${key}`] ?? 0,
        }))}
        total={{ label: t("result.score.impactTotal"), value: scores.impTotal ?? 0 }}
      />

      <h3 className="mt-6 text-h3 font-semibold">{t("result.ladder")}</h3>
      <p className="mt-1 text-body text-ink2">
        {result.ladder === undefined ? "—" : formatNumber(result.ladder, "ar")}
      </p>
    </Card>
  );
}

function ScoreList({
  items,
  total,
}: {
  items: { key: string; label: string; value: number }[];
  total: { label: string; value: number };
}) {
  return (
    <ul className="mt-2 flex flex-col gap-1 text-small">
      {items.map((item) => (
        <li key={item.key} className="flex items-center justify-between gap-3">
          <span className="text-ink2">{item.label}</span>
          <span className="numeric text-ink">{formatNumber(item.value, "ar")}</span>
        </li>
      ))}
      <li className="mt-1 flex items-center justify-between gap-3 border-t border-line pt-2 font-semibold">
        <span>{total.label}</span>
        <span className="numeric">{formatNumber(total.value, "ar")}</span>
      </li>
    </ul>
  );
}

function PlanCard({ result }: { result: CaseResult }) {
  const plan = result.plan ?? [];
  return (
    <Card data-testid="plan-card">
      <h2 className="text-h2 font-semibold">{t("result.plan.title")}</h2>
      {plan.length === 0 ? (
        <p className="mt-2 text-body text-ink2">{t("result.plan.empty")}</p>
      ) : (
        <ol className="mt-3 flex flex-col gap-4">
          {plan.map((phase: PlanPhase) => (
            <li key={phase.phase}>
              <h3 className="text-h3 font-semibold text-ink">
                {t("result.plan.forStage").replace("{stage}", formatNumber(phase.phase, "ar"))} ·{" "}
                {phase.title}
              </h3>
              <ul className="mt-2 flex flex-col gap-2">
                {phase.items.map((item: PlanItem, index: number) => (
                  <li
                    key={`${phase.phase}-${index}`}
                    data-testid="plan-item"
                    className="rounded-md bg-surface2 p-3 text-body text-ink2"
                  >
                    {item.text}
                    <span className="ms-2 text-caption text-ink3" dir="ltr">
                      [{item.source}]
                    </span>{" "}
                    <ExperimentalBadge label={t("common.experimental")} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function ReferralCard({ result }: { result: CaseResult }) {
  const referral = result.referral;
  return (
    <Card className={referral?.urgent ? "border-danger/50" : undefined} data-testid="referral-card">
      <h2 className="text-h2 font-semibold">{t("result.referral.title")}</h2>
      <p className="mt-2 max-w-reading text-body text-ink2">{t("result.referral.intro")}</p>
      {referral?.urgent ? (
        <p
          role="alert"
          className="mt-3 rounded-md border border-danger/50 bg-danger/10 p-3 text-body text-ink"
        >
          {t("result.referral.urgent")} <ExperimentalBadge label={t("common.experimental")} />
        </p>
      ) : null}
      <ul className="mt-3 flex flex-col gap-2">
        {(referral?.texts ?? []).map((text: string, index: number) => (
          <li key={index} className="rounded-md bg-surface2 p-3 text-body text-ink2">
            {text} <ExperimentalBadge label={t("common.experimental")} />
          </li>
        ))}
      </ul>
      <p className="mt-3 text-caption text-ink3">
        {t("result.referral.ruleIds")}:{" "}
        <span dir="ltr">{(referral?.ruleIds ?? []).join(", ")}</span>
      </p>
      <p className="mt-2 text-small text-ink3">{t("result.referral.selfGuidedHidden")}</p>
    </Card>
  );
}

function RawMatchedSection({ result }: { result: CaseResult }) {
  const raw = result.rawMatchedRules ?? [];
  return (
    <section
      aria-labelledby="raw-heading"
      className="rounded-lg border border-line bg-surface2 p-5"
    >
      <h2 id="raw-heading" className="text-h2 font-semibold">
        {t("result.rawMatched.title")}
      </h2>
      <p className="mt-1 text-small text-ink3">{t("result.rawMatched.intro")}</p>
      <p className="mt-1 text-caption text-ink3">{t("result.rawMatched.note")}</p>
      <ul className="mt-3 flex flex-col gap-2" data-testid="raw-matched-list">
        {raw.map((rule: MatchedRule) => (
          <li key={rule.ruleId} className="rounded-md bg-surface p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-body font-medium text-ink">
                <span dir="ltr" className="me-2 text-caption text-ink3">
                  {rule.ruleId}
                </span>
                {rule.title}
              </p>
              <ExperimentalBadge label={t("common.experimental")} />
              {rule.activatesReferral ? (
                <span className="rounded-pill bg-danger/10 px-2 py-1 text-caption text-danger">
                  {t("result.referral.title")}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-small text-ink2">{rule.reason.condition}</p>
            <code dir="ltr" className="mt-1 block break-words text-caption text-ink3">
              {rule.reason.logic}
            </code>
          </li>
        ))}
      </ul>
    </section>
  );
}
