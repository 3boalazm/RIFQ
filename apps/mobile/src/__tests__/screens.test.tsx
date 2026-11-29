import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";
import type { CaseResult, MatchedRule, Me } from "@masaha/contracts";
import Invite from "@/app/(locked)/invite";
import Result from "@/app/(app)/result";
import Consents from "@/app/(app)/consents";
import Home from "@/app/(app)/home";
import MyComments from "@/app/(app)/comments";
import Settings from "@/app/(app)/settings";
import { ThemeContext } from "@/lib/theme";
import { api } from "@/lib/api";
import { resetStore, setState } from "@/lib/store";

jest.mock("expo-router", () => {
  const router = { push: jest.fn(), replace: jest.fn() };
  return {
    useFocusEffect: jest.fn(),
    useNavigation: jest.fn(),
    router,
    useRouter: () => router,
    useLocalSearchParams: () => ({ token: "fixture" }),
  };
});
const me: Me = {
  accountId: "fixture",
  name: "Fixture",
  roles: ["reviewer"],
  permissions: ["review.comment"],
  pendingConsents: ["reviewer_terms"],
  guest: false,
  emailVerified: true,
};
const rule: MatchedRule = {
  ruleId: "R12",
  title: "R12",
  advice: "fixture",
  approvalStatus: "experimental",
  activatesReferral: false,
  reason: { condition: "fixture", logic: "x", inputs: { x: true } },
};
const result: CaseResult = {
  attemptId: "fixture",
  assessmentVersionId: "assessment-v0",
  stage: 3,
  scores: {},
  pathwayState: "REFERRAL_ACTIVE",
  approvalStatus: "experimental",
  plan: null,
  referral: { ruleIds: [], texts: ["referral fixture"], urgent: false },
  rawMatchedRules: [rule],
};

const comment: import("@masaha/contracts").ReviewComment = {
  attemptId: "fixture",
  assessmentVersionId: "assessment-v0",
  itemKey: "rule:R12",
  itemType: "rule",
  authorId: "fixture",
  commentId: "fixture",
  createdAt: "2026-11-20T00:00:00Z",
  body: "synthetic note",
};
beforeAll(async () => {
  // The first render lazily transforms native modules and runs RNTL host detection.
  // Give only this cold setup its own budget; the tests keep Jest's default timeout.
  const invite = jest
    .spyOn(api.auth, "invite")
    .mockResolvedValue({ role: "reviewer", expiresAt: "fixture" });
  try {
    const view = render(<Invite />);
    await act(async () => {});
    view.unmount();
  } finally {
    invite.mockRestore();
  }
}, 10_000);

