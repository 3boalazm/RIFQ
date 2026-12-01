import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { router } from "expo-router";
import { StyleSheet } from "react-native";
import type {
  AssessmentAttemptDetail,
  AttemptItems,
  Me,
  ParticipantResult,
  StreakSummary,
  TrackingOptions,
} from "@masaha/contracts";
import AppLayout from "@/app/(app)/_layout";
import ParticipantLayout from "@/app/(participant)/_layout";
import Login from "@/app/(locked)/login";
import Lock from "@/app/(locked)/lock";
import Home from "@/app/(participant)/participant/index";
import Attempt from "@/app/(participant)/participant/attempt/[attemptId]";
import Register from "@/app/(participant)/participant/register";
import Result from "@/app/(participant)/participant/result";
import Tracking from "@/app/(participant)/participant/tracking";
import Emergency from "@/app/(participant)/participant/emergency";
import { api, clearSession } from "@/lib/api";
import { deviceLock } from "@/lib/lock";
import * as participantFlag from "@/lib/participant-flag";
// The Jest stand-in (apps/mobile/__mocks__/expo-secure-store.ts) exposes a reset for each test.
import * as secureStoreModule from "expo-secure-store";
const secureStore = secureStoreModule as typeof secureStoreModule & { __reset: () => void };
import { readDeviceReminder } from "@/lib/device-reminder";
import {
  participantApi,
  ParticipantRequestError,
  type EmergencyTools,
  type ParticipantAudience,
} from "@/lib/participant";
import { getState, resetStore, setState, transitionAccount } from "@/lib/store";
import { colors } from "@/lib/theme";

jest.mock("expo-router", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const router = { push: jest.fn(), replace: jest.fn() };
  return {
    useFocusEffect: jest.fn(),
    useNavigation: jest.fn(),
    router,
    useRouter: () => router,
    useLocalSearchParams: () => ({ attemptId: "attempt-1" }),
    usePathname: () => "/participant",
    Redirect: ({ href }: { href: string }) => createElement(Text, { testID: "redirect" }, href),
    Stack: () => createElement(Text, { testID: "stack" }, "stack"),
  };
});

const guest: Me = {
  accountId: "guest-fixture",
  name: "Fixture",
  roles: [],
  permissions: [],
  pendingConsents: [],
  guest: true,
  emailVerified: false,
};
const participant: Me = {
  ...guest,
  accountId: "participant-fixture",
  guest: false,
  emailVerified: true,
};
const reviewer: Me = {
  ...participant,
  accountId: "reviewer-fixture",
  roles: ["reviewer"],
  permissions: ["review.comment"],
};

const audience: ParticipantAudience = {
  assessmentVersionId: "assessment-fixture",
  ageQuestion: "age question fixture",
  sexQuestion: "sex question fixture",
  ageBands: [{ value: "18-24", label: "age label fixture" }],
  sex: [
    { value: "m", label: "sex label one" },
    { value: "f", label: "sex label two" },
  ],
  under18: { value: "under-18", label: "under label fixture" },
};

const attempt = (status: AssessmentAttemptDetail["status"]): AssessmentAttemptDetail => ({
  attemptId: "attempt-1",
  assessmentVersionId: "assessment-fixture",
  status,
  startedAt: "2026-11-20T00:00:00Z",
  isMock: false,
});

const items: AttemptItems = {
  attemptId: "attempt-1",
  assessmentVersionId: "assessment-fixture",
  items: [
    {
      itemKey: "q1",
      itemType: "item",
      section: "one",
      kind: "scale",
      text: "scale stem fixture",
      required: true,
      scale: { min: 0, max: 3, minLabel: "low fixture", maxLabel: "high fixture" },
    },
    {
      itemKey: "q2",
      itemType: "item",
      section: "one",
      kind: "multi",
      text: "multi stem fixture",
      required: false,
      options: [
        { value: "a", label: "option a fixture" },
        { value: "b", label: "option b fixture" },
      ],
    },
    {
      itemKey: "q3",
      itemType: "item",
      section: "two",
      kind: "single",
      text: "single stem fixture",
      required: true,
      options: [
        { value: "x", label: "option x fixture" },
        { value: "y", label: "option y fixture" },
      ],
    },
  ],
  answers: [],
};

