"use client";

import { useState } from "react";
import type { Me } from "@masaha/contracts";
import { ApiError } from "@/lib/api";
import { t } from "@/lib/copy";
import { clearDeviceReminder } from "@/lib/device-reminder";
import { downloadMyData, privacyApi, type ExportOutcome } from "@/lib/privacy";
import { Button } from "@/components/ui/Button";
import { Card, Field } from "@/components/ui/Fields";

/**
 * Download my data and delete my account (ARENA-012a, contract 0.15.1-draft, D50/D51). Both stay
 * available with a new notice pending and during a referral. The export goes straight to a file;
 * the password lives only in this form's state and is dropped on every outcome.
 */
export function PrivacyScreen({ me }: { me: Me }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 md:grid-cols-2">
      <ExportCard me={me} />
      <DeleteCard me={me} />
    </div>
  );
}

function ExportCard({ me }: { me: Me }) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);
  const run = async () => {
    setBusy(true);
    setOutcome(null);
    try {
      setOutcome(await downloadMyData());
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card data-testid="privacy-export">
      <span
        aria-hidden="true"
        className="mb-4 flex h-12 w-12 items-center justify-center rounded-pill bg-primarySoft text-primary"
      >
        {lineIcon("M12 4v11M7 10l5 5 5-5M5 20h14")}
      </span>
      <h2 className="font-display text-h3 font-bold text-ink">{t("privacy.export.title")}</h2>
      <p className="mt-2 text-body text-ink2">{t("privacy.export.body")}</p>
      {me.emailVerified ? (
        <div className="mt-4 flex flex-col gap-2">
          <div>
            <Button onClick={() => void run()} disabled={busy} data-testid="privacy-export-button">
              {busy ? t("privacy.export.busy") : t("privacy.export.button")}
            </Button>
          </div>
          {outcome ? (
            <p
              role={outcome === "done" ? "status" : "alert"}
              className={`text-small ${outcome === "done" ? "text-ink2" : "text-danger"}`}
              data-testid="privacy-export-outcome"
            >
              {
                (
                  {
                    done: t("privacy.export.done"),
                    limited: t("privacy.export.limited"),
                    failed: t("privacy.export.failed"),
                  } satisfies Record<ExportOutcome, string>
                )[outcome]
              }
            </p>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 text-small text-ink3" data-testid="privacy-export-guest">
          {t("privacy.export.guest")}
        </p>
      )}
    </Card>
  );
}

function deleteError(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.isProblemCode("PASSWORD_INCORRECT")) return t("privacy.delete.wrong");
    if (cause.isProblemCode("RATE_LIMITED")) return t("privacy.delete.limited");
    if (cause.isProblemCode("DELETION_UNAVAILABLE")) return t("privacy.delete.unavailable");
    if (cause.isProblemCode("SERVICE_NOT_READY")) return t("privacy.delete.notReady");
  }
  return t("privacy.delete.failed");
}

function DeleteCard({ me }: { me: Me }) {
  const [step, setStep] = useState<"idle" | "confirm">("idle");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const registered = !me.guest;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await privacyApi.deleteAccount(registered ? password : null);
      setPassword("");
      // The session ended with the account: forget this device's reminder and leave with a full
      // load (no client state survives) that replaces this page in the history. The target is the
      // sign-in page, not `/`: in this build `/` is the reviewer case list (ARENA-012a, as amended).
      await clearDeviceReminder().catch(() => undefined);
      window.location.replace("/login");
    } catch (cause) {
      setPassword("");
      setError(deleteError(cause));
      setBusy(false);
    }
  };

  return (
    <Card data-testid="privacy-delete">
      <span
        aria-hidden="true"
        className="mb-4 flex h-12 w-12 items-center justify-center rounded-pill bg-surface2 text-ink2"
      >
        {lineIcon("M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6")}
      </span>
      <h2 className="font-display text-h3 font-bold text-ink">{t("privacy.delete.title")}</h2>
      <p className="mt-2 text-body text-ink2" data-testid="privacy-delete-warning">
        {t("privacy.delete.body")}
      </p>
      {step === "idle" ? (
        <div className="mt-4">
          <Button
            variant="secondary"
            onClick={() => {
              setStep("confirm");
              setError(null);
            }}
            data-testid="privacy-delete-start"
          >
            {t("privacy.delete.start")}
          </Button>
        </div>
      ) : (
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          data-testid="privacy-delete-form"
        >
          <h3 className="text-body font-bold text-danger">{t("privacy.delete.confirmTitle")}</h3>
          {registered ? (
            <Field
              id="privacy-delete-password"
              label={t("privacy.delete.password")}
              type="password"
              autoComplete="current-password"
              value={password}
              maxLength={1024}
              required
              onChange={(event) => setPassword(event.target.value)}
              data-testid="privacy-delete-password"
            />
          ) : null}
          {error ? (
            <p role="alert" className="text-small text-danger" data-testid="privacy-delete-error">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={busy || (registered && password.length === 0)}
              data-testid="privacy-delete-confirm"
            >
              {busy ? t("privacy.delete.busy") : t("privacy.delete.confirm")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setStep("idle");
                setPassword("");
                setError(null);
              }}
              data-testid="privacy-delete-cancel"
            >
              {t("privacy.delete.cancel")}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function lineIcon(d: string) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-6 w-6"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}
