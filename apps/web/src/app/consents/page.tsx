"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import type { ConsentText } from "@masaha/contracts";
import { RequestFailure } from "@/components/shell/ScreenState";
import { AppShell } from "@/components/shell/AppShell";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { Card, EmptyState, Loading } from "@/components/ui/Fields";
import { api, isConsentGate, requestProblem, type Me, type Problem } from "@/lib/api";
import { isParticipantAccount, safeNextPath } from "@/lib/participant";

/**
 * Screen 3 — consents. Nothing else in the review build is reachable until every required text of
 * the current version is accepted; the screen re-reads the texts so a stale version is visible.
 *
 * The screen reads `?next=` (D35 resume), and Next refuses to prerender a page that reads search
 * params without a Suspense boundary — in `api` mode `/consents` is static, so the boundary is what
 * keeps `next build` (and the web image) working.
 */
export default function ConsentsPage() {
  return (
    <Suspense fallback={<Loading label={t("common.loading")} />}>
      <ConsentsScreen />
    </Suspense>
  );
}

function ConsentsScreen() {
  const router = useRouter();
  const search = useSearchParams();
  /**
   * Where to go once the texts are accepted. A participant operation answers 409
   * CONSENT_VERSION_STALE and the screen it came from passes its own path here, so accepting the
   * notice resumes exactly where the person was (D35, addendum 1) — including mid-questionnaire.
   */
  const requested = search?.get("next") ?? null;
  const [me, setMe] = useState<Me | null>(null);
  const [texts, setTexts] = useState<ConsentText[] | null>(null);
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<Problem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setTexts(null);
    try {
      const [current, consents] = await Promise.all([api.auth.me(), api.consents.current()]);
      setMe(current);
      setTexts(consents);
      const done: Record<string, boolean> = {};
      for (const consent of consents)
        done[consent.consentKey] = !current.pendingConsents.includes(consent.consentKey);
      setAccepted(done);
    } catch (cause) {
      setError(requestProblem(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const accept = async (consent: ConsentText) => {
    setBusy(consent.consentKey);
    setError(null);
    try {
      await api.consents.accept({
        consentKey: consent.consentKey,
        textVersion: consent.textVersion,
        accepted: true,
      });
      setAccepted((current) => ({ ...current, [consent.consentKey]: true }));
    } catch (cause) {
      if (isConsentGate(cause)) await load();
      else setError(requestProblem(cause));
    } finally {
      setBusy(null);
    }
  };

  const requiredPending = (texts ?? []).filter(
    (consent) => consent.required && !accepted[consent.consentKey],
  );

  // A participant reads the notices inside the participant shell, a staff account inside the staff
  // one: the two surfaces never share navigation (addendum 2), and a participant keeps one identity
  // from the first screen on (D58).
  // Before the account is known, the path it came from decides, so the staff bar never flashes.
  const participantSide = me
    ? isParticipantAccount(me)
    : Boolean(requested?.startsWith("/participant"));
  const Shell = participantSide ? ParticipantShell : AppShell;

  return (
    <Shell me={me}>
      <h1 className="font-display text-h1 font-bold">{t("consents.title")}</h1>
      <p className="max-w-reading text-body text-ink2">{t("consents.intro")}</p>

      {error ? (
        <RequestFailure problem={error} onRetry={() => void load()} redirectForConsent={false} />
      ) : texts === null ? (
        <Loading label={t("common.loading")} />
      ) : texts.length === 0 ? (
        <EmptyState title={t("state.noConsents.title")} body={t("state.noConsents.body")} />
      ) : (
        <ul className="flex flex-col gap-4" data-testid="consent-list">
          {texts.map((consent) => (
            <li key={consent.consentKey}>
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-h3 font-semibold">{consent.title}</h2>
                  <span className="rounded-pill bg-surface2 px-3 py-1 text-caption text-ink3">
                    {t("consents.version")}: {consent.textVersion}
                  </span>
                </div>
                <p className="mt-3 max-w-reading whitespace-pre-line text-body text-ink2">
                  {consent.body}
                </p>
                <div className="mt-4">
                  {accepted[consent.consentKey] ? (
                    <p className="text-small text-success" role="status">
                      {t("consents.accepted")}
                    </p>
                  ) : (
                    <Button
                      onClick={() => void accept(consent)}
                      disabled={busy !== null}
                      data-testid={`accept-${consent.consentKey}`}
                    >
                      {busy === consent.consentKey ? t("common.loading") : t("consents.accept")}
                    </Button>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {texts && !error ? (
        <>
          <p className="text-small text-ink3" role="status">
            {requiredPending.length > 0 ? t("consents.pending") : t("consents.accepted")}
          </p>
          <div>
            <Button
              variant="secondary"
              disabled={requiredPending.length > 0 || busy !== null}
              onClick={() =>
                router.push(
                  safeNextPath(
                    requested,
                    me && isParticipantAccount(me) ? "/participant" : "/cases",
                  ),
                )
              }
            >
              {t("consents.continue")}
            </Button>
          </div>
          {/* ARENA-011: a participant can see and revoke share links before accepting a new text. */}
          {me && isParticipantAccount(me) && me.emailVerified ? (
            <Link
              href="/participant/shares"
              className="text-small font-semibold text-primary underline"
              data-testid="consents-shares"
            >
              {t("consents.shares")}
            </Link>
          ) : null}
          {/* ARENA-012a: export and delete need no consent; offered before accepting a new text. */}
          {me && isParticipantAccount(me) ? (
            <Link
              href="/participant/privacy"
              className="text-small font-semibold text-primary underline"
              data-testid="consents-privacy"
            >
              {t("consents.privacy")}
            </Link>
          ) : null}
        </>
      ) : null}
    </Shell>
  );
}
