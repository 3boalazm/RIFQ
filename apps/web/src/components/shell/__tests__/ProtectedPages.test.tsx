import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { resultFor } from "@masaha/mocks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, type CaseResult } from "@/lib/api";
import { useSession, type SessionState } from "@/lib/session";
import CaseResultPage from "@/app/cases/[caseId]/page";
import InvitesPage from "@/app/invites/page";

const { replace, route } = vi.hoisted(() => ({ replace: vi.fn(), route: { attempt: "example" } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => "/cases/example",
  useParams: () => ({ caseId: "example" }),
  useSearchParams: () => new URLSearchParams({ attempt: route.attempt }),
}));
vi.mock("@/lib/session", () => ({ useSession: vi.fn() }));

const ready: SessionState = {
  status: "ready",
  me: {
    accountId: "mock",
    name: "مراجع",
    pendingConsents: [],
    guest: false,
    emailVerified: true,
    roles: ["reviewer"],
    permissions: ["review.comment"],
  },
};

describe("protected reviewer pages", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    replace.mockClear();
    route.attempt = "example";
    vi.mocked(useSession).mockReturnValue(ready);
    vi.spyOn(api.review, "targets").mockResolvedValue({
      attemptId: "example",
      assessmentVersionId: "assessment-v0",
      approvalStatus: "experimental",
      targets: [],
    });
  });

  it("routes a pending-consent deep link without requesting results", () => {
    vi.mocked(useSession).mockReturnValue({ status: "consents", me: ready.me });
    const result = vi.spyOn(api.review, "result");
    render(<CaseResultPage />);
    expect(replace).toHaveBeenCalledWith("/consents");
    expect(result).not.toHaveBeenCalled();
  });

  it.each([
    [401, "انتهت الجلسة"],
    [403, "لا صلاحية"],
  ] as const)("renders explicit %i when the result call fails", async (status, title) => {
    vi.spyOn(api.review, "result").mockRejectedValue(
      new ApiError(status, { type: "about:blank", title, status }),
    );
    render(<CaseResultPage />);
    expect(await screen.findByRole("heading", { name: title })).toBeVisible();
  });

  it("clears a stale error as soon as retry starts", async () => {
    const retry = vi.spyOn(api.review, "result").mockRejectedValueOnce(new Error("unavailable"));
    let finish!: () => void;
    retry.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          finish = () => reject(new Error("still unavailable"));
        }),
    );
    render(<CaseResultPage />);
    fireEvent.click(await screen.findByRole("button", { name: "أعد المحاولة" }));
    expect(screen.queryByRole("heading", { name: "تعذر تحميل الشاشة" })).toBeNull();
    await act(async () => finish());
    expect(await screen.findByRole("heading", { name: "تعذر تحميل الشاشة" })).toBeVisible();
  });

  it("routes to consent when the API reports a new required version after `/me`", async () => {
    vi.spyOn(api.review, "result").mockRejectedValue(
      new ApiError(409, {
        type: "about:blank",
        title: "consent required",
        status: 409,
        code: "CONSENT_VERSION_STALE",
      }),
    );
    render(<CaseResultPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/consents"));
  });

  it.each(["resolves", "rejects"] as const)(
    "keeps the current attempt when the previous request %s late",
    async (outcome) => {
      const oldResult = resultFor({
        attemptId: "example",
        assessmentVersionId: "assessment-v0",
        startedAt: "2026-11-19T00:00:00Z",
        isMock: true,
        mockCaseId: "case-0",
      });
      const newResult = resultFor({
        attemptId: "next",
        assessmentVersionId: "assessment-v0",
        startedAt: "2026-11-19T00:00:00Z",
        isMock: true,
        mockCaseId: "case-1",
      });
      let finishOld!: () => void;
      let finishNew!: () => void;
      const result = vi.spyOn(api.review, "result").mockImplementation(
        (id) =>
          new Promise<CaseResult>((resolve, reject) => {
            if (id === "example") {
              finishOld = () =>
                outcome === "resolves"
                  ? resolve(oldResult)
                  : reject(new Error("Old request failed"));
            } else {
              finishNew = () => resolve(newResult);
            }
          }),
      );
      vi.mocked(api.review.targets).mockImplementation(async (attemptId) => ({
        attemptId,
        assessmentVersionId: "assessment-v0",
        approvalStatus: "experimental",
        targets: [],
      }));
      const { rerender } = render(<CaseResultPage />);
      expect(result).toHaveBeenCalledWith("example", expect.any(AbortSignal));
      const oldSignal = result.mock.calls[0]?.[1];
      route.attempt = "next";
      rerender(<CaseResultPage />);
      expect(result).toHaveBeenCalledWith("next", expect.any(AbortSignal));
      expect(oldSignal?.aborted).toBe(true);
      await act(async () => finishNew());
      expect(screen.getByTestId("referral-card")).toBeVisible();
      await act(async () => finishOld());
      expect(screen.getByTestId("referral-card")).toBeVisible();
      expect(screen.queryByTestId("plan-card")).not.toBeInTheDocument();
    },
  );

  it.each([
    ["case-0", "plan-card"],
    ["case-1", "referral-card"],
    ["case-1", "raw-matched-list"],
  ])("labels every clinical entry in %s / %s as experimental", async (mockCaseId, view) => {
    const attempt = {
      attemptId: "example",
      assessmentVersionId: "assessment-v0",
      startedAt: "2026-11-19T00:00:00Z",
      isMock: true,
      mockCaseId,
    };
    vi.spyOn(api.review, "result").mockResolvedValue(resultFor(attempt));
    render(<CaseResultPage />);
    const region = await screen.findByTestId(view);
    const entries =
      view === "plan-card"
        ? within(region).getAllByTestId("plan-item")
        : within(region).getAllByRole("listitem");
    for (const entry of entries)
      expect(within(entry).getByText("تجريبي", { exact: true })).toBeVisible();
  });

  it("never renders or loads invite controls without invite.manage", async () => {
    const list = vi.spyOn(api.admin.invites, "list").mockResolvedValue([]);
    render(<InvitesPage />);
    expect(screen.queryByTestId("create-invite")).toBeNull();
    await waitFor(() => expect(screen.getByRole("heading", { name: "لا صلاحية" })).toBeVisible());
    expect(list).not.toHaveBeenCalled();
  });
});
