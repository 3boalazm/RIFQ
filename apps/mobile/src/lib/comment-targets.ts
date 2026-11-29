import type { CaseResult, MatchedRule, paths } from "@masaha/contracts";
import { api } from "./api";

const route = "/attempts/{attemptId}/review-targets";
type GetTargets = paths[typeof route]["get"];
export type ReviewTargets = GetTargets["responses"][200]["content"]["application/json"];
export type ReviewTarget = ReviewTargets["targets"][number];
export type CommentTarget = Pick<ReviewTarget, "itemType" | "itemKey">;

export async function loadTargets(result: CaseResult): Promise<ReviewTargets> {
  const params: GetTargets["parameters"]["path"] = { attemptId: result.attemptId };
  const response = await api.request<ReviewTargets>(
    route.replace("{attemptId}", encodeURIComponent(params.attemptId)),
    { method: "GET" },
  );
  if (
    response.attemptId !== result.attemptId ||
    response.assessmentVersionId !== result.assessmentVersionId
  ) {
    throw new Error("Review targets do not match the selected attempt");
  }
  return response;
}

// Keep the inline AT-01 shortcut on matched recommendations, including raw matches in referral.
export function ruleTarget(rule: MatchedRule): CommentTarget {
  return { itemType: "rule", itemKey: `rule:${rule.ruleId}` };
}
