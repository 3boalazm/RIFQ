import type { ReviewTarget } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { Card, ExperimentalBadge } from "@/components/ui/Fields";
import { CommentButton } from "./CommentButton";

const GROUPS = ["items", "thresholds", "stages", "rules"] as const;
// Literal keys only (scripts/ci/check-i18n.mjs): every group has its own title.
const GROUP_TITLE = {
  items: () => t("review.targets.items"),
  thresholds: () => t("review.targets.thresholds"),
  stages: () => t("review.targets.stages"),
  rules: () => t("review.targets.rules"),
} satisfies Record<(typeof GROUPS)[number], () => string>;

export function ReviewTargetGroups({
  targets,
  onComment,
}: {
  targets: ReviewTarget[];
  onComment: (target: ReviewTarget) => void;
}) {
  return (
    <Card aria-labelledby="review-targets-title" data-testid="review-targets">
      <h2 id="review-targets-title" className="text-h2 font-semibold">
        {t("review.targets.title")}
      </h2>
      <div className="mt-4 flex flex-col gap-3">
        {GROUPS.map((group) => {
          const entries = targets.filter((target) => target.group === group);
          return (
            <details
              key={group}
              className="rounded-md border border-line"
              data-testid={`review-targets-${group}`}
            >
              <summary className="min-h-[44px] cursor-pointer p-3 text-body font-semibold">
                {GROUP_TITLE[group]()}
              </summary>
              {entries.length === 0 ? (
                <p className="px-3 pb-3 text-small text-ink2">{t("review.targets.empty")}</p>
              ) : (
                <ul className="flex flex-col gap-2 p-3 pt-0">
                  {entries.map((entry) => (
                    <li
                      key={entry.itemKey}
                      data-testid={entry.itemKey}
                      className="flex flex-col gap-2 rounded-md bg-surface2 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 break-words text-body font-semibold">
                          <bdi>{entry.label}</bdi>
                        </p>
                        <ExperimentalBadge label={t("common.experimental")} />
                      </div>
                      <p className="break-words text-caption text-ink3">
                        <bdi dir="ltr">{entry.itemKey}</bdi>
                      </p>
                      {entry.text !== undefined ? (
                        <p
                          dir="auto"
                          className="whitespace-pre-wrap break-words text-body text-ink2"
                        >
                          {entry.text}
                        </p>
                      ) : null}
                      <div>
                        <CommentButton
                          label={`${t("comment.add")} · ${entry.itemKey}`}
                          caption={t("comment.add")}
                          onClick={() => onComment(entry)}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </details>
          );
        })}
      </div>
    </Card>
  );
}
