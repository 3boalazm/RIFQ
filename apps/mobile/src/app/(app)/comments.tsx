import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import type { ReviewComment } from "@masaha/contracts";
import { api } from "@/lib/api";
import { useStore } from "@/lib/use-store";
import { t } from "@/lib/copy";
import {
  Body,
  Button,
  Caption,
  Card,
  Heading,
  Loading,
  ProblemNotice,
  ReviewBanner,
  Screen,
} from "@/components/kit";

export default function MyComments() {
  const router = useRouter();
  const { me } = useStore();
  const accountId = me?.accountId;
  const [comments, setComments] = useState<ReviewComment[] | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!accountId) return;
    let active = true;
    void api.review.comments
      .list()
      .then((items) => {
        if (active) setComments(items.filter((item) => item.authorId === accountId));
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [accountId, retry]);

  return (
    <Screen testID="my-comments">
      <ReviewBanner />
      <Heading>{t("comment.mine.title")}</Heading>
      {error ? (
        <ProblemNotice
          title={t("common.error.generic")}
          onRetry={() => {
            setError(false);
            setRetry(retry + 1);
          }}
        />
      ) : null}
      {!comments && !error ? <Loading /> : null}
      {comments?.length === 0 ? <Body>{t("comment.mine.empty")}</Body> : null}
      {comments?.map((comment) => (
        <Card key={comment.commentId}>
          <Body>{comment.body}</Body>
          <Caption>
            {t("comment.mine.item")}: {comment.itemKey}
          </Caption>
          <Caption>
            {t("comment.mine.version")}: {comment.assessmentVersionId}
          </Caption>
          <Caption>
            {t("comment.mine.attempt")}: {comment.attemptId}
          </Caption>
        </Card>
      ))}
      <Button label={t("mobile.tab.home")} onPress={() => router.replace("/home")} />
    </Screen>
  );
}
