import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ScreenGate } from "@/components/shell/ScreenState";
import { ReviewBanner } from "@/components/shell/ReviewBanner";
import type { SessionState } from "@/lib/session";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

/** Every screen must handle loading / 401 / Problem without rendering an empty success state. */
describe("ScreenGate", () => {
  it("announces loading instead of showing an empty list", () => {
    render(<ScreenGate state={{ status: "loading" }}>content</ScreenGate>);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByText("content")).toBeNull();
  });

  it("offers a sign-in path when the session is gone (401)", () => {
    render(<ScreenGate state={{ status: "unauthenticated" }}>content</ScreenGate>);
    expect(screen.getByRole("heading", { name: "انتهت الجلسة" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "ادخل" })).toBeTruthy();
  });

  it("renders the server's Problem title on failure and keeps a retry", () => {
    const state: SessionState = {
      status: "error",
      problem: { type: "about:blank", title: "تعذر الاتصال بالخدمة", status: 503 },
    };
    render(<ScreenGate state={state}>content</ScreenGate>);
    expect(screen.getByText("تعذر الاتصال بالخدمة")).toBeTruthy();
    expect(screen.getByRole("button", { name: "أعد المحاولة" })).toBeTruthy();
  });

  it("passes children through when the session is ready", () => {
    const state: SessionState = {
      status: "ready",
      me: {
        accountId: "a",
        name: "مراجع",
        roles: ["reviewer"],
        permissions: ["review.comment"],
        pendingConsents: [],
        guest: false,
        emailVerified: true,
      },
    };
    render(<ScreenGate state={state}>content</ScreenGate>);
    expect(screen.getByText("content")).toBeTruthy();
  });
});

describe("ReviewBanner", () => {
  it("states mock data and unapproved experimental content on every screen", () => {
    render(<ReviewBanner />);
    const banner = screen.getByTestId("review-banner");
    expect(banner).toHaveTextContent("نسخة مراجعة");
    expect(banner).toHaveTextContent("بيانات افتراضية");
    expect(banner).toHaveTextContent("غير معتمد");
    // Advisory only: no dismiss control, because the state is permanent.
    expect(screen.queryByRole("button")).toBeNull();
  });
});
