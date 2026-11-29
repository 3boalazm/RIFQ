"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatDateTime } from "@masaha/i18n";
import type { ReviewComment } from "@masaha/contracts";
import { AppShell } from "@/components/shell/AppShell";
import { ScreenGate } from "@/components/shell/ScreenState";
import { Card, EmptyState, Loading } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import { api, requestProblem, type Problem } from "@/lib/api";
import { useSession } from "@/lib/session";

/** Screen 7 — «تعليقاتي»: only the reviewer's own comments (the API enforces it). */
export default function MyCommentsPage() {
  const session = useSession();
  const [comments, setComments] = useState<ReviewComment[] | null>(null);
  const [error, setError] = useState<Problem | null>(null);

  const load = useCallback(async () => {
    if (session.status !== "ready") return;
    setError(null);
    try {
      setComments(await api.review.comments.list());
    } catch (cause) {
      setError(requestProblem(cause));
    }
  }, [session.status]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AppShell me={session.status === "ready" ? session.me : null}>
      <h1 className="text-h1 font-bold">{t("comment.mine.title")}</h1>
      <p className="max-w-reading text-body text-ink2">{t("comment.mine.intro")}</p>

      <ScreenGate state={session} error={error} onRetry={() => void load()}>
        {comments === null ? (
          <Loading label={t("common.loading")} />
        ) : comments.length === 0 ? (
          <EmptyState
            title={t("comment.mine.empty")}
            body={t("comment.mine.intro")}
            action={
              <Link
                href="/cases"
                className="text-small text-primary underline-offset-4 hover:underline"
              >
                {t("nav.home")}
              </Link>
            }
          />
        ) : (
          <ul className="flex flex-col gap-3" data-testid="my-comments">
            {comments.map((comment) => (
              <li key={comment.commentId}>
                <Card>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-small font-medium text-primary" dir="ltr">
                      {comment.itemKey}
                    </p>
                    <p className="text-caption text-ink3">
                      {t("comment.createdAt")}: {formatDateTime(comment.createdAt, "ar")}
                    </p>
                  </div>
                  <p className="mt-2 max-w-reading whitespace-pre-line text-body text-ink">
                    {comment.body}
                  </p>
                  <p className="mt-2 text-caption text-ink3">
                    {t("comment.version")}: <span dir="ltr">{comment.assessmentVersionId}</span>
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </ScreenGate>
    </AppShell>
  );
}
