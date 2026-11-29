"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import type { Problem } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { Card, Loading, ProblemNotice } from "@/components/ui/Fields";
import type { SessionState } from "@/lib/session";

export function SessionExpired() {
  return (
    <Card className="mx-auto max-w-reading">
      <h1 className="text-h2 font-semibold">{t("state.sessionExpired.title")}</h1>
      <p className="mt-2 text-body text-ink2">{t("state.sessionExpired.body")}</p>
      <Link
        href="/login"
        className="mt-4 inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
      >
        {t("login.submit")}
      </Link>
    </Card>
  );
}

export function ForbiddenNotice() {
  return <ProblemNotice title={t("state.forbidden.title")} detail={t("state.forbidden.body")} />;
}

function ConsentRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/consents");
  }, [router]);
  return <Loading label={t("consents.pending")} />;
}

export function RequestFailure({
  problem,
  onRetry,
  redirectForConsent = true,
}: {
  problem: Problem | null;
  onRetry?: () => void;
  redirectForConsent?: boolean;
}) {
  if (problem?.status === 401) return <SessionExpired />;
  if (problem?.status === 403) return <ForbiddenNotice />;
  if (redirectForConsent && problem?.status === 409 && problem.code === "CONSENT_VERSION_STALE") {
    return <ConsentRedirect />;
  }
  return (
    <ProblemNotice
      title={t("state.error.title")}
      detail={problem?.title || t("common.error.generic")}
      action={
        onRetry ? (
          <Button variant="secondary" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        ) : undefined
      }
    />
  );
}

/** Protected screens share this gate, including deep links and API failures after `/me`. */
export function ScreenGate({
  state,
  error,
  onRetry,
  children,
}: {
  state: SessionState;
  error?: Problem | null;
  onRetry?: () => void;
  children: React.ReactNode;
}) {
  if (state.status === "loading") return <Loading label={t("common.loading")} />;
  if (state.status === "unauthenticated") return <SessionExpired />;
  if (state.status === "consents") return <ConsentRedirect />;
  if (state.status === "error") {
    return (
      <RequestFailure
        problem={state.problem}
        onRetry={state.retry ?? (() => window.location.reload())}
      />
    );
  }
  if (error) return <RequestFailure problem={error} onRetry={onRetry} />;
  return <>{children}</>;
}
