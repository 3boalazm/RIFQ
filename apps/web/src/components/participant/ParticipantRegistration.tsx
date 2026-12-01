"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Card, Field } from "@/components/ui/Fields";
import { Button } from "@/components/ui/Button";
import { t } from "@/lib/copy";
import { readCsrfCookie } from "@/lib/api";
import { MOCK_DEMO_ENABLED } from "@/lib/mock-demo-flag";

interface PendingRegistration {
  emailMasked: string;
  expiresAt: string;
  resendAfter: string;
}

/** The D37 email gate. Only this live form holds the full email/code; neither is persisted. */
export function ParticipantRegistration() {
  const router = useRouter();
  const focusRef = useRef<HTMLHeadingElement>(null);
  const [stage, setStage] = useState<"register" | "verify">("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<PendingRegistration | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [registerLockUntil, setRegisterLockUntil] = useState<number | null>(null);
  const [verifyLockUntil, setVerifyLockUntil] = useState<number | null>(null);
  const [resendLockUntil, setResendLockUntil] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Demo only (D57): no email is sent, so the code screen shows the pending code itself.
  const [demoCode, setDemoCode] = useState<{ code: string | null; existing: boolean } | null>(null);
  useEffect(() => {
    if (!MOCK_DEMO_ENABLED || stage !== "verify" || !pending) return;
    let live = true;
    void fetch("/api/mock/demo-code", { credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { code: string | null; existing: boolean } | null) => {
        if (live) setDemoCode(data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [stage, pending]);

  useEffect(() => {
    focusRef.current?.focus();
  }, [stage]);
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const secondsUntil = (deadline: number | null) =>
    deadline === null ? 0 : Math.max(0, Math.ceil((deadline - clockNow) / 1000));
  const registerSeconds = secondsUntil(registerLockUntil);
  const verifySeconds = secondsUntil(verifyLockUntil);
  const resendSeconds = Math.max(
    secondsUntil(resendLockUntil),
    pending ? Math.max(0, Math.ceil((Date.parse(pending.resendAfter) - clockNow) / 1000)) : 0,
  );

  const request = async <T,>(path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`/api${path}`, {
      method: "POST",
      credentials: "include",
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        "x-masaha-csrf": readCsrfCookie() ?? "",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await response.json().catch(() => ({}))) as T & {
      code?: string;
      attemptsLeft?: number;
    };
    if (!response.ok) {
      const retryAfter = Number(response.headers.get("retry-after"));
      throw Object.assign(new Error(data.code ?? "UNKNOWN"), {
        code: data.code ?? "UNKNOWN",
        status: response.status,
        attemptsLeft: data.attemptsLeft,
        retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60,
      });
    }
    return data;
  };

  const handleError = (cause: unknown, operation: "register" | "verify" | "resend") => {
    const failure = cause as {
      code?: string;
      status?: number;
      attemptsLeft?: number;
      retryAfter?: number;
    };
    if (failure.code === "VERIFICATION_CODE_INVALID" && failure.attemptsLeft !== undefined) {
      setAttemptsLeft(failure.attemptsLeft);
      setError(t("participant.registration.invalidCode", { count: String(failure.attemptsLeft) }));
    } else if (failure.status === 429 || failure.code === "VERIFICATION_LOCKED") {
      const seconds = failure.retryAfter ?? 60;
      const now = Date.now();
      setClockNow(now);
      const deadline = now + seconds * 1000;
      if (operation === "register") setRegisterLockUntil(deadline);
      if (operation === "verify") {
        setVerifyLockUntil(deadline);
        // A verification lock also blocks resend while the server's guest/guess budget is locked.
        setResendLockUntil(deadline);
      }
      if (operation === "resend") setResendLockUntil(deadline);
      setError(t("participant.registration.locked", { count: String(seconds) }));
    } else if (failure.code === "VERIFICATION_CODE_EXPIRED") {
      setError(t("participant.registration.expired"));
    } else if (failure.code === "EMAIL_TAKEN") {
      setError(t("participant.registration.emailTaken"));
    } else if (failure.code === "EMAIL_UNAVAILABLE") {
      setError(t("participant.registration.unavailable"));
    } else if (failure.code === "NOT_GUEST") {
      setError(t("error.NOT_GUEST"));
    } else if (failure.code === "PARTICIPANT_ONLY") {
      setError(t("error.PARTICIPANT_ONLY"));
    } else if (failure.code === "PARTICIPANT_SURFACE_DISABLED") {
      setError(t("error.PARTICIPANT_SURFACE_DISABLED"));
    } else if (failure.code === "PERMISSION_DENIED") {
      setError(t("error.PERMISSION_DENIED"));
    } else if (failure.status === 422) {
      setError(t("participant.registration.invalidForm"));
    } else if (failure.status === 404) {
      setError(t("participant.registration.noPending"));
    } else {
      setError(t("common.error.generic"));
    }
  };

  const submitRegistration = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await request<PendingRegistration>("/auth/participant/register", {
        email,
        password,
      });
      setPending(data);
      setEmail("");
      setPassword("");
      setAttemptsLeft(null);
      setRegisterLockUntil(null);
      setStage("verify");
    } catch (cause) {
      handleError(cause, "register");
    } finally {
      setBusy(false);
    }
  };

  const verify = async (event: React.FormEvent) => {
    event.preventDefault();
    if (verifySeconds > 0) return;
    if (!/^[0-9]{6}$/.test(code)) {
      setError(t("participant.registration.codeFormat"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await request("/auth/participant/verify", { code });
      setCode("");
      setVerifyLockUntil(null);
      setResendLockUntil(null);
      router.replace("/participant/result");
    } catch (cause) {
      handleError(cause, "verify");
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (busy || resendSeconds > 0) return;
    setBusy(true);
    setError("");
    try {
      const data = await request<PendingRegistration>("/auth/participant/resend");
      setPending(data);
      setCode("");
      setAttemptsLeft(null);
      setVerifyLockUntil(null);
      setResendLockUntil(null);
    } catch (cause) {
      handleError(cause, "resend");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mx-auto w-full max-w-[520px] sm:p-8" data-testid="participant-registration">
      {/* The two steps as two dots, the current one wide (Pulsetto onboarding reference). */}
      <div aria-hidden="true" className="mb-6 flex items-center gap-3">
        <span className="orb-primary inline-block h-10 w-10 rounded-pill" />
        <span className="flex items-center gap-1.5">
          <span
            className={`h-2 rounded-pill ${stage === "register" ? "w-6 bg-primary" : "w-2 bg-primary opacity-60"}`}
          />
          <span
            className={`h-2 rounded-pill ${stage === "register" ? "w-2 bg-line" : "w-6 bg-primary"}`}
          />
        </span>
      </div>
      <h1 ref={focusRef} tabIndex={-1} className="font-display text-h1 font-bold outline-none">
        {stage === "register"
          ? t("participant.registration.title")
          : t("participant.registration.codeTitle")}
      </h1>
      <p className="mt-2 text-body text-ink2">{t("participant.registration.gateCopy")}</p>
      {error ? (
        <p
          className="mt-4 rounded-md bg-surface2 p-3 text-small text-danger"
          role="alert"
          aria-live="assertive"
        >
          {error}
        </p>
      ) : null}
      {stage === "register" ? (
        <form className="mt-6 flex flex-col gap-4" onSubmit={submitRegistration} noValidate>
          {MOCK_DEMO_ENABLED ? (
            <p className="rounded-md bg-surface2 p-3 text-small text-warning" role="note">
              {t("participant.registration.demoNotice")}
            </p>
          ) : null}
          <Field
            id="participant-email"
            type="email"
            label={t("participant.registration.email")}
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
          <Field
            id="participant-password"
            type="password"
            label={t("participant.registration.password")}
            autoComplete="new-password"
            hint={t("participant.registration.passwordHint")}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            minLength={12}
            required
          />
          <Button type="submit" disabled={busy || registerSeconds > 0}>
            {busy
              ? t("common.loading")
              : registerSeconds > 0
                ? t("participant.registration.registerCountdown", {
                    count: String(registerSeconds),
                  })
                : t("participant.registration.submit")}
          </Button>
        </form>
      ) : (
        <form className="mt-6 flex flex-col gap-4" onSubmit={verify} noValidate>
          <p className="text-small text-ink2">
            {t("participant.registration.sentTo")} <bdi dir="ltr">{pending?.emailMasked}</bdi>
          </p>
          {MOCK_DEMO_ENABLED && demoCode ? (
            <p
              className="rounded-md bg-surface2 p-3 text-small text-warning"
              role="status"
              data-testid="demo-code"
            >
              {demoCode.code
                ? t("participant.registration.demoCode", { code: demoCode.code })
                : t("participant.registration.demoExisting")}
            </p>
          ) : null}
          <Field
            id="participant-code"
            type="text"
            dir="ltr"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            label={t("participant.registration.code")}
            value={code}
            onChange={(event) =>
              setCode(
                event.target.value
                  .replace(/[٠-٩۰-۹]/g, (digit) =>
                    String(digit.charCodeAt(0) - (digit.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)),
                  )
                  .replace(/\D/g, "")
                  .slice(0, 6),
              )
            }
            required
          />
          {attemptsLeft !== null ? (
            <p className="text-small text-ink2" role="status" aria-live="polite">
              {t("participant.registration.attemptsLeft", { count: String(attemptsLeft) })}
            </p>
          ) : null}
          <Button type="submit" disabled={busy || code.length !== 6 || verifySeconds > 0}>
            {busy
              ? t("common.loading")
              : verifySeconds > 0
                ? t("participant.registration.verifyCountdown", { count: String(verifySeconds) })
                : t("participant.registration.verify")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy || resendSeconds > 0}
            onClick={() => void resend()}
          >
            {resendSeconds > 0
              ? t("participant.registration.resendCountdown", { count: String(resendSeconds) })
              : t("participant.registration.resend")}
          </Button>
          {pending && Date.parse(pending.expiresAt) <= Date.now() ? (
            <p role="status" className="text-small text-warning">
              {t("participant.registration.expired")}
            </p>
          ) : null}
        </form>
      )}
      <p className="mt-6 text-small text-ink2">
        {t("participant.registration.haveAccount")}{" "}
        <Link href="/login" className="font-semibold text-primary underline">
          {t("participant.registration.signIn")}
        </Link>
      </p>
    </Card>
  );
}
