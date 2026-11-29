import { useEffect, useState } from "react";
import { ApiError, type CaseResult, type ReviewComment } from "@masaha/contracts";
import { api } from "@/lib/api";
import { t } from "@/lib/copy";
import type { CommentTarget } from "@/lib/comment-targets";
import { Body, Button, Caption, Card, Field, Heading, Loading, ProblemNotice } from "./kit";

export function CommentEditor({ result, target }: { result: CaseResult; target: CommentTarget }) {
  const { attemptId, assessmentVersionId } = result;
  const { itemKey } = target;
  const [comments, setComments] = useState<ReviewComment[] | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const [listError, setListError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    void api.review.comments
      .list({ attemptId, itemKey })
      .then((items) => {
        if (active) setComments(items);
      })
      .catch(() => {
        if (active) setListError(true);
      });
    return () => {
      active = false;
    };
  }, [attemptId, itemKey, retry]);

  const submit = async () => {
    const trimmed = body.trim();
    if (busy || !trimmed || trimmed.length > 4000) return;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      const comment = await api.review.comments.create({
        itemKey,
        itemType: target.itemType,
        attemptId,
        body: trimmed,
      });
      setComments((items) => [...(items ?? []), comment]);
      setBody("");
      setSaved(true);
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 422
          ? t("comment.invalidKey")
          : t("common.error.generic"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <Heading level={3}>{t("comment.side.title")}</Heading>
      <Caption>
        {t("comment.itemKey")}: {itemKey}
      </Caption>
      <Caption>
        {t("comment.version")}: {assessmentVersionId}
      </Caption>
      <Heading level={3}>{t("comment.existing")}</Heading>
      {listError ? (
        <ProblemNotice
          title={t("common.error.generic")}
          onRetry={() => {
            setListError(false);
            setRetry(retry + 1);
          }}
        />
      ) : null}
      {!comments && !listError ? <Loading /> : null}
      {comments?.length === 0 ? <Body>{t("comment.none")}</Body> : null}
      {comments?.map((comment) => <Body key={comment.commentId}>{comment.body}</Body>)}
      <Field
        label={t("comment.body")}
        testID="comment-body"
        multiline
        maxLength={4000}
        value={body}
        onChangeText={setBody}
      />
      <Button
        label={t("comment.submit")}
        testID="comment-submit"
        disabled={busy || !comments || !body.trim()}
        onPress={() => void submit()}
      />
      {saved ? <Body>{t("comment.saved")}</Body> : null}
      {error ? <ProblemNotice title={error} /> : null}
    </Card>
  );
}
