import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { MatchedRule } from "@masaha/contracts";
import { WhyPanel } from "@/components/review/WhyPanel";
import { RecommendationCard } from "@/components/review/RecommendationCard";

/** AT-01 step 4: a reviewer must see the condition, the inputs and (on demand) the expression. */
const rule: MatchedRule = {
  ruleId: "R12",
  title: "ضوابط مالية",
  advice: "ضع حداً واضحاً للإنفاق الشهري.",
  reason: {
    condition: "الإنفاق الشهري أعلى من ٨٠٠ ويتجاوز ١٥٪ من الدخل",
    logic: "spend >= 800 && spend / income >= 0.15",
    inputs: { spend: 1200, income: 6000 },
  },
  activatesReferral: false,
  approvalStatus: "experimental",
};

describe("WhyPanel", () => {
  it("shows the readable condition and the values that made it true", () => {
    render(<WhyPanel rule={rule} id="R12" />);
    expect(screen.getByTestId("why-condition-R12")).toHaveTextContent("الإنفاق الشهري");
    const inputs = screen.getByTestId("why-inputs-R12");
    expect(inputs).toHaveTextContent("spend");
    expect(inputs).toHaveTextContent("1,200");
  });

  it("keeps the raw expression folded behind «تفاصيل للمراجع»", async () => {
    render(<WhyPanel rule={rule} id="R12" />);
    const expression = screen.getByTestId("why-expression-R12");
    expect(expression.closest("[hidden]")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "تفاصيل للمراجع" }));
    expect(screen.getByTestId("why-expression-R12")).toHaveTextContent("spend >= 800");
  });

  it("offers a comment affordance and never an approval control", async () => {
    let target = "";
    render(
      <RecommendationCard
        rule={rule}
        assessmentVersionId="assessment-v0"
        onComment={(picked) => (target = picked.ruleId)}
      />,
    );
    expect(screen.queryByRole("button", { name: /اعتماد/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /أضف تعليقاً/ }));
    expect(target).toBe("R12");
    expect(screen.getByText("تجريبي")).toBeTruthy();
  });

  it("labels the pinned version with the version id, never the attempt id", () => {
    // Review finding 2: this line used to render `attemptId.slice(0, 12)`, which reads as the
    // version a comment is pinned to. AT-01 caught it on screen; this catches it in a unit test.
    render(
      <RecommendationCard
        rule={rule}
        assessmentVersionId="assessment-v0"
        onComment={() => {}}
      />,
    );
    const card = screen.getByTestId("rule-R12");
    expect(card).toHaveTextContent("assessment-v0");
    expect(card).not.toHaveTextContent("attempt-");
  });
});