const selfGuided: ParticipantResult = {
  attemptId: "attempt-1",
  assessmentVersionId: "assessment-fixture",
  stage: 2,
  labels: {
    stage: "stage name fixture",
    distressSource: "distress fixture",
    scores: { severity: "score title fixture" },
  },
  scores: { severity: 7, unnamed: 99 },
  ladder: 3,
  pathwayState: "SELF_GUIDED",
  matchedRules: [
    {
      ruleId: "R12",
      title: "rule title fixture",
      advice: "advice fixture",
      approvalStatus: "experimental",
      activatesReferral: false,
      reason: { condition: "condition fixture", logic: "logic fixture", inputs: {} },
    },
  ],
  plan: [
    { phase: 1, title: "phase fixture", items: [{ text: "plan fixture", source: "basePlan:1" }] },
  ],
  referral: null,
  approvalStatus: "experimental",
};

const referral = (urgent: boolean): ParticipantResult => ({
  attemptId: "attempt-1",
  assessmentVersionId: "assessment-fixture",
  pathwayState: "REFERRAL_ACTIVE",
  plan: null,
  referral: { ruleIds: ["R01"], texts: ["referral fixture"], urgent },
  matchedRules: [{ ...selfGuided.matchedRules[0]!, ruleId: "R01", activatesReferral: true }],
  approvalStatus: "experimental",
});

const streak: StreakSummary = {
  timeZone: "Asia/Riyadh",
  startedOn: "2026-11-01",
  today: "2026-11-20",
  currentStreakDays: 4,
  longestStreakDays: 9,
  totalCleanDays: 15,
};

const options: TrackingOptions = {
  versionId: "tracking-fixture",
  approvalStatus: "experimental",
  triggers: [
    { key: "t1", title: "trigger one fixture" },
    { key: "t2", title: "trigger two fixture" },
  ],
  channels: [],
};

const tools: EmergencyTools = {
  versionId: "content-fixture",
  approvalStatus: "experimental",
  faith: "islam",
  tools: [
    {
      key: "breathing",
      kind: "breathing",
      title: "breathing fixture",
      steps: [{ index: 0, text: "breathing step fixture" }],
      breathing: { phases: [{ key: "in", title: "phase title fixture", seconds: 4 }], cycles: 2 },
    },
    { key: "reminder", kind: "reminder", title: "reminder fixture", steps: [] },
    {
      key: "focus",
      kind: "focusGame",
      title: "focus fixture",
      steps: [{ index: 0, text: null }],
    },
  ],
};

function refusal(
  status: number,
  code: string,
  extra: { items?: string[]; attemptsLeft?: number } = {},
) {
  return new ParticipantRequestError(
    status,
    {
      type: "about:blank",
      title: code,
      status,
      code,
      ...(extra.items ? { items: extra.items } : {}),
    },
    null,
    extra.attemptsLeft ?? null,
  );
}

function unlock() {
  deviceLock.reset();
  deviceLock.setAppActive(true);
  deviceLock.configure("123456", "123456");
}

beforeAll(async () => {
  // The first render lazily transforms native modules and runs RNTL host detection.
  // Give only this cold setup its own budget; the tests keep Jest's default timeout.
  const view = render(<Login />);
  await act(async () => {});
  view.unmount();
}, 60_000);

