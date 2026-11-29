import { CommentEditor } from "@/components/CommentEditor";
import { ReviewTargets } from "@/components/ReviewTargets";
import { ruleTarget } from "@/lib/comment-targets";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import type { CaseResult, MatchedRule } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { useColors, type } from "@/lib/theme";
import { useStore } from "@/lib/use-store";
import {
  Body,
  Button,
  Caption,
  Card,
  EmptyState,
  Heading,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

/**
 * Result with reasons. Each recommendation shows **why** it fired: the readable condition, the
 * values that made it true, and the raw expression — folded, because it is for review, not for the
 * participant's reading (design-guidelines §7).
 *
 * In REFERRAL_ACTIVE there is no self-guided list at all: the referral replaces it, one-way.
 */
export default function ResultScreen() {
  const router = useRouter();
  const { me, result } = useStore();
  const [showTargets, setShowTargets] = useState(false);
  const canReview = Boolean(
    me?.roles.includes("reviewer") && me.permissions.includes("review.comment"),
  );

  if (!result) {
    return (
      <Screen testID="result-screen">
        <ReviewBanner />
        <EmptyState title={t("result.title")} body={t("result.plan.empty")} />
        <Button label={t("mobile.tab.home")} onPress={() => router.push("/home")} />
      </Screen>
    );
  }

  return (
    <Screen testID="result-screen">
      <ReviewBanner />
      <Heading>{t("result.title")}</Heading>
      <Caption>
        {t("result.stage")}: {String(result.stage)} · {result.assessmentVersionId}
      </Caption>

      {result.pathwayState === "REFERRAL_ACTIVE" && (
        <Card urgent={result.referral?.urgent === true}>
          <Heading level={2}>{t("result.referral.title")}</Heading>
          <Caption testID="referral-experimental">{t("common.experimental")}</Caption>
          {result.referral?.urgent === true ? (
            <Caption testID="referral-urgent">{t("mobile.referral.urgent")}</Caption>
          ) : null}
          {(result.referral?.texts ?? []).map((text, index) => (
            <Body key={index}>{text}</Body>
          ))}
          <Caption>{t("result.referral.selfGuidedHidden")}</Caption>
        </Card>
      )}
      {canReview && result.pathwayState === "SELF_GUIDED" && result.plan?.length ? (
        <View testID="plan">
          <Heading level={2}>{t("result.plan.title")}</Heading>
          {result.plan.map((phase) => (
            <Card key={phase.phase}>
              <Heading level={3}>{phase.title}</Heading>
              <Caption>{t("common.experimental")}</Caption>
              {phase.items.map((item, index) => (
                <Body key={`${item.source}:${index}`}>{item.text}</Body>
              ))}
            </Card>
          ))}
        </View>
      ) : null}
      {canReview && (result.pathwayState !== "REFERRAL_ACTIVE" || result.rawMatchedRules) ? (
        <View style={{ gap: 12 }}>
          <Heading level={2}>
            {result.pathwayState === "REFERRAL_ACTIVE"
              ? t("result.rawMatched.title")
              : t("mobile.result.recommendations")}
          </Heading>
          {result.pathwayState === "REFERRAL_ACTIVE" ? (
            <Caption>{t("common.experimental")}</Caption>
          ) : null}
          {(result.pathwayState === "REFERRAL_ACTIVE"
            ? result.rawMatchedRules
            : result.matchedRules
          )?.map((rule) => (
            <RuleCard key={`${result.attemptId}:${rule.ruleId}`} rule={rule} result={result} />
          ))}
        </View>
      ) : null}
      {canReview ? (
        <>
          <Button
            label={t("mobile.targets.title")}
            variant="secondary"
            testID="show-targets"
            onPress={() => setShowTargets(!showTargets)}
          />
          {showTargets ? <ReviewTargets key={result.attemptId} result={result} /> : null}
        </>
      ) : null}
      <Button
        label={t("nav.comments")}
        variant="secondary"
        onPress={() => router.push("/comments")}
      />
      <Button
        label={t("mobile.tab.home")}
        variant="secondary"
        onPress={() => router.replace("/home")}
      />
    </Screen>
  );
}

function RuleCard({ rule, result }: { rule: MatchedRule; result: CaseResult }) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const inputs = Object.entries(rule.reason.inputs ?? {});

  return (
    <Card>
      <Text style={[type.caption, styles.rtl, { color: colors.ink3 }]}>{rule.ruleId}</Text>
      <Text style={[type.h3, styles.rtl, { color: colors.ink }]}>{rule.title}</Text>
      <Body>{rule.advice}</Body>

      <Text style={[type.small, styles.rtl, { color: colors.ink2 }]}>{t("result.why")}</Text>
      <Text
        style={[type.body, styles.rtl, { color: colors.ink }]}
        testID={`why-condition-${rule.ruleId}`}
      >
        {rule.reason.condition}
      </Text>
      {inputs.length > 0 ? (
        <View
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
          testID={`why-inputs-${rule.ruleId}`}
        >
          {inputs.map(([key, value]) => (
            <Text
              key={key}
              style={[type.caption, { color: colors.primary }]}
              accessibilityLabel={`${key} = ${String(value)}`}
            >
              {key} = {String(value)}
            </Text>
          ))}
        </View>
      ) : null}

      <Button
        variant="secondary"
        label={t("result.detailsForReviewer")}
        testID={`why-toggle-${rule.ruleId}`}
        onPress={() => setOpen((current) => !current)}
      />
      {open ? (
        <Text
          style={[type.caption, { color: colors.ink3 }]}
          testID={`why-expression-${rule.ruleId}`}
        >
          {rule.reason.logic}
        </Text>
      ) : null}
      <Caption>{t("common.experimental")}</Caption>
      <Button
        variant="secondary"
        label={t("comment.add")}
        testID={`comment-${rule.ruleId}`}
        onPress={() => setCommenting((current) => !current)}
      />
      {commenting ? <CommentEditor result={result} target={ruleTarget(rule)} /> : null}
    </Card>
  );
}
