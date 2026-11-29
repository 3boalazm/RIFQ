"use client";

import { useEffect, useRef, useState } from "react";
import { ReportView } from "@/components/participant/ReportView";
import { Button } from "@/components/ui/Button";
import { Card, EmptyState, Loading } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import { PARTICIPANT_SURFACE_ENABLED } from "@/lib/participant";
import { downloadSharedPdf, readShared, type SharedRead } from "@/lib/report";

/**
 * The page a share link opens (ARENA-011, contract 0.14.0-draft). It takes no session: the token
 * is read from the URL fragment, the fragment is removed from the address bar at once, and the
 * token is kept only in memory (a ref) — never in storage, a cookie or the URL — and sent in a POST
 * body with `credentials: "omit"`. The document is served with `Referrer-Policy: no-referrer`
 * (next.config.ts) and says so again in a meta tag.
 */
export default function SharedPage() {
  const token = useRef<string | null>(null);
  const [state, setState] = useState<SharedRead | { kind: "loading" }>({ kind: "loading" });
  const [pdfFailed, setPdfFailed] = useState(false);

  useEffect(() => {
    const fragment = window.location.hash.replace(/^#/, "");
    if (fragment) {
      token.current = fragment;
      window.history.replaceState(null, "", window.location.pathname);
    }
    if (!PARTICIPANT_SURFACE_ENABLED || !token.current) {
      setState({ kind: "unavailable" });
      return;
    }
    void readShared(token.current).then(setState);
  }, []);

  return (
    <main className="mx-auto flex min-h-dvh max-w-content flex-col gap-4 px-4 py-6 sm:px-6">
      <meta name="referrer" content="no-referrer" />
      <h1 className="font-display text-h2 font-bold text-ink">{t("shared.title")}</h1>
      {state.kind === "loading" && <Loading label={t("common.loading")} />}
      {state.kind === "unavailable" && (
        <div data-testid="shared-unavailable">
          <EmptyState title={t("shared.unavailable")} body={t("shared.unavailable.help")} />
        </div>
      )}
      {state.kind === "limited" && (
        <Card>
          <p role="alert" className="text-body text-ink2">
            {t("shared.limited")}
          </p>
        </Card>
      )}
      {state.kind === "error" && (
        <Card>
          <p role="alert" className="text-body text-danger">
            {t("shared.error")}
          </p>
        </Card>
      )}
      {state.kind === "ok" && (
        <>
          <Card>
            <p className="text-body text-ink2" data-testid="shared-expires">
              {t("shared.expires").replace("{date}", state.shared.expiresAt.slice(0, 10))}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                data-testid="shared-pdf"
                onClick={() => {
                  setPdfFailed(false);
                  if (token.current)
                    void downloadSharedPdf(token.current).catch(() => setPdfFailed(true));
                }}
              >
                {t("report.pdf")}
              </Button>
              {pdfFailed && (
                <span role="alert" className="text-small text-danger">
                  {t("report.pdfFailed")}
                </span>
              )}
            </div>
          </Card>
          <ReportView report={state.shared.report} />
        </>
      )}
    </main>
  );
}
