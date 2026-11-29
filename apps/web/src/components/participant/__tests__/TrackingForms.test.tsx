// The browser zone differs from the tracking zone in this file (Node honours a runtime TZ change),
// so a form that used the browser's zone would fail the zone test below.
process.env.TZ = "America/New_York";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrackingOptions, TrackingSettings } from "@masaha/contracts";
import { ApiError, api } from "@/lib/api";
import { CheckInForm, LapseForm } from "../TrackingForms";
import { wallTime, zonedToInstant } from "@/lib/zoned-time";

/**
 * ARENA-007 forms in jsdom: a publish that removes a selected key must not leave the form stuck
 * (GPT on #28), and a lapse time is entered and sent in the TRACKING zone, not the browser's.
 */
const v0: TrackingOptions = {
  versionId: "v0",
  approvalStatus: "experimental",
  triggers: [
    { key: "stress", title: "ضغط" },
    { key: "lonely", title: "وحدة" },
  ],
  channels: [
    { key: "tube", title: "فيديو", counterAction: "حجب" },
    { key: "social", title: "تواصل", counterAction: "إعادة ضبط" },
  ],
};
const v1: TrackingOptions = {
  ...v0,
  versionId: "v1",
  triggers: [v0.triggers[0]!],
  channels: [v0.channels[0]!],
};
const stale = new ApiError(409, { type: "about:blank", title: "stale", status: 409, code: "TRACKING_OPTIONS_STALE" });

afterEach(() => vi.restoreAllMocks());

/** The page's behaviour on TRACKING_OPTIONS_STALE: reload the options, keep the form. */
function Harness({ form }: { form: "checkin" | "lapse" }) {
  const [options, setOptions] = useState(v0);
  const settings: TrackingSettings = { timeZone: "Asia/Riyadh", startedOn: "2026-11-20" };
  const onStale = async () => setOptions(v1);
  return form === "checkin" ? (
    <CheckInForm options={options} onStale={onStale} onSaved={async () => undefined} />
  ) : (
    <LapseForm options={options} settings={settings} onStale={onStale} onSaved={() => undefined} />
  );
}