beforeEach(() => {
  resetStore();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it("accepts with entered fields and routes to required consents", async () => {
  const lookup = Promise.resolve({ role: "reviewer" as const, expiresAt: "fixture" });
  jest.spyOn(api.auth, "invite").mockReturnValue(lookup);
  const accept = jest.spyOn(api.auth, "acceptInvite").mockResolvedValue(me);
  render(<Invite />);
  await act(async () => {
    await lookup;
  });
  fireEvent.changeText(screen.getByTestId("invite-name"), "Fixture");
  fireEvent.changeText(screen.getByTestId("invite-email"), "fixture@example.invalid");
  fireEvent.changeText(screen.getByTestId("invite-password"), "synthetic fixture");
  await act(async () => {
    fireEvent.press(screen.getByTestId("accept-invite"));
  });
  expect(router.replace).toHaveBeenCalledWith("/consents");
  expect(accept).toHaveBeenCalledWith("fixture", {
    name: "Fixture",
    email: "fixture@example.invalid",
    password: "synthetic fixture",
  });
});

it("never permits continuing before loading the required consents", () => {
  jest.spyOn(api.consents, "current").mockImplementation(() => new Promise(() => {}));
  render(<Consents />);
  expect(screen.getByTestId("consents-continue").props.accessibilityState.disabled).toBe(true);
});

it("shows the referral and a marked raw rule with its reason, never a plan", async () => {
  setState({ me, result });
  render(<Result />);
  expect(screen.getByText("referral fixture")).toBeTruthy();
  expect(screen.queryByTestId("plan")).toBeNull();
  expect(screen.getAllByText("تجريبي")).toHaveLength(3);
  fireEvent.press(screen.getByTestId("why-toggle-R12"));
  expect(screen.getByTestId("why-expression-R12")).toBeTruthy();
});

it("does not disclose raw rules without reviewer permission", () => {
  setState({ result });
  render(<Result />);
  expect(screen.queryByTestId("why-toggle-R12")).toBeNull();
});

it("posts the R12 comment without supplying the pinned version", async () => {
  setState({ me, result });
  jest.spyOn(api.review.comments, "list").mockResolvedValue([]);
  const create = jest.spyOn(api.review.comments, "create").mockResolvedValue(comment);
  render(<Result />);
  fireEvent.press(screen.getByTestId("comment-R12"));
  await screen.findByText("لا تعليقات بعد على هذا العنصر.");
  fireEvent.changeText(screen.getByTestId("comment-body"), " synthetic note ");
  fireEvent.press(screen.getByTestId("comment-submit"));
  expect(await screen.findByText("تم حفظ التعليق.")).toBeTruthy();
  expect(create).toHaveBeenCalledWith({
    attemptId: "fixture",
    itemType: "rule",
    itemKey: "rule:R12",
    body: "synthetic note",
  });
});

it("requests the pinned review targets and renders all four groups with fixed markers", async () => {
  setState({ me, result });
  const targets: import("@masaha/contracts/schema").components["schemas"]["ReviewTargets"] = {
    attemptId: result.attemptId,
    assessmentVersionId: result.assessmentVersionId,
    approvalStatus: "experimental",
    targets: [
      {
        itemType: "item",
        itemKey: "item:fixture",
        group: "items",
        label: "item fixture",
        section: "fixture",
        text: "verbatim fixture",
      },
      {
        itemType: "threshold",
        itemKey: "threshold:fixture",
        group: "thresholds",
        label: "threshold fixture",
        text: "threshold text",
      },
      { itemType: "stage", itemKey: "stage:fixture", group: "stages", label: "stage fixture" },
      { itemType: "rule", itemKey: "rule:R12", group: "rules", label: "rule fixture" },
    ],
  };
  const request = jest.spyOn(api, "request").mockResolvedValue(targets);
  render(<Result />);
  fireEvent.press(screen.getByTestId("show-targets"));
  expect(await screen.findByText("verbatim fixture")).toBeTruthy();
  for (const group of ["items", "thresholds", "stages", "rules"])
    expect(screen.getByTestId(`targets-${group}`)).toBeTruthy();
  expect(screen.getAllByText("تجريبي")).toHaveLength(8);
  expect(request).toHaveBeenCalledWith("/attempts/fixture/review-targets", { method: "GET" });
});

it("opens a server mock case and uses the attempt ID returned at start", async () => {
  jest
    .spyOn(api.review, "mockCases")
    .mockResolvedValue([{ caseId: "case-1", label: "fixture case", isMock: true }]);
  const start = jest.spyOn(api.review, "startAttempt").mockResolvedValue({
    attemptId: result.attemptId,
    assessmentVersionId: result.assessmentVersionId,
    startedAt: comment.createdAt,
    isMock: true,
  });
  const read = jest.spyOn(api.review, "result").mockResolvedValue(result);
  render(<Home />);
  fireEvent.press(await screen.findByTestId("open-case-1"));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/result"));
  expect(start).toHaveBeenCalledWith("case-1");
  expect(read).toHaveBeenCalledWith(result.attemptId);
});

it("lists only comments belonging to the signed-in reviewer", async () => {
  setState({ me });
  jest
    .spyOn(api.review.comments, "list")
    .mockResolvedValue([
      comment,
      { ...comment, commentId: "other", authorId: "other", body: "other fixture" },
    ]);
  render(<MyComments />);
  expect(await screen.findByText(comment.body)).toBeTruthy();
  expect(screen.queryByText("other fixture")).toBeNull();
});

it("switches to the OLED token palette", async () => {
  const setMode = jest.fn();
  render(
    <ThemeContext.Provider value={{ mode: "light", setMode }}>
      <Settings />
    </ThemeContext.Provider>,
  );
  fireEvent.press(screen.getByText("أسود OLED"));
  expect(setMode).toHaveBeenCalledWith("oled");
});

it("shows the server plan only in SELF_GUIDED", () => {
  const plan: CaseResult["plan"] = [
    { phase: 1, title: "phase fixture", items: [{ text: "plan fixture", source: "basePlan:1" }] },
  ];
  setState({ me, result: { ...result, plan } });
  const view = render(<Result />);
  expect(screen.queryByText("plan fixture")).toBeNull();
  view.unmount();
  setState({ result: { ...result, plan, referral: null, pathwayState: "SELF_GUIDED" } });
  render(<Result />);
  expect(screen.getByText("plan fixture")).toBeTruthy();
});

it("records the consent version displayed by the API before continuing", async () => {
  setState({ me });
  jest.spyOn(api.consents, "current").mockResolvedValue([
    {
      consentKey: "reviewer_terms",
      title: "terms fixture",
      body: "terms body fixture",
      required: true,
      textVersion: "fixture-v2",
    },
  ]);
  const accept = jest.spyOn(api.consents, "accept").mockResolvedValue(undefined);
  jest.spyOn(api.auth, "me").mockResolvedValue({ ...me, pendingConsents: [] });
  render(<Consents />);
  expect(await screen.findByText("terms body fixture")).toBeTruthy();
  fireEvent.press(screen.getByTestId("accept-reviewer_terms"));
  await waitFor(() =>
    expect(screen.getByTestId("consents-continue").props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId("consents-continue"));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/home"));
  expect(accept).toHaveBeenCalledWith({
    consentKey: "reviewer_terms",
    textVersion: "fixture-v2",
    accepted: true,
  });
});

it.each([false, true])(
  "marks referral text experimental and reflects server urgency (%s)",
  (urgent) => {
    setState({
      me,
      result: { ...result, referral: { ruleIds: ["R01"], texts: ["referral fixture"], urgent } },
    });
    render(<Result />);
    expect(screen.getByTestId("referral-experimental").props.children).toBe("تجريبي");
    expect(Boolean(screen.queryByTestId("referral-urgent"))).toBe(urgent);
  },
);
