"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatNumber } from "@masaha/i18n";
import type { MockCase } from "@masaha/contracts";
import { AppShell } from "@/components/shell/AppShell";
import { SceneImage } from "@/components/participant/SceneImage";
import { ScreenGate } from "@/components/shell/ScreenState";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { Card, EmptyState, Loading } from "@/components/ui/Fields";
import { api, requestProblem, type Problem } from "@/lib/api";
import { useSession } from "@/lib/session";

/** Screen 4 — reviewer home: the mock cases, each opening an attempt pinned to the active version. */
export default function CasesPage() {
  const session = useSession();
  const router = useRouter();
  const [cases, setCases] = useState<MockCase[] | null>(null);
  const [error, setError] = useState<Problem | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (session.status !== "ready") return;
    setError(null);
    try {
      setCases(await api.review.mockCases());
    } catch (cause) {
      setError(requestProblem(cause));
    }
  }, [session.status]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (caseId: string) => {
    setOpening(caseId);
    setError(null);
    try {
      const attempt = await api.review.startAttempt(caseId);
      router.push(`/cases/${caseId}?attempt=${encodeURIComponent(attempt.attemptId)}`);
    } catch (cause) {
      setError(requestProblem(cause));
      setOpening(null);
    }
  };

  return (
    <AppShell me={session.status === "ready" ? session.me : null}>
      {/* Samantha reference: on desktop a soft side panel (intro + landscape) beside the cases. */}
      <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="flex flex-col gap-4 rounded-xl bg-primarySoft p-6">
          <span aria-hidden="true" className="orb-primary inline-block h-14 w-14 rounded-pill" />
          <h1 className="text-h1 font-bold">{t("review.home.title")}</h1>
          <p className="text-body text-ink2">{t("review.home.intro")}</p>
          <SceneImage src="/images/hero-dawn.webp" className="mt-auto hidden h-44 lg:block" />
        </aside>
        <div className="flex min-w-0 flex-col gap-4">
          <ScreenGate state={session} error={error} onRetry={() => void load()}>
            {cases === null ? (
              <Loading label={t("common.loading")} />
            ) : cases.length === 0 ? (
              <EmptyState title={t("review.home.empty")} body={t("review.home.intro")} />
            ) : (
              <ul className="grid gap-4 md:grid-cols-2" data-testid="case-list">
                {cases.map((mockCase, index) => (
                  <li key={mockCase.caseId}>
                    <Card className="flex h-full flex-col gap-4">
                      <div className="flex items-start justify-between gap-3">
                        <h2 className="flex items-center gap-3 text-h3 font-semibold text-ink">
                          <span
                            aria-hidden="true"
                            className="font-dots text-h1 font-black leading-none text-primary"
                          >
                            {formatNumber(index + 1, "ar")}
                          </span>
                          {`${t("review.home.title")} · ${formatNumber(index + 1, "ar")}`}
                        </h2>
                        <span className="rounded-pill bg-primarySoft px-3 py-1 text-caption text-primary">
                          {mockCase.caseId}
                        </span>
                      </div>
                      <p className="text-body text-ink2">{mockCase.label}</p>
                      <Button
                        className="mt-auto self-start"
                        onClick={() => void open(mockCase.caseId)}
                        disabled={opening !== null}
                        data-testid={`open-${mockCase.caseId}`}
                      >
                        {opening === mockCase.caseId ? t("common.loading") : t("review.home.open")}
                      </Button>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </ScreenGate>
          <p className="text-caption text-ink3">
            <Link href="/comments" className="text-primary underline-offset-4 hover:underline">
              {t("nav.comments")}
            </Link>
          </p>
        </div>
      </div>
    </AppShell>
  );
}
