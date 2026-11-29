"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, isConsentGate, requestProblem, type Problem } from "@/lib/api";
import { RequestFailure } from "@/components/shell/ScreenState";
import { ReviewBanner } from "@/components/shell/ReviewBanner";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { Card, Field, Loading, ProblemNotice } from "@/components/ui/Fields";

/** Screen 1 — invite acceptance: valid form, or the 410 state with a way forward. */
export default function InvitePage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? "";
  const router = useRouter();
  const [invite, setInvite] = useState<{ role: string; expiresAt: string } | null>(null);
  const [state, setState] = useState<"loading" | "valid" | "expired" | "error">("loading");
  const [lookupError, setLookupError] = useState<Problem | null>(null);
  const [retry, setRetry] = useState(0);
  const [form, setForm] = useState({ name: "", email: "", phone: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    setLookupError(null);
    (async () => {
      try {
        const found = await api.auth.invite(token);
        if (cancelled) return;
        setInvite(found);
        setState("valid");
      } catch (cause) {
        if (cancelled) return;
        const problem = requestProblem(cause);
        setLookupError(problem);
        setState(problem.status === 410 ? "expired" : "error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, retry]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const me = await api.auth.acceptInvite(token, {
        name: form.name,
        email: form.email,
        password: form.password,
        ...(form.phone ? { phone: form.phone } : {}),
      });
      // Consents are required before any other screen (ARENA-003 screen 3).
      router.push(me.pendingConsents.length > 0 ? "/consents" : "/cases");
    } catch (cause) {
      const problem = requestProblem(cause);
      if (problem.status === 410) setState("expired");
      else if (problem.status === 401 || isConsentGate(cause)) {
        setLookupError(problem);
        setState("error");
      } else if (problem.status === 403) {
        setError(t("invite.accept.emailMismatch"));
      } else setError(problem.title || t("common.error.generic"));
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-reading flex-col gap-4 px-4 py-6">
      <ReviewBanner />
      {state === "loading" ? <Loading label={t("common.loading")} /> : null}

      {state === "expired" ? (
        <ProblemNotice title={t("invite.expired.title")} detail={t("invite.expired.body")} />
      ) : null}

      {state === "error" ? (
        <RequestFailure problem={lookupError} onRetry={() => setRetry((current) => current + 1)} />
      ) : null}

      {state === "valid" ? (
        <Card>
          <h1 className="text-h1 font-bold">{t("invite.accept.title")}</h1>
          <p className="mt-2 text-body text-ink2">{t("invite.title")}</p>
          <form className="mt-6 flex flex-col gap-4" onSubmit={submit} noValidate>
            <Field
              id="name"
              label={t("invite.accept.name")}
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              required
              autoComplete="name"
            />
            <Field
              id="email"
              type="email"
              label={t("invite.accept.email")}
              value={form.email}
              onChange={(event) => setForm({ ...form, email: event.target.value })}
              required
              autoComplete="email"
              error={error ?? undefined}
            />
            <Field
              id="phone"
              type="tel"
              label={t("invite.accept.phone")}
              value={form.phone}
              onChange={(event) => setForm({ ...form, phone: event.target.value })}
              autoComplete="tel"
            />
            <Field
              id="password"
              type="password"
              label={t("invite.accept.password")}
              hint={t("invite.accept.passwordHint")}
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
              required
              minLength={12}
              autoComplete="new-password"
            />
            <Button type="submit" disabled={submitting} data-testid="accept-invite">
              {submitting ? t("common.loading") : t("invite.accept.submit")}
            </Button>
          </form>
          {invite ? (
            <p className="mt-4 text-caption text-ink3">
              {invite.role} · {new Date(invite.expiresAt).toISOString().slice(0, 10)}
            </p>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
