import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { participantApi } from "@/lib/participant";

/**
 * ARENA-005b addendum 7 — the review build must not reach the participant screens.
 *
 * `NEXT_PUBLIC_PARTICIPANT_SURFACE` is inlined at build time and is NOT set in the review image, so
 * this file mocks it off: the screen renders the unavailable state and the page body never mounts,
 * which is what keeps every participant request off the wire.
 */
vi.mock("@/lib/participant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/participant")>()),
  PARTICIPANT_SURFACE_ENABLED: false,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/participant",
  useParams: () => ({ attemptId: "attempt-1" }),
  useSearchParams: () => new URLSearchParams(),
}));

import ParticipantStartPage from "@/app/participant/page";
import ParticipantAttemptPage from "@/app/participant/attempt/[attemptId]/page";
import ParticipantResultPage from "@/app/participant/result/page";
import ParticipantComparePage from "@/app/participant/compare/page";

describe("participant surface in a build without the flag (the review image)", () => {
  beforeEach(() => vi.restoreAllMocks());

  it.each([
    ["start", ParticipantStartPage],
    ["attempt", ParticipantAttemptPage],
    ["result", ParticipantResultPage],
    ["compare", ParticipantComparePage],
  ] as const)("renders the unavailable state on the %s screen and calls nothing", (_, Page) => {
    const me = vi.spyOn(api.auth, "me");
    const audience = vi.spyOn(participantApi, "audience");
    const attempts = vi.spyOn(participantApi, "attempts");
    const result = vi.spyOn(participantApi, "result");
    render(<Page />);
    expect(screen.getByTestId("participant-unavailable")).toBeVisible();
    expect(screen.getByRole("heading", { name: /غير متاح/ })).toBeVisible();
    expect(me).not.toHaveBeenCalled();
    expect(audience).not.toHaveBeenCalled();
    expect(attempts).not.toHaveBeenCalled();
    expect(result).not.toHaveBeenCalled();
  });
});
