import { useEffect, useState } from "react";
import { View } from "react-native";
import type { CaseResult } from "@masaha/contracts";
import {
  loadTargets,
  type ReviewTarget,
  type ReviewTargets as Targets,
} from "@/lib/comment-targets";
import { t } from "@/lib/copy";
import { CommentEditor } from "./CommentEditor";
import { Body, Button, Caption, Card, Heading, Loading, ProblemNotice } from "./kit";

const groups = [
  "items",
  "thresholds",
  "stages",
  "rules",
] as const satisfies readonly ReviewTarget["group"][];
// Literal keys only (scripts/ci/check-i18n.mjs): every group has its own title.
const GROUP_TITLE = {
  items: () => t("mobile.targets.items"),
  thresholds: () => t("mobile.targets.thresholds"),
  stages: () => t("mobile.targets.stages"),
  rules: () => t("mobile.targets.rules"),
} satisfies Record<(typeof groups)[number], () => string>;

export function ReviewTargets({ result }: { result: CaseResult }) {
  const [targets, setTargets] = useState<Targets>();
  const [selected, setSelected] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let current = true;
    void loadTargets(result)
      .then((response) => {
        if (current) setTargets(response);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [result, retry]);

  if (failed)
    return (
      <ProblemNotice
        title={t("state.error.title")}
        onRetry={() => {
          setFailed(false);
          setRetry(retry + 1);
        }}
      />
    );
  if (!targets) return <Loading />;

  return (
    <Card>
      <Heading level={2}>{t("mobile.targets.title")}</Heading>
      <Caption>{t("common.experimental")}</Caption>
      {groups.map((group) => (
        <View key={group} testID={`targets-${group}`}>
          <Heading level={3}>{GROUP_TITLE[group]()}</Heading>
          {targets.targets
            .filter((target) => target.group === group)
            .map((target) => (
              <Card key={target.itemKey}>
                <Body>{target.label}</Body>
                {target.text && target.text !== target.label ? <Body>{target.text}</Body> : null}
                <Caption>{t("common.experimental")}</Caption>
                <Button
                  label={t("comment.add")}
                  variant="secondary"
                  onPress={() =>
                    setSelected(selected === target.itemKey ? undefined : target.itemKey)
                  }
                />
                {selected === target.itemKey ? (
                  <CommentEditor result={result} target={target} />
                ) : null}
              </Card>
            ))}
        </View>
      ))}
    </Card>
  );
}
