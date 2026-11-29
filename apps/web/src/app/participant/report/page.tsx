"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Me, TherapistReport } from "@masaha/contracts";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { ReportView } from "@/components/participant/ReportView";
import { ShareCreator, ShareList } from "@/components/participant/ShareManager";
import { Button } from "@/components/ui/Button";
import { Card, ExperimentalBadge, Loading } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import { useParticipantSession } from "@/lib/participant-session";
import { downloadOwnPdf, reportApi } from "@/lib/report";

/**
 * The therapist report (ARENA-011, contract 0.14.0-draft): the summary as HTML, a PDF download,
 * and share links. Allowed during a referral (data-model §5); the server hides the stage then.
 */
export default function ReportPage() {
  return (
    <ParticipantSurface>
      <ReportGate />
    </ParticipantSurface>
  );
}

function ReportGate() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <ReportScreen me={me} />}</ParticipantGate>;
}

function ReportScreen({ me }: { me: Me }) {
  const [report, setReport] = useState<TherapistReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [pdfFailed, setPdfFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setReport(await reportApi.get());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (me.emailVerified) void load();
  }, [load, me.emailVerified]);

  if (!me.emailVerified) {
    return (
      <ParticipantShell me={me}>
        <Card>
          <h1 className="font-display text-h2 font-bold text-ink">{t("report.title")}</h1>
          <p className="mt-2 text-body text-ink2">{t("tracking.verify.body")}</p>
          <Link
            className="mt-4 inline-block text-body font-semibold text-primary underline"
            href="/participant/register"
          >
            {t("tracking.verify.link")}
          </Link>
        </Card>
      </ParticipantShell>
    );
  }

  return (
    <ParticipantShell me={me}>
      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-display text-h2 font-bold text-ink">{t("report.title")}</h1>
          <ExperimentalBadge label={t("common.experimental")} />
        </div>
        <p className="mt-2 text-body text-ink2">{t("report.intro")}</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            data-testid="report-pdf"
            onClick={() => {
              setPdfFailed(false);
              void downloadOwnPdf().catch(() => setPdfFailed(true));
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
      {failed && (
        <Card>
          <p role="alert" className="text-body text-danger">
            {t("report.error")}
          </p>
          <div className="mt-3">
            <Button onClick={() => void load()}>{t("common.retry")}</Button>
          </div>
        </Card>
      )}
      {!failed && !report && <Loading label={t("common.loading")} />}
      {report && <ReportView report={report} />}
      <ShareCreator onCreated={() => setRevision((r) => r + 1)} />
      <ShareList refresh={revision} />
    </ParticipantShell>
  );
}
