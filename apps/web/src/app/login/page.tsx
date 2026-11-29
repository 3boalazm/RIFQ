"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, isConsentGate, requestProblem } from "@/lib/api";
import { isParticipantAccount } from "@/lib/participant";
import { ForbiddenNotice } from "@/components/shell/ScreenState";
import { ReviewBanner } from "@/components/shell/ReviewBanner";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { Card, Field } from "@/components/ui/Fields";

/** Screen 2 — login. Identical copy for unknown email and wrong password (no enumeration). */
export default function LoginPage() {
  const router = useRouter();
  const [form, setForm] = useState({ email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setForbidden(false);
    try {
      const me = await api.auth.login(form.email, form.password);
      // A participant (no staff role) has no reviewer home: its entry is the age gate (005b).
      router.push(
        me.pendingConsents.length > 0
          ? "/consents"
          : isParticipantAccount(me)
            ? "/participant"
            : "/cases",
      );
    } catch (cause) {
      if (isConsentGate(cause)) {
        router.replace("/consents");
        return;
      }
      const { status } = requestProblem(cause);
      if (status === 403) setForbidden(true);
      else setError(status === 401 ? t("login.failed") : t("common.error.generic"));
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-reading flex-col gap-4 px-4 py-6">
      <ReviewBanner />
      {forbidden ? <ForbiddenNotice /> : null}
      <Card>
        <h1 className="text-h1 font-bold">{t("login.title")}</h1>
        <form className="mt-6 flex flex-col gap-4" onSubmit={submit} noValidate>
          <Field
            id="email"
            type="email"
            label={t("login.email")}
            autoComplete="email"
            value={form.email}
            onChange={(event) => setForm({ ...form, email: event.target.value })}
            required
          />
          <Field
            id="password"
            type="password"
            label={t("login.password")}
            autoComplete="current-password"
            value={form.password}
            onChange={(event) => setForm({ ...form, password: event.target.value })}
            required
            error={error ?? undefined}
          />
          <Button type="submit" disabled={submitting} data-testid="login-submit">
            {submitting ? t("common.loading") : t("login.submit")}
          </Button>
        </form>
      </Card>
    </div>
  );
}
