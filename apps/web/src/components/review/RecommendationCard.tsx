"use client";

import type { MatchedRule } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { ExperimentalBadge } from "@/components/ui/Fields";
import { WhyPanel } from "./WhyPanel";
import { CommentButton } from "./CommentButton";

/**
 * One recommendation with its «why» panel and a comment affordance (ARENA-003 screens 5 + 6).
 * There is deliberately no approve control: a reviewer holds `review.comment` only.
 */
export function RecommendationCard({
  rule,
  assessmentVersionId,
  onComment,
}: {
  rule: MatchedRule;
  /**
   * The version the attempt is pinned to — the id a comment on this card is recorded against.
   * It used to be `attemptId.slice(0, 12)`, which a reviewer would reasonably read as the pinned
   * version; AT-01's `result-grid` assertion caught it (review finding 2).
   */
  assessmentVersionId: string;
  onComment?: (rule: MatchedRule) => void;
}) {
  return (
    <article
      className="rounded-lg border border-line bg-surface p-5 shadow-1"
      data-testid={`rule-${rule.ruleId}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-caption text-ink3" dir="ltr">
            {rule.ruleId}
          </p>
          <h3 className="mt-1 text-h3 font-semibold text-ink">{rule.title}</h3>
        </div>
        <div className="flex items-center gap-2">
          <ExperimentalBadge label={t("common.experimental")} />
          {onComment ? (
            <CommentButton
              label={`${t("comment.add")} · ${rule.ruleId}`}
              onClick={() => onComment(rule)}
            />
          ) : null}
        </div>
      </header>
      <p className="mt-3 max-w-reading text-body text-ink2">{rule.advice}</p>
      <WhyPanel rule={rule} id={rule.ruleId} />
      <footer className="mt-3 flex flex-wrap items-center gap-2 text-caption text-ink3">
        <span>{t("result.pinnedVersion")}</span>
        <span className="rounded-pill bg-surface2 px-2 py-0" dir="ltr">
          {assessmentVersionId}
        </span>
      </footer>
    </article>
  );
}