describe("tracking forms after a publish removes a selected key", () => {
  it("check-in: the vanished trigger is dropped and the retry succeeds", async () => {
    const request = vi
      .spyOn(api, "request")
      .mockRejectedValueOnce(stale)
      .mockResolvedValueOnce({} as never);
    render(<Harness form="checkin" />);
    fireEvent.click(screen.getAllByRole("radio")[4]!); // craving 4
    fireEvent.click(screen.getAllByRole("radio")[13]!); // mood 3 (0–10 then 1–5)
    fireEvent.click(screen.getByLabelText("وحدة"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل" }));
    await waitFor(() => expect(screen.queryByLabelText("وحدة")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "سجّل" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const body = (request.mock.calls[1]![1] as { body: { versionId: string; triggerKeys: string[] } }).body;
    expect(body.versionId).toBe("v1");
    expect(body.triggerKeys).toEqual([]);
  });

  it("lapse: a vanished channel and trigger are cleared, so the submit waits for a new choice", async () => {
    const request = vi.spyOn(api, "request").mockRejectedValueOnce(stale).mockResolvedValueOnce({ streak: {} } as never);
    render(<Harness form="lapse" />);
    fireEvent.click(screen.getByLabelText("تواصل"));
    fireEvent.click(screen.getByLabelText("وحدة"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الزلّة" }));
    await waitFor(() => expect(screen.queryByLabelText("تواصل")).toBeNull());
    expect(screen.getByRole("button", { name: "سجّل الزلّة" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("فيديو"));
    fireEvent.click(screen.getByLabelText("ضغط"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الزلّة" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const body = (request.mock.calls[1]![1] as { body: Record<string, unknown> }).body;
    expect(body).toMatchObject({ versionId: "v1", channelKey: "tube", triggerKey: "stress", actionChannelKey: "tube" });
  });
});

describe("lapse time is in the tracking zone", () => {
  it("shows Riyadh wall time and sends the instant Riyadh means, whatever the browser zone", async () => {
    expect(new Date(Date.UTC(2026, 0, 1, 12)).getHours()).toBe(7); // the process really is in New York
    const request = vi.spyOn(api, "request").mockResolvedValue({ streak: {} } as never);
    render(<Harness form="lapse" />);
    const input = screen.getByTestId("lapse-time") as HTMLInputElement;
    expect(input.value).toBe(wallTime(Date.now(), "Asia/Riyadh"));
    const lower = Math.max(Date.now() - 7 * 86_400_000, zonedToInstant("2026-11-20T00:00", "Asia/Riyadh")!);
    expect(input.min).toBe(wallTime(Math.ceil(lower / 60_000) * 60_000, "Asia/Riyadh"));
    const chosen = wallTime(Date.now() - 3_600_000, "Asia/Riyadh");
    fireEvent.change(input, { target: { value: chosen } });
    fireEvent.click(screen.getByLabelText("فيديو"));
    fireEvent.click(screen.getByLabelText("ضغط"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الزلّة" }));
    await waitFor(() => expect(request).toHaveBeenCalled());
    const body = (request.mock.calls[0]![1] as { body: { occurredAt: string } }).body;
    expect(body.occurredAt).toBe(new Date(zonedToInstant(chosen, "Asia/Riyadh")!).toISOString());
    expect(wallTime(Date.parse(body.occurredAt), "Asia/Riyadh")).toBe(chosen);
  });
});

describe("lapse time bounds are enforced, not only displayed", () => {
  it.each([
    ["a few minutes ahead", () => wallTime(Date.now() + 3 * 60_000, "Asia/Riyadh")],
    ["more than 7 days back", () => wallTime(Date.now() - 8 * 86_400_000, "Asia/Riyadh")],
    ["one minute below the 7-day bound", () => wallTime(Date.now() - 7 * 86_400_000 - 60_000, "Asia/Riyadh")],
    ["missing local time", () => ""],
  ])("%s: no request, an alert instead", async (_what, value) => {
    const request = vi.spyOn(api, "request").mockResolvedValue({ streak: {} } as never);
    render(<Harness form="lapse" />);
    fireEvent.change(screen.getByTestId("lapse-time"), { target: { value: value() } });
    fireEvent.click(screen.getByLabelText("فيديو"));
    fireEvent.click(screen.getByLabelText("ضغط"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الزلّة" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("الوقت خارج النطاق المسموح");
    expect(request).not.toHaveBeenCalled();
  });

  it("one minute before startedOn (23:59 the day before): no request", async () => {
    const request = vi.spyOn(api, "request").mockResolvedValue({ streak: {} } as never);
    function Late() {
      const today = wallTime(Date.now(), "Asia/Riyadh").slice(0, 10);
      return (
        <LapseForm
          options={v0}
          settings={{ timeZone: "Asia/Riyadh", startedOn: today }}
          onStale={async () => undefined}
          onSaved={() => undefined}
        />
      );
    }
    render(<Late />);
    const today = wallTime(Date.now(), "Asia/Riyadh").slice(0, 10);
    const dayBefore = wallTime(zonedToInstant(`${today}T00:00`, "Asia/Riyadh")! - 60_000, "Asia/Riyadh");
    expect(dayBefore.endsWith("T23:59")).toBe(true);
    fireEvent.change(screen.getByTestId("lapse-time"), { target: { value: dayBefore } });
    fireEvent.click(screen.getByLabelText("فيديو"));
    fireEvent.click(screen.getByLabelText("ضغط"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الزلّة" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
  });

  it("the displayed minimum is selectable and accepted; startedOn 00:00 itself is sent", async () => {
    const request = vi.spyOn(api, "request").mockResolvedValue({ streak: {} } as never);
    function Today() {
      const today = wallTime(Date.now(), "Asia/Riyadh").slice(0, 10);
      return (
        <LapseForm options={v0} settings={{ timeZone: "Asia/Riyadh", startedOn: today }} onStale={async () => undefined} onSaved={() => undefined} />
      );
    }
    render(<Today />);
    const input = screen.getByTestId("lapse-time") as HTMLInputElement;
    expect(input.min).toBe(`${wallTime(Date.now(), "Asia/Riyadh").slice(0, 10)}T00:00`);
    fireEvent.change(input, { target: { value: input.min } });
    fireEvent.click(screen.getByLabelText("فيديو"));
    fireEvent.click(screen.getByLabelText("ضغط"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الزلّة" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  });

  it("with a 7-day bound, the displayed minimum rounds up to a whole minute that passes the check", async () => {
    const request = vi.spyOn(api, "request").mockResolvedValue({ streak: {} } as never);
    render(<Harness form="lapse" />); // startedOn long ago, so the 7-day bound applies
    const input = screen.getByTestId("lapse-time") as HTMLInputElement;
    const shown = zonedToInstant(input.min, "Asia/Riyadh")!;
    expect(shown).toBeGreaterThanOrEqual(Date.now() - 7 * 86_400_000 - 1_000);
    expect(shown - (Date.now() - 7 * 86_400_000)).toBeLessThan(61_000);
    // One minute later than the shown minimum is safely inside the window by the time of the click.
    fireEvent.change(input, { target: { value: wallTime(shown + 60_000, "Asia/Riyadh") } });
    fireEvent.click(screen.getByLabelText("فيديو"));
    fireEvent.click(screen.getByLabelText("ضغط"));
    fireEvent.click(screen.getByRole("button", { name: "سجّل الزلّة" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  });
});
