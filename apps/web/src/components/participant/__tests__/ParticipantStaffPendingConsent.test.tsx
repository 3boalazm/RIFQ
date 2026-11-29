import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@masaha/contracts";
import { participantApi } from "@/lib/participant";

/**
 * D36 review of #22, finding 1 — a staff account with a pending consent.
 *
 * The staff refusal is the server's answer *before* the consents check (`PARTICIPANT_ONLY` precedes
 * `CONSENT_VERSION_STALE` in the 005 block rules), so the screens must make the same call: the role
 * is checked whenever `/me` was readable, even while the account still owes the notice. Before this
 * fix the gate returned the consents state first and redirected staff to `/consents` — a screen
 * whose texts they cannot accept, and the comparison page's own 403 handling was never reached.
 *
 * The three participant routes are covered because each one goes through the same gate.
 */
const staffMe: Me = {
  accountId: "mock-reviewer",
  name: "مراجع تجريبي",
  roles: ["reviewer"],
  permissions: ["review.comment"],
  // The notice is still pending: this is the state the finding is about.
  pendingConsents: ["reviewer_terms"],
  guest: false,
  emailVerified: true,
};

const { replace, push, router, sessionState } = vi.hoisted(() => {
  const push = vi.fn();
  const replace = vi.fn();
  return {
    push,
    replace,
    router: { push, replace, back: vi.fn(), refresh: vi.fn() },
    // Mutated per test; the mocked hook reads it at call time, as the real one would.
    sessionState: { current: { status: "consents", me: null } as unknown },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/participant",
  useParams: () => ({ attemptId: "attempt-1" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/participant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/participant")>()),
  PARTICIPANT_SURFACE_ENABLED: true,
}));
vi.mock("@/lib/session", () => ({
  useSession: () => sessionState.current,
}));

import ParticipantStartPage from "@/app/participant/page";
import ParticipantResultPage from "@/app/participant/result/page";
import ParticipantComparePage from "@/app/participant/compare/page";

describe("a staff account with a pending consent", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    push.mockClear();
    replace.mockClear();
    sessionState.current = { status: "consents", me: staffMe };
  });

  it.each([
    ["/participant", ParticipantStartPage],
    ["/participant/result", ParticipantResultPage],
    ["/participant/compare", ParticipantComparePage],
  ] as const)("gets the participant-only state on %s and is never sent to /consents", (_, Page) => {
    const audience = vi.spyOn(participantApi, "audience");
    const attempts = vi.spyOn(participantApi, "attempts");
    const result = vi.spyOn(participantApi, "result");

    render(<Page />);

    expect(screen.getByTestId("participant-staff")).toBeVisible();
    expect(screen.getByTestId("participant-staff")).toHaveTextContent("حساب فريق");
    // The notice is not this account's next step, so nothing redirects there.
    expect(replace).not.toHaveBeenCalledWith(expect.stringContaining("/consents"));
    expect(push).not.toHaveBeenCalledWith(expect.stringContaining("/consents"));
    // And no participant operation was attempted: the screen is chosen from `/me` alone.
    expect(audience).not.toHaveBeenCalled();
    expect(attempts).not.toHaveBeenCalled();
    expect(result).not.toHaveBeenCalled();
  });

  it("still sends a participant with a pending consent to the notice", () => {
    sessionState.current = {
      status: "consents",
      me: {
        ...staffMe,
        roles: ["user"],
        permissions: [],
        pendingConsents: staffMe.pendingConsents,
      },
    };
    render(<ParticipantStartPage />);
    expect(screen.queryByTestId("participant-staff")).toBeNull();
    expect(replace).toHaveBeenCalledWith(expect.stringContaining("/consents?next="));
  });

  it("keeps the notice when the gate fired before /me could be read", () => {
    // `me: null` is the one state that cannot know the role; the notice is the only safe answer.
    sessionState.current = { status: "consents", me: null };
    render(<ParticipantStartPage />);
    expect(screen.queryByTestId("participant-staff")).toBeNull();
    expect(replace).toHaveBeenCalledWith(expect.stringContaining("/consents?next="));
  });
});
