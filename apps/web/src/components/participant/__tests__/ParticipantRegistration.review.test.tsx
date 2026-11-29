import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParticipantRegistration } from "@/components/participant/ParticipantRegistration";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));

afterEach(() => {
  vi.restoreAllMocks();
});

const readyPending = () => ({
  emailMasked: "a***@e***.invalid",
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  resendAfter: new Date(Date.now() - 1_000).toISOString(),
});

function enterRegistration() {
  fireEvent.change(screen.getByLabelText("البريد الإلكتروني"), {
    target: { value: "person@example.invalid" },
  });
  fireEvent.change(screen.getByLabelText("كلمة المرور"), {
    target: { value: "a sufficiently long password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "أرسل رمز التأكيد" }));
}

describe("participant registration review regressions", () => {
  it("shows attempts only when the server sent attemptsLeft, including after resend", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(readyPending()), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(readyPending()), { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ParticipantRegistration />);

    enterRegistration();
    await screen.findByText("a***@e***.invalid");
    expect(screen.queryByRole("status")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "أعد إرسال الرمز" }));
    await screen.findByRole("button", { name: "أعد إرسال الرمز" });
    expect(screen.queryByText(/المحاولات المتبقية/)).toBeNull();
  });

  it("locks Verify and resend for the verify operation's Retry-After countdown", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(readyPending()), { status: 202 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ status: 429, code: "VERIFICATION_LOCKED" }), {
            status: 429,
            headers: { "content-type": "application/problem+json", "retry-after": "17" },
          }),
        ),
    );
    render(<ParticipantRegistration />);
    enterRegistration();
    await screen.findByText("a***@e***.invalid");
    fireEvent.change(screen.getByLabelText("رمز التأكيد المكوّن من ٦ أرقام"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد البريد الإلكتروني" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("انتظر 17 ثانية");
    expect(
      screen.getByRole("button", { name: /تأكيد البريد الإلكتروني بعد (16|17) ثانية/ }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /يمكنك إعادة الإرسال بعد (16|17) ثانية/ }),
    ).toBeDisabled();
  });

  it("locks Register independently and shows its own Retry-After countdown", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ status: 429, code: "VERIFICATION_LOCKED" }), {
            status: 429,
            headers: { "content-type": "application/problem+json", "retry-after": "12" },
          }),
        ),
    );
    render(<ParticipantRegistration />);
    enterRegistration();

    expect(await screen.findByRole("alert")).toHaveTextContent("انتظر 12 ثانية");
    expect(
      screen.getByRole("button", { name: /يمكنك إعادة المحاولة بعد (11|12) ثانية/ }),
    ).toBeDisabled();
  });

  it("normalizes Arabic digit sets and keeps the code input LTR with numeric one-time-code hints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(readyPending()), { status: 202 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ status: 422, code: "VERIFICATION_CODE_INVALID", attemptsLeft: 3 }),
          { status: 422, headers: { "content-type": "application/problem+json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<ParticipantRegistration />);
    enterRegistration();
    await screen.findByText("a***@e***.invalid");

    const codeInput = screen.getByLabelText("رمز التأكيد المكوّن من ٦ أرقام");
    expect(codeInput).toHaveAttribute("dir", "ltr");
    expect(codeInput).toHaveAttribute("inputmode", "numeric");
    expect(codeInput).toHaveAttribute("autocomplete", "one-time-code");
    fireEvent.change(codeInput, { target: { value: "١٢۳۴۵۶" } });
    expect(codeInput).toHaveValue("123456");
    fireEvent.click(screen.getByRole("button", { name: "تأكيد البريد الإلكتروني" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("المحاولات المتبقية: 3");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      body: JSON.stringify({ code: "123456" }),
    });
  });
});
