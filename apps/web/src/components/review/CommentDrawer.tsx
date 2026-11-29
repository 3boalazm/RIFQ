"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatDateTime } from "@masaha/i18n";
import type { ItemType, ReviewComment } from "@masaha/contracts";
import { api, requestProblem, type Problem } from "@/lib/api";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { RequestFailure } from "@/components/shell/ScreenState";
import { Card } from "@/components/ui/Fields";

export interface CommentTarget {
  attemptId: string;
  assessmentVersionId: string;
  itemType: ItemType;
  itemKey: string;
  title: string;
}

/**
 * Screen 6 — the comment side drawer. Shows the item key and the pinned version read-only, the
 * previous comments for that item, and the compose box. The version is **never** sent from here:
 * the server derives it from the attempt (AT-01 negative check).
 */
export function CommentDrawer({
  target,
  onClose,
  onSaved,
}: {
  target: CommentTarget;
  onClose: () => void;
  onSaved?: (comment: ReviewComment) => void;
}) {
  const [comments, setComments] = useState<ReviewComment[] | null>(null);
  const [body, setBody] = useState("");
  const [error, setError] = useState<Problem | null>(null);
  const [loadError, setLoadError] = useState<Problem | null>(null);
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const firstField = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    setComments(null);
    try {
      setComments(
        await api.review.comments.list({ attemptId: target.attemptId, itemKey: target.itemKey }),
      );
    } catch (cause) {
      setLoadError(requestProblem(cause));
    }
  }, [target]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = document.activeElement;
    element.showModal();
    firstField.current?.focus();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = await api.review.comments.create({
        attemptId: target.attemptId,
        itemType: target.itemType,
        itemKey: target.itemKey,
        body,
      });
      setBody("");
      setComments((current) => [...(current ?? []), saved]);
      onSaved?.(saved);
    } catch (cause) {
      const problem = requestProblem(cause);
      setError(problem.status === 422 ? { ...problem, title: t("comment.invalidKey") } : problem);
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="comment-drawer-title"
      className="fixed inset-y-0 start-auto end-0 m-0 h-dvh max-h-none w-full max-w-md overflow-y-auto bg-bg p-5 text-ink shadow-2 backdrop:bg-ink/30"
      data-testid="comment-drawer"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        // Native showModal makes the rest of the document inert. Wrap at the edges
        // so keyboard users don't cycle into browser chrome between drawer controls.
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            "button:not(:disabled), textarea:not(:disabled), a[href]",
          ),
        );
        const first = controls.at(0);
        const last = controls.at(-1);
        const edge = event.shiftKey ? first : last;
        if (document.activeElement === edge) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
    >
      <div className="flex min-h-full flex-col gap-4">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 id="comment-drawer-title" className="text-h3 font-semibold">
              {t("comment.side.title")}
            </h2>
            <p className="mt-1 text-small text-ink2">{target.title}</p>
          </div>
          <Button
            variant="text"
            className="min-h-[44px]"
            onClick={onClose}
            aria-label={t("common.close")}
          >
            {t("common.close")}
          </Button>
        </header>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-surface2 p-3 text-small">
          <dt className="text-ink3">{t("comment.itemKey")}</dt>
          <dd dir="ltr" data-testid="comment-item-key">
            {target.itemKey}
          </dd>
          <dt className="text-ink3">{t("comment.version")}</dt>
          <dd dir="ltr" data-testid="comment-version">
            {target.assessmentVersionId}
          </dd>
        </dl>

        <section aria-live="polite">
          <h3 className="text-small font-semibold text-ink">{t("comment.existing")}</h3>
          {loadError ? (
            <RequestFailure problem={loadError} onRetry={() => void load()} />
          ) : comments === null ? (
            <p className="mt-2 text-small text-ink2">{t("common.loading")}</p>
          ) : comments.length === 0 ? (
            <p className="mt-2 text-small text-ink3">{t("comment.none")}</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2" data-testid="comment-list">
              {comments.map((comment) => (
                <li key={comment.commentId}>
                  <Card className="p-3">
                    <p className="text-body text-ink">{comment.body}</p>
                    <p className="mt-1 text-caption text-ink3">
                      {t("comment.createdAt")}: {formatDateTime(comment.createdAt, "ar")}
                    </p>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>

        <form className="mt-auto flex flex-col gap-2" onSubmit={submit}>
          <label htmlFor="comment-body" className="text-small font-medium text-ink">
            {t("comment.body")}
          </label>
          <textarea
            id="comment-body"
            ref={firstField}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            required
            minLength={1}
            maxLength={4000}
            rows={4}
            className="rounded-md border border-line bg-surface2 p-3 text-body text-ink"
            data-testid="comment-body"
            aria-invalid={error ? true : undefined}
          />
          {error ? <RequestFailure problem={error} /> : null}
          <Button
            type="submit"
            disabled={comments === null || saving || body.trim().length === 0}
            data-testid="comment-submit"
          >
            {saving ? t("common.loading") : t("comment.submit")}
          </Button>
          <p className="text-caption text-ink3">{t("comment.saved")}</p>
        </form>
      </div>
    </dialog>
  );
}
