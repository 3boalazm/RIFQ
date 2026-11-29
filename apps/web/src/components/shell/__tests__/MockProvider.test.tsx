import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api", () => ({ API_MODE: "mock" }));
const startMocks = vi.fn<() => Promise<void>>();
vi.mock("@/lib/mock-browser", () => ({ startMocks: () => startMocks() }));

import { MockProvider } from "@/components/shell/MockProvider";

/** The review build must never render a screen whose `/api/*` calls are not intercepted. */
describe("MockProvider (mock mode)", () => {
  afterEach(() => {
    delete document.documentElement.dataset.mocks;
    startMocks.mockReset();
  });

  it("renders the app only after the worker is intercepting", async () => {
    startMocks.mockResolvedValue();
    render(<MockProvider>app</MockProvider>);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(await screen.findByText("app")).toBeTruthy();
    expect(document.documentElement.dataset.mocks).toBe("ready");
  });

  it("fails closed: an alert, no app, and no ready marker when the worker cannot start", async () => {
    startMocks.mockRejectedValue(new Error("service worker blocked"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<MockProvider>app</MockProvider>);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("app")).toBeNull();
    expect(document.documentElement.dataset.mocks).toBe("failed");
  });
});
