import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me, components } from "@masaha/contracts";
import { ApiError, api } from "@/lib/api";
import * as reminderStore from "@/lib/device-reminder";
import { EmergencyScreen } from "../EmergencyScreen";

/**
 * ARENA-008 (GPT on #34): a reminder read for one identity is never applied after the identity
 * changed, and an emergency use is logged against the version it started on or not at all.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/participant/emergency",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/device-reminder", () => ({
  readDeviceReminder: vi.fn(),
  saveDeviceReminder: vi.fn(() => Promise.resolve()),
  clearDeviceReminder: vi.fn(() => Promise.resolve()),
}));

type Tools = components["schemas"]["EmergencyTools"];
const person = (accountId: string): Me => ({
  accountId,
  name: "مشارك",
  roles: ["user"],
  permissions: [],
  pendingConsents: [],
  guest: false,
  emailVerified: true,
});
const tools = (versionId: string, title: string): Tools =>
  ({
    versionId,
    approvalStatus: "experimental",
    tools: [
      { key: "ground", kind: "steps", title, steps: [{ index: 0, text: "خطوة" }] },
      { key: "own-words", kind: "reminder", title: "تذكير", steps: [] },
    ],
  }) as unknown as Tools;
const preferences = { faith: "islam", storedFaithOffered: false, faithOptions: [] };

afterEach(() => vi.restoreAllMocks());

describe("EmergencyScreen", () => {
  it("discards a reminder read that resolves after the identity changed", async () => {
    let resolveA: (text: string) => void = () => undefined;
    vi.mocked(reminderStore.readDeviceReminder).mockImplementation((owner: string) =>
      owner === "a" ? new Promise<string>((resolve) => (resolveA = resolve)) : Promise.resolve(""),
    );
    vi.spyOn(api, "request").mockImplementation(async (path: string) => {
      if (path === "/emergency/tools") return tools("v1", "أداة");
      if (path === "/participant/preferences") return preferences;
      return { timeZone: "Asia/Riyadh" };
    });
    // No key here on purpose: even a screen that stays mounted across the change drops the late read
    // (the page also keys the screen by account id, which remounts it).
    const view = render(<EmergencyScreen me={person("a")} />);
    view.rerender(<EmergencyScreen me={person("b")} />);
    await screen.findByText("أداة");
    await act(async () => {
      resolveA("a's private reminder");
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByLabelText("تذكير شخصي على هذا الجهاز")).toHaveProperty("value", "");
    expect(screen.queryByDisplayValue("a's private reminder")).toBeNull();
  });

  it("drops a use started on a version that was replaced, and logs only against its own version", async () => {
    vi.mocked(reminderStore.readDeviceReminder).mockResolvedValue("");
    let version = "v1";
    const posted: unknown[] = [];
    vi.spyOn(api, "request").mockImplementation(async (path: string, init?: { body?: unknown }) => {
      if (path === "/emergency/tools")
        return tools(version, version === "v1" ? "أداة قديمة" : "أداة جديدة");
      if (path === "/participant/preferences") return preferences;
      if (path === "/emergency/uses") {
        posted.push(init?.body);
        if ((init?.body as { versionId: string }).versionId !== version) {
          throw new ApiError(409, {
            type: "about:blank",
            title: "stale",
            status: 409,
            code: "CONTENT_VERSION_STALE",
          } as never);
        }
        return {};
      }
      return { timeZone: "Asia/Riyadh" };
    });
    render(<EmergencyScreen me={person("p")} />);
    await screen.findByText("أداة قديمة");
    fireEvent.click(screen.getAllByRole("button", { name: "استخدم هذه الأداة" })[0]!);
    version = "v2"; // published while the participant was using the tool
    fireEvent.click(screen.getAllByText("4")[0]!);
    fireEvent.click(screen.getByRole("button", { name: "سجّل الاستخدام" }));
    await screen.findByText("تغيّرت هذه الأداة بعد نشر نسخة جديدة. اخترها من جديد.");
    expect(posted).toEqual([
      expect.objectContaining({ versionId: "v1", toolKey: "ground", cravingBefore: 4 }),
    ]);
    // The pending use is gone and the new version is on screen; a new use goes under v2.
    await screen.findByText("أداة جديدة");
    expect(screen.queryByRole("button", { name: "سجّل الاستخدام" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "استخدم هذه الأداة" })[0]!);
    fireEvent.click(screen.getAllByText("5")[0]!);
    fireEvent.click(screen.getByRole("button", { name: "سجّل الاستخدام" }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toMatchObject({ versionId: "v2", cravingBefore: 5 });
  });
});