beforeEach(() => {
  resetStore();
  clearSession();
  deviceLock.reset();
  secureStore.__reset();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe("entry and surface separation", () => {
  it("opens a guest session from the login screen and routes to the participant surface", async () => {
    const start = jest.spyOn(participantApi, "startGuestSession").mockResolvedValue(guest);
    render(<Login />);
    fireEvent.press(screen.getByTestId("start-guest"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/participant"));
    expect(start).toHaveBeenCalledTimes(1);
    expect(getState().me).toEqual(guest);
  });

  it("offers no guest entry in a build without the participant switch (D62)", () => {
    // The switch is inlined at build time (EXPO_PUBLIC_*), so the test stands in for that build.
    jest.spyOn(participantFlag, "participantSurfaceEnabled").mockReturnValue(false);
    render(<Login />);
    expect(screen.queryByTestId("start-guest")).toBeNull();
    expect(screen.getByTestId("login-submit")).toBeTruthy();
  });

  it("sends a new guest to the privacy notice first", async () => {
    jest
      .spyOn(participantApi, "startGuestSession")
      .mockResolvedValue({ ...guest, pendingConsents: ["participant_privacy"] });
    render(<Login />);
    fireEvent.press(screen.getByTestId("start-guest"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/participant/consents"));
  });

  it("keeps reviewer sign-in on the reviewer surface", async () => {
    jest.spyOn(api.auth, "login").mockResolvedValue(reviewer);
    render(<Login />);
    fireEvent.changeText(screen.getByTestId("login-email"), "reviewer@example.invalid");
    fireEvent.changeText(screen.getByTestId("login-password"), "synthetic fixture");
    fireEvent.press(screen.getByTestId("login-submit"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/home"));
  });

  it("never mounts a participant screen for a staff account", () => {
    unlock();
    setState({ me: reviewer });
    render(<ParticipantLayout />);
    expect(screen.getByTestId("redirect").props.children).toBe("/home");
    expect(screen.queryByTestId("stack")).toBeNull();
  });

  it("never mounts a reviewer screen for a participant, guest or registered", () => {
    unlock();
    for (const account of [guest, participant]) {
      setState({ me: account });
      const view = render(<AppLayout />);
      expect(screen.getByTestId("redirect").props.children).toBe("/participant");
      expect(screen.queryByTestId("stack")).toBeNull();
      view.unmount();
    }
  });

  it("gates the participant surface: signed out, locked, pending notice, then the screens", () => {
    const view = render(<ParticipantLayout />);
    expect(screen.getByTestId("redirect").props.children).toBe("/login");
    view.unmount();

    // D62: the PIN is optional for a participant. With none set, the screens open at once.
    setState({ me: guest });
    const noPin = render(<ParticipantLayout />);
    expect(screen.getByTestId("stack")).toBeTruthy();
    noPin.unmount();

    // Once a PIN is set, a locked app goes to the lock screen first.
    unlock();
    deviceLock.lock();
    const locked = render(<ParticipantLayout />);
    expect(screen.getByTestId("redirect").props.children).toBe("/lock");
    locked.unmount();

    unlock();
    setState({ me: { ...guest, pendingConsents: ["participant_privacy"] } });
    const pending = render(<ParticipantLayout />);
    expect(screen.getByTestId("redirect").props.children).toBe("/participant/consents");
    pending.unmount();

    setState({ me: guest });
    render(<ParticipantLayout />);
    expect(screen.getByTestId("stack")).toBeTruthy();
  });

  it("keeps the PIN mandatory for a reviewer", () => {
    setState({ me: reviewer });
    render(<AppLayout />);
    expect(screen.getByTestId("redirect").props.children).toBe("/lock");
  });

  it("returns a participant to the participant home after setting the PIN", () => {
    deviceLock.setAppActive(true);
    setState({ me: guest });
    render(<Lock />);
    fireEvent.changeText(screen.getByLabelText("رمز من ٦ أرقام"), "123456");
    fireEvent.changeText(screen.getByLabelText("تأكيد الرمز"), "123456");
    fireEvent.press(screen.getByText("حفظ الرمز"));
    expect(router.replace).toHaveBeenCalledWith("/participant");
  });
});

describe("participant home", () => {
  it("draws the gate from the API verbatim and starts with the version it was drawn from", async () => {
    setState({ me: guest });
    jest.spyOn(participantApi, "audience").mockResolvedValue(audience);
    jest.spyOn(participantApi, "attempts").mockResolvedValue([]);
    const start = jest.spyOn(participantApi, "start").mockResolvedValue(attempt("in_progress"));
    render(<Home />);
    expect(await screen.findByText("age question fixture")).toBeTruthy();
    expect(screen.getByText("sex question fixture")).toBeTruthy();
    expect(screen.getByText("under label fixture")).toBeTruthy();
    expect(screen.getByTestId("brand-bar")).toBeTruthy();
    expect(screen.getByTestId("review-banner")).toBeTruthy();
    expect(screen.getByTestId("gate-start").props.accessibilityState.disabled).toBe(true);

    fireEvent.press(screen.getByTestId("gate-age-18-24"));
    expect(screen.getByTestId("gate-start").props.accessibilityState.disabled).toBe(true);
    fireEvent.press(screen.getByTestId("gate-sex-f"));
    fireEvent.press(screen.getByTestId("gate-start"));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/participant/attempt/attempt-1"));
    expect(start).toHaveBeenCalledWith({
      assessmentVersionId: "assessment-fixture",
      ageBand: "18-24",
      sex: "f",
    });
  });

  it("stops at under 18 when the server refuses, with nothing started", async () => {
    setState({ me: guest });
    jest.spyOn(participantApi, "audience").mockResolvedValue(audience);
    jest.spyOn(participantApi, "attempts").mockResolvedValue([]);
    jest.spyOn(participantApi, "start").mockRejectedValue(refusal(403, "UNDER_18"));
    render(<Home />);
    fireEvent.press(await screen.findByTestId("gate-age-under-18"));
    fireEvent.press(screen.getByTestId("gate-start"));
    expect(await screen.findByTestId("participant-under18")).toBeTruthy();
    expect(screen.getByText("هذه الأداة للبالغين")).toBeTruthy();
    expect(screen.queryByTestId("gate-start")).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("re-draws a stale gate and never resubmits on its own", async () => {
    setState({ me: guest });
    const read = jest.spyOn(participantApi, "audience").mockResolvedValue(audience);
    jest.spyOn(participantApi, "attempts").mockResolvedValue([]);
    const start = jest
      .spyOn(participantApi, "start")
      .mockRejectedValue(refusal(409, "AUDIENCE_STALE"));
    render(<Home />);
    fireEvent.press(await screen.findByTestId("gate-age-18-24"));
    fireEvent.press(screen.getByTestId("gate-sex-m"));
    fireEvent.press(screen.getByTestId("gate-start"));
    expect(await screen.findByTestId("gate-stale")).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("gate-start").props.accessibilityState.disabled).toBe(true);
  });

  it("offers to resume an unfinished attempt", async () => {
    setState({ me: guest });
    jest.spyOn(participantApi, "audience").mockResolvedValue(audience);
    jest.spyOn(participantApi, "attempts").mockResolvedValue([attempt("in_progress")]);
    render(<Home />);
    fireEvent.press(await screen.findByTestId("participant-resume"));
    expect(router.push).toHaveBeenCalledWith("/participant/attempt/attempt-1");
  });

  it("shows a verified participant with a result the API's streak and the day's shortcuts", async () => {
    setState({ me: participant });
    jest.spyOn(participantApi, "audience").mockResolvedValue(audience);
    jest.spyOn(participantApi, "attempts").mockResolvedValue([attempt("submitted")]);
    jest.spyOn(participantApi, "streak").mockResolvedValue(streak);
    render(<Home />);
    const tile = await screen.findByTestId("home-streak");
    expect(tile).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getByText("أطول 9 · مجموع 15")).toBeTruthy();
    expect(screen.queryByTestId("gate-start")).toBeNull();
    fireEvent.press(screen.getByTestId("home-checkin"));
    fireEvent.press(screen.getByTestId("home-emergency"));
    fireEvent.press(screen.getByTestId("home-result"));
    expect((router.push as jest.Mock).mock.calls.map(([href]) => href)).toEqual([
      "/participant/tracking",
      "/participant/emergency",
      "/participant/result",
    ]);
  });

  it("keeps a guest with a submitted attempt on the gate, without a streak", async () => {
    setState({ me: guest });
    jest.spyOn(participantApi, "audience").mockResolvedValue(audience);
    jest.spyOn(participantApi, "attempts").mockResolvedValue([attempt("submitted")]);
    const read = jest.spyOn(participantApi, "streak").mockResolvedValue(streak);
    render(<Home />);
    expect(await screen.findByTestId("gate-start")).toBeTruthy();
    expect(screen.queryByTestId("home-streak")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("drops a start that answers after the account changed", async () => {
    transitionAccount(guest);
    jest.spyOn(participantApi, "audience").mockResolvedValue(audience);
    jest.spyOn(participantApi, "attempts").mockResolvedValue([]);
    let finish!: (value: AssessmentAttemptDetail) => void;
    jest.spyOn(participantApi, "start").mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<Home />);
    fireEvent.press(await screen.findByTestId("gate-age-18-24"));
    fireEvent.press(screen.getByTestId("gate-sex-m"));
    fireEvent.press(screen.getByTestId("gate-start"));
    await act(async () => {
      transitionAccount(participant);
      finish(attempt("in_progress"));
    });
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("questionnaire", () => {
  beforeEach(() => setState({ me: guest }));

  it("renders one step per section from the API and validates required answers", async () => {
    jest.spyOn(participantApi, "items").mockResolvedValue(items);
    const save = jest.spyOn(participantApi, "saveAnswers").mockResolvedValue({
      ...items,
      answers: [{ itemKey: "q1", value: 2 }],
    });
    render(<Attempt />);
    expect(await screen.findByText("scale stem fixture")).toBeTruthy();
    expect(screen.getByText("multi stem fixture")).toBeTruthy();
    expect(screen.queryByText("single stem fixture")).toBeNull();
    expect(screen.getByText("low fixture")).toBeTruthy();
    expect(screen.getByTestId("participant-step").props.children).toBe("الخطوة 1 من 2");

    // A required question left empty is caught before anything is sent.
    fireEvent.press(screen.getByTestId("save-and-next"));
    expect(screen.getByTestId("item-error-q1")).toBeTruthy();
    expect(screen.queryByTestId("item-error-q2")).toBeNull();
    expect(save).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId("answer-q1-2"));
    expect(screen.queryByTestId("item-error-q1")).toBeNull();
    fireEvent.press(screen.getByTestId("answer-q2-a"));
    fireEvent.press(screen.getByTestId("answer-q2-b"));
    fireEvent.press(screen.getByTestId("answer-q2-a"));
    fireEvent.press(screen.getByTestId("save-and-next"));
    expect(await screen.findByText("single stem fixture")).toBeTruthy();
    expect(save).toHaveBeenCalledWith("attempt-1", [
      { itemKey: "q1", value: 2 },
      { itemKey: "q2", value: ["b"] },
    ]);
    expect(screen.getByTestId("participant-step").props.children).toBe("الخطوة 2 من 2");
  });

  it("resumes at the first unanswered required question and sends a guest to registration", async () => {
    const saved = { ...items, answers: [{ itemKey: "q1", value: 1 }] };
    jest.spyOn(participantApi, "items").mockResolvedValue(saved);
    jest.spyOn(participantApi, "saveAnswers").mockResolvedValue(saved);
    const submit = jest.spyOn(participantApi, "submit").mockResolvedValue({
      attemptId: "attempt-1",
      status: "submitted",
      emailVerificationRequired: true,
    });
    render(<Attempt />);
    fireEvent.press(await screen.findByTestId("answer-q3-y"));
    fireEvent.press(screen.getByTestId("submit-answers"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/participant/register"));
    expect(submit).toHaveBeenCalledWith("attempt-1");
  });

  it("marks the items the API names when it refuses the submission", async () => {
    const saved = { ...items, answers: [{ itemKey: "q1", value: 1 }] };
    jest.spyOn(participantApi, "items").mockResolvedValue(saved);
    jest.spyOn(participantApi, "saveAnswers").mockResolvedValue(saved);
    jest
      .spyOn(participantApi, "submit")
      .mockRejectedValue(refusal(409, "ATTEMPT_INCOMPLETE", { items: ["q1"] }));
    render(<Attempt />);
    fireEvent.press(await screen.findByTestId("answer-q3-x"));
    fireEvent.press(screen.getByTestId("submit-answers"));
    expect(await screen.findByTestId("item-error-q1")).toBeTruthy();
    expect(screen.getByTestId("participant-step").props.children).toBe("الخطوة 1 من 2");
    expect(screen.getByTestId("attempt-notice")).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("shows a closed attempt as closed, with the one way on", async () => {
    jest.spyOn(participantApi, "items").mockRejectedValue(refusal(409, "ATTEMPT_CLOSED"));
    render(<Attempt />);
    fireEvent.press(await screen.findByTestId("attempt-closed-new"));
    expect(screen.getByText("هذه المحاولة مغلقة")).toBeTruthy();
    expect(router.replace).toHaveBeenCalledWith("/participant");
  });
});

describe("registration", () => {
  it("registers, verifies the six-digit code and opens the result as the verified account", async () => {
    transitionAccount(guest);
    const epoch = getState().epoch;
    const register = jest.spyOn(participantApi, "register").mockResolvedValue({
      emailMasked: "f***@e***.invalid",
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      resendAfter: new Date(Date.now() + 60_000).toISOString(),
    });
    const verify = jest.spyOn(participantApi, "verify").mockResolvedValue(participant);
    render(<Register />);
    fireEvent.changeText(screen.getByTestId("register-email"), "fixture@example.invalid");
    fireEvent.changeText(screen.getByTestId("register-password"), "synthetic fixture");
    fireEvent.press(screen.getByTestId("register-submit"));
    expect(await screen.findByText("f***@e***.invalid")).toBeTruthy();
    expect(register).toHaveBeenCalledWith({
      email: "fixture@example.invalid",
      password: "synthetic fixture",
    });
    // The resend waits for the server's own cooldown.
    expect(screen.getByTestId("register-resend").props.accessibilityState.disabled).toBe(true);

    fireEvent.changeText(screen.getByTestId("register-code"), "١٢٣456");
    fireEvent.press(screen.getByTestId("register-verify"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/participant/result"));
    expect(verify).toHaveBeenCalledWith("123456");
    expect(getState().me).toEqual(participant);
    expect(getState().epoch).toBe(epoch);
  });

  it("shows the attempts the API says are left after a wrong code", async () => {
    setState({ me: guest });
    jest.spyOn(participantApi, "register").mockResolvedValue({
      emailMasked: "f***@e***.invalid",
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      resendAfter: new Date(Date.now() - 1000).toISOString(),
    });
    jest
      .spyOn(participantApi, "verify")
      .mockRejectedValue(refusal(422, "VERIFICATION_CODE_INVALID", { attemptsLeft: 3 }));
    render(<Register />);
    fireEvent.changeText(screen.getByTestId("register-email"), "fixture@example.invalid");
    fireEvent.changeText(screen.getByTestId("register-password"), "synthetic fixture");
    fireEvent.press(screen.getByTestId("register-submit"));
    fireEvent.changeText(await screen.findByTestId("register-code"), "000000");
    fireEvent.press(screen.getByTestId("register-verify"));
    expect(await screen.findByText("المحاولات المتبقية: 3")).toBeTruthy();
    expect(screen.getByTestId("register-resend").props.accessibilityState.disabled).toBe(false);
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe("result", () => {
  beforeEach(() => setState({ me: participant }));

  it("shows the profile, the plan and the reasons with the API's words and numbers only", async () => {
    jest.spyOn(participantApi, "result").mockResolvedValue(selfGuided);
    render(<Result />);
    expect(await screen.findByText("stage name fixture")).toBeTruthy();
    expect(screen.getByText("distress fixture")).toBeTruthy();
    expect(screen.getByTestId("participant-ladder").props.children).toBe("3");
    expect(screen.getByText("score title fixture")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
    // A score the server did not name gets no title and is not shown.
    expect(screen.queryByText("99")).toBeNull();
    expect(screen.getByText("phase fixture")).toBeTruthy();
    expect(screen.getByText("plan fixture")).toBeTruthy();
    expect(screen.getByText("rule title fixture")).toBeTruthy();
    expect(screen.getByText("advice fixture")).toBeTruthy();
    expect(screen.getByText("ظهرت لأن: condition fixture")).toBeTruthy();
    expect(screen.queryByText("logic fixture")).toBeNull();
    // One badge on the plan item, one on the rule.
    expect(screen.getAllByText("تجريبي")).toHaveLength(2);
  });

  it.each([false, true])(
    "shows the referral only, never a plan; urgent is the border alone (%s)",
    async (urgent) => {
      jest.spyOn(participantApi, "result").mockResolvedValue(referral(urgent));
      render(<Result />);
      expect(await screen.findByText("referral fixture")).toBeTruthy();
      expect(screen.queryByTestId("participant-plan")).toBeNull();
      expect(screen.queryByTestId("participant-profile")).toBeNull();
      expect(screen.queryByTestId("participant-why")).toBeNull();
      expect(screen.queryByText("advice fixture")).toBeNull();
      expect(screen.getAllByText("تجريبي")).toHaveLength(1);
      const card = StyleSheet.flatten(screen.getByTestId("participant-referral").props.style);
      expect(card.borderColor).toBe(urgent ? colors.danger : colors.line);
    },
  );

  it("sends a guest to registration instead of showing a result", async () => {
    setState({ me: guest });
    jest
      .spyOn(participantApi, "result")
      .mockRejectedValue(refusal(403, "EMAIL_VERIFICATION_REQUIRED"));
    render(<Result />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/participant/register"));
    expect(screen.queryByTestId("participant-profile")).toBeNull();
  });
});

describe("daily check-in", () => {
  it("asks for the time zone once, defaulting to the device's", async () => {
    setState({ me: participant });
    jest
      .spyOn(participantApi, "trackingSettings")
      .mockResolvedValueOnce({ timeZone: null, startedOn: null })
      .mockResolvedValue({ timeZone: "Asia/Riyadh", startedOn: "2026-11-20" });
    jest.spyOn(participantApi, "trackingOptions").mockResolvedValue(options);
    jest.spyOn(participantApi, "streak").mockResolvedValue(streak);
    const save = jest
      .spyOn(participantApi, "saveTimeZone")
      .mockResolvedValue({ timeZone: "Asia/Riyadh", startedOn: "2026-11-20" });
    render(<Tracking />);
    const input = await screen.findByTestId("tracking-zone-input");
    expect(input.props.value).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(screen.queryByTestId("checkin")).toBeNull();
    fireEvent.changeText(input, "Asia/Riyadh");
    fireEvent.press(screen.getByTestId("tracking-zone-save"));
    expect(await screen.findByTestId("checkin")).toBeTruthy();
    expect(save).toHaveBeenCalledWith("Asia/Riyadh");
    expect(screen.queryByTestId("tracking-zone")).toBeNull();
  });

  it("saves craving, mood and the chosen trigger keys, then shows the API's counters", async () => {
    setState({ me: participant });
    jest
      .spyOn(participantApi, "trackingSettings")
      .mockResolvedValue({ timeZone: "Asia/Riyadh", startedOn: "2026-11-01" });
    jest.spyOn(participantApi, "trackingOptions").mockResolvedValue(options);
    const read = jest
      .spyOn(participantApi, "streak")
      .mockResolvedValueOnce(streak)
      .mockResolvedValue({ ...streak, currentStreakDays: 5, totalCleanDays: 16 });
    const record = jest.spyOn(participantApi, "recordCheckIn").mockResolvedValue({
      checkInId: "fixture",
      versionId: "tracking-fixture",
      occurredAt: "2026-11-20T00:00:00Z",
      localDate: "2026-11-20",
      craving: 6,
      mood: 2,
      triggers: [],
    });
    render(<Tracking />);
    expect(await screen.findByText("trigger one fixture")).toBeTruthy();
    expect(screen.getByTestId("checkin-submit").props.accessibilityState.disabled).toBe(true);
    fireEvent.press(screen.getByTestId("checkin-craving-6"));
    fireEvent.press(screen.getByTestId("checkin-mood-2"));
    fireEvent.press(screen.getByTestId("checkin-trigger-t2"));
    fireEvent.press(screen.getByTestId("checkin-submit"));
    expect(await screen.findByText("تم تسجيل اليوم.")).toBeTruthy();
    expect(record).toHaveBeenCalledWith({
      versionId: "tracking-fixture",
      occurredAt: expect.any(String),
      craving: 6,
      mood: 2,
      triggerKeys: ["t2"],
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("16")).toBeTruthy();
    const counters = within(screen.getByTestId("streak"));
    expect(counters.getByText("5")).toBeTruthy();
    expect(counters.getByText("9")).toBeTruthy();
  });

  it("keeps the check-in closed to a guest", () => {
    setState({ me: guest });
    const read = jest.spyOn(participantApi, "trackingSettings");
    render(<Tracking />);
    expect(screen.getByTestId("tracking-register")).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("emergency tools", () => {
  const reminderText = "private reminder fixture";

  function serve(use: () => Response = () => new Response("{}", { status: 201 })) {
    return jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/emergency/tools")) return new Response(JSON.stringify(tools));
      if (url.endsWith("/participant/preferences"))
        return new Response(
          JSON.stringify({ faith: "islam", storedFaithOffered: true, faithOptions: [] }),
        );
      if (url.endsWith("/tracking/settings"))
        return new Response(JSON.stringify({ timeZone: "Asia/Riyadh", startedOn: "2026-11-01" }));
      if (url.endsWith("/emergency/uses") && init?.method === "POST") return use();
      return new Response("{}", { status: 404 });
    });
  }

  it("lists the API's tools; the timer exists only where the API gives timings", async () => {
    setState({ me: guest });
    serve();
    render(<Emergency />);
    expect(await screen.findByText("breathing fixture")).toBeTruthy();
    expect(screen.getByText("breathing step fixture")).toBeTruthy();
    expect(screen.getAllByTestId("breathing-timer")).toHaveLength(1);
    expect(screen.getByTestId("breathing-phase").props.children).toBe("phase title fixture");
    expect(screen.getByTestId("breathing-remaining").props.children).toBe(4);
    // An empty step slot is shown as waiting, and the tool cannot be used.
    expect(screen.getByTestId("unavailable-focus")).toBeTruthy();
    // A guest reads the tools and cannot log a use.
    expect(screen.queryByTestId("use-breathing")).toBeNull();
    expect(screen.getByTestId("emergency-register")).toBeTruthy();
  });

  it("draws no timer when the API gives no timings", async () => {
    setState({ me: guest });
    jest.spyOn(participantApi, "emergencyTools").mockResolvedValue({
      ...tools,
      tools: [
        {
          ...tools.tools[0]!,
          kind: "breathing",
          breathing: null,
        } as EmergencyTools["tools"][number],
      ],
    });
    render(<Emergency />);
    expect(await screen.findByTestId("unavailable-breathing")).toBeTruthy();
    expect(screen.queryByTestId("breathing-timer")).toBeNull();
  });

  it("keeps the personal reminder on the device and never puts it in a request", async () => {
    transitionAccount(participant);
    unlock();
    const network = serve();
    render(<Emergency />);
    fireEvent.changeText(await screen.findByTestId("device-reminder"), reminderText);
    fireEvent.press(screen.getByTestId("device-reminder-save"));
    expect(await screen.findByTestId("device-reminder-saved")).toBeTruthy();
    expect(await readDeviceReminder(participant.accountId)).toBe(reminderText);
    // Another identity on the same device never reads it.
    expect(await readDeviceReminder("someone-else")).toBe("");

    fireEvent.press(await screen.findByTestId("use-reminder"));
    fireEvent.press(screen.getByTestId("use-before-7"));
    fireEvent.press(screen.getByTestId("use-after-3"));
    fireEvent.press(screen.getByTestId("use-log"));
    expect(await screen.findByText("تم تسجيل الاستخدام.")).toBeTruthy();

    const use = network.mock.calls.find(([url]) => String(url).endsWith("/emergency/uses"));
    expect(JSON.parse(String(use?.[1]?.body))).toEqual({
      versionId: "content-fixture",
      toolKey: "reminder",
      cravingBefore: 7,
      cravingAfter: 3,
      startedAt: expect.any(String),
      endedAt: expect.any(String),
    });
    for (const [url, init] of network.mock.calls) {
      expect(String(url)).not.toContain("reminder fixture");
      expect(JSON.stringify(init ?? {})).not.toContain(reminderText);
    }
  });

  it("deletes the reminder when the account ends", async () => {
    transitionAccount(participant);
    serve();
    render(<Emergency />);
    fireEvent.changeText(await screen.findByTestId("device-reminder"), reminderText);
    fireEvent.press(screen.getByTestId("device-reminder-save"));
    await screen.findByTestId("use-reminder");
    expect(await readDeviceReminder(participant.accountId)).toBe(reminderText);
    jest.spyOn(global, "fetch").mockResolvedValue(new Response("{}", { status: 401 }));
    await act(async () => {
      await expect(participantApi.streak()).rejects.toMatchObject({ status: 401 });
    });
    expect(getState().me).toBeNull();
    await waitFor(async () => expect(await readDeviceReminder(participant.accountId)).toBe(""));
  });
});
