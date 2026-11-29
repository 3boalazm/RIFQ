import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParticipantRegistration } from "@/components/participant/ParticipantRegistration";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));

const pending = {
  emailMasked: "a***@e***.invalid",
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  resendAfter: new Date(Date.now() + 60_000).toISOString(),
};

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("participant registration UI", () => {
  it("registers, masks the address, reports attempts left, and does not persist identity or code", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(pending), { status: 202 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: "about:blank",
            title: "invalid",
            status: 422,
            code: "VERIFICATION_CODE_INVALID",
            attemptsLeft: 3,
          }),
          { status: 422, headers: { "content-type": "application/problem+json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<ParticipantRegistration />);

    fireEvent.change(screen.getByLabelText("البريد الإلكتروني"), {
      target: { value: "person@example.invalid" },
    });
    fireEvent.change(screen.getByLabelText("كلمة المرور"), {
      target: { value: "a sufficiently long password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "أرسل رمز التأكيد" }));
    expect(await screen.findByText("a***@e***.invalid")).toBeVisible();
    expect(screen.queryByText("person@example.invalid")).toBeNull();

    fireEvent.change(screen.getByLabelText("رمز التأكيد المكوّن من ٦ أرقام"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد البريد الإلكتروني" }));
    expect(await screen.findByText("الرمز غير صحيح. المحاولات المتبقية: 3.")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("المحاولات المتبقية: 3");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      body: JSON.stringify({
        email: "person@example.invalid",
        password: "a sufficiently long password",
      }),
    });
  });

  it("translates coded registration failures, including the Retry-After value", async () => {
    const cases = [
      { status: 403, code: "NOT_GUEST", message: "لا يمكن إكمال التسجيل من هذا الحساب." },
      {
        status: 422,
        code: "INVALID_INPUT",
        message: "تحقّق من البريد الإلكتروني وكلمة المرور وحاول مجدداً.",
      },
      {
        status: 429,
        code: "VERIFICATION_LOCKED",
        retryAfter: "17",
        message: "توقفت المحاولات مؤقتاً. انتظر 17 ثانية قبل المحاولة مجدداً.",
      },
      {
        status: 503,
        code: "EMAIL_UNAVAILABLE",
        message: "تعذّر إرسال رسالة التأكيد الآن. حاول مجدداً لاحقاً.",
      },
    ];
    for (const failure of cases) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              type: "about:blank",
              title: "failure",
              status: failure.status,
              code: failure.code,
            }),
            {
              status: failure.status,
              headers: {
                "content-type": "application/problem+json",
                ...(failure.retryAfter ? { "retry-after": failure.retryAfter } : {}),
              },
            },
          ),
        ),
      );
      const view = render(<ParticipantRegistration />);
      fireEvent.change(screen.getByLabelText("البريد الإلكتروني"), {
        target: { value: "person@example.invalid" },
      });
      fireEvent.change(screen.getByLabelText("كلمة المرور"), {
        target: { value: "a sufficiently long password" },
      });
      fireEvent.click(screen.getByRole("button", { name: "أرسل رمز التأكيد" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(failure.message);
      view.unmount();
    }
  });

  it("shows expired and email-taken verification states", async () => {
    for (const failure of [
      { code: "VERIFICATION_CODE_EXPIRED", message: "انتهت صلاحية الرمز. أرسل رمزاً جديداً." },
      {
        code: "EMAIL_TAKEN",
        message: "تعذّر إكمال التسجيل بهذا البريد. سجّل الدخول للاحتفاظ بإجاباتك.",
      },
    ]) {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(new Response(JSON.stringify(pending), { status: 202 }))
          .mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                type: "about:blank",
                title: "failure",
                status: failure.code === "EMAIL_TAKEN" ? 409 : 410,
                code: failure.code,
              }),
              {
                status: failure.code === "EMAIL_TAKEN" ? 409 : 410,
                headers: { "content-type": "application/problem+json" },
              },
            ),
          ),
      );
      const view = render(<ParticipantRegistration />);
      fireEvent.change(screen.getByLabelText("البريد الإلكتروني"), {
        target: { value: "person@example.invalid" },
      });
      fireEvent.change(screen.getByLabelText("كلمة المرور"), {
        target: { value: "a sufficiently long password" },
      });
      fireEvent.click(screen.getByRole("button", { name: "أرسل رمز التأكيد" }));
      await screen.findByText("a***@e***.invalid");
      fireEvent.change(screen.getByLabelText("رمز التأكيد المكوّن من ٦ أرقام"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByRole("button", { name: "تأكيد البريد الإلكتروني" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(failure.message);
      view.unmount();
    }
  });

  it("verifies successfully and moves to the existing result screen", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(pending), { status: 202 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              accountId: "guest",
              name: "مشارك",
              roles: ["user"],
              permissions: [],
              pendingConsents: [],
              guest: false,
              emailVerified: true,
            }),
            { status: 200 },
          ),
        ),
    );
    render(<ParticipantRegistration />);
    fireEvent.change(screen.getByLabelText("البريد الإلكتروني"), {
      target: { value: "person@example.invalid" },
    });
    fireEvent.change(screen.getByLabelText("كلمة المرور"), {
      target: { value: "a sufficiently long password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "أرسل رمز التأكيد" }));
    await screen.findByText("a***@e***.invalid");
    fireEvent.change(screen.getByLabelText("رمز التأكيد المكوّن من ٦ أرقام"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد البريد الإلكتروني" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/participant/result"));
  });
});
