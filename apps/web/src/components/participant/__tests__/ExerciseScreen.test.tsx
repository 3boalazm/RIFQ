import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me, components } from "@masaha/contracts";
import { ApiError, api } from "@/lib/api";
import { ExerciseScreen } from "../ExerciseScreen";

/**
 * ARENA-008 (GPT on #34): progress made on one version's steps is never sent under another version.
 * A publication keeps the key `breath` but changes its steps; the stale save is dropped, not resent.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/participant/exercises",
  useSearchParams: () => new URLSearchParams(),
}));

type Library = components["schemas"]["ExerciseLibrary"];
const me: Me = {
  accountId: "p1",
  name: "مشارك",
  roles: ["user"],
  permissions: [],
  pendingConsents: [],
  guest: false,
  emailVerified: true,
};
const library = (versionId: string, steps: string[]): Library => ({
  versionId,
  approvalStatus: "experimental",
  exercises: [
    {
      key: "breath",
      title: "تنفس",
      steps: steps.map((text, index) => ({ index, text })),
      timerSeconds: null,
      available: true,
    },
  ],
});
const adherence = {
  timeZone: "Asia/Riyadh",
  today: "2026-11-28",
  completedSessionsLast7Days: 0,
  completedSessionsLast28Days: 0,
  activeDaysLast7Days: 0,
  activeDaysLast28Days: 0,
};
const stale = new ApiError(409, {
  type: "about:blank",
  title: "stale",
  status: 409,
  code: "CONTENT_VERSION_STALE",
});

afterEach(() => vi.restoreAllMocks());

describe("exercise progress is bound to its version", () => {
  it("a stale save drops the old progress; a new session on the new version starts from zero", async () => {
    let current = library("v1", ["أ", "ب"]);
    const posts: unknown[] = [];
    vi.spyOn(api, "request").mockImplementation(
      async (path: string, options?: { body?: unknown }) => {
        if (path === "/exercises") return current as never;
        if (path === "/exercises/adherence") return adherence as never;
        if (path === "/exercises/sessions") {
          posts.push(options?.body);
          if (posts.length === 1) {
            current = library("v2", ["ج", "د", "هـ"]); // published meanwhile: same key, other steps
            throw stale;
          }
          return {} as never;
        }
        throw new Error(`unexpected ${path}`);
      },
    );
    render(<ExerciseScreen me={me} />);
    fireEvent.click(await screen.findByRole("button", { name: "ابدأ التمرين" }));
    fireEvent.click(screen.getByLabelText("أ"));
    fireEvent.click(screen.getByLabelText("ب"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الجلسة" }));
    await screen.findByText("تغيّر هذا التمرين بعد نشر نسخة جديدة. ابدأه من جديد.");
    // The v2 steps are shown, nothing is in progress, and no second request carried v1's progress.
    await waitFor(() => expect(screen.queryByRole("button", { name: "سجّل الجلسة" })).toBeNull());
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ versionId: "v1", completedSteps: 2 });

    fireEvent.click(screen.getByRole("button", { name: "ابدأ التمرين" }));
    fireEvent.click(screen.getByLabelText("ج"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الجلسة" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ versionId: "v2", exerciseKey: "breath", completedSteps: 1 });
  });
});
