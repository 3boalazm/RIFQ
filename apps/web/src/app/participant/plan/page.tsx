"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatNumber } from "@masaha/i18n";
import type { Me, Problem, Schemas } from "@masaha/contracts";
import { PageHeader } from "@/components/participant/PageHeader";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import {
  ParticipantGate,
  ParticipantSurface,
  StaffAccount,
  SurfaceUnavailable,
  Under18Stop,
} from "@/components/participant/ParticipantStates";
import { Button } from "@/components/ui/Button";
import { Card, EmptyState, ExperimentalBadge, Loading } from "@/components/ui/Fields";
import { requestProblem } from "@/lib/api";
import { t } from "@/lib/copy";
import { consentsPath, participantApi, participantHalt } from "@/lib/participant";
import { useParticipantSession } from "@/lib/participant-session";

type Plan = Schemas["ParticipantPlan"];
type Status = Schemas["PlanItemStatus"];

/**
 * «خطة التعافي» with progress (ARENA-013, contract 0.16.0-draft): the current plan's phases and
 * items verbatim from the API, each item with a three-state control. The server's answer always
 * replaces what the screen shows; the screen keeps no status of its own and types no clinical copy.
 *
 * Counts only: no score, percentage or target, and no blame for an item put off (AGENTS.md).
 * During a referral the API refuses the plan (409 PATHWAY_REFERRAL_ACTIVE) and the screen shows the
 * referral notice, never the items.
 */
export default function ParticipantPlanPage() {
  return (
    <ParticipantSurface>
      <PlanGate />
    </ParticipantSurface>
  );
}

function PlanGate() {
  const state = useParticipantSession();
  return <ParticipantGate state={state}>{(me) => <PlanScreen me={me} />}</ParticipantGate>;
}

type Halt = "unavailable" | "staff" | "under18" | null;
type View = "loading" | "ready" | "none" | "referral" | "error";

function PlanScreen({ me }: { me: Me }) {
  const router = useRouter();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [view, setView] = useState<View>("loading");
  const [halt, setHalt] = useState<Halt>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  /** What a refusal means for this screen; true when it was handled. */
  const refused = useCallback(
    (problem: Problem): boolean => {
      const next = participantHalt(problem);
      if (next === "unavailable" || next === "staff" || next === "under18") {
        setHalt(next);
        return true;
      }
      if (next === "consent") {
        router.replace(consentsPath("/participant/plan"));
        return true;
      }
      if (problem.status === 403 && problem.code === "EMAIL_VERIFICATION_REQUIRED") {
        router.replace("/participant/register");
        return true;
      }
      if (problem.status === 409 && problem.code === "PATHWAY_REFERRAL_ACTIVE") {
        setPlan(null);
        setView("referral");
        return true;
      }
      return false;
    },
    [router],
  );

  const load = useCallback(async () => {
    try {
      setPlan(await participantApi.plan());
      setView("ready");
    } catch (cause) {
      const problem = requestProblem(cause);
      if (refused(problem)) return;
      setView(problem.status === 404 ? "none" : "error");
    }
  }, [refused]);

  useEffect(() => {
    void load();
  }, [load]);

  const choose = async (item: Schemas["ParticipantPlanItem"], status: Status) => {
    if (!plan || saving || item.status === status) return;
    const key = `${item.phase}:${item.itemIndex}`;
    setSaving(key);
    setNotice(null);
    try {
      // The answer is the whole plan with fresh counts: it replaces the screen's copy.
      setPlan(await participantApi.setPlanItem(plan.attemptId, item.phase, item.itemIndex, status));
    } catch (cause) {
      const problem = requestProblem(cause);
      if (refused(problem)) return;
      if (problem.status === 409 && problem.code === "PLAN_NOT_CURRENT") {
        // A reassessment was submitted meanwhile: show the plan that is current now.
        await load();
        setNotice(t("plan.newer"));
      } else setNotice(t("plan.saveFailed"));
    } finally {
      setSaving(null);
    }
  };

  if (halt === "unavailable") return <SurfaceUnavailable />;
  if (halt === "staff") return <StaffAccount />;
  if (halt === "under18") return <Under18Stop />;

  return (
    <ParticipantShell me={me}>
      <PageHeader
        title={t("result.plan.title")}
        intro={t("plan.intro")}
        image="/images/hero-dawn.webp"
      />

      {view === "loading" ? (
        <Loading label={t("common.loading")} />
      ) : view === "error" ? (
        <Card className="mx-auto w-full max-w-reading">
          <h2 className="text-h2 font-semibold">{t("state.error.title")}</h2>
          <p className="mt-2 text-body text-ink2">{t("common.error.generic")}</p>
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          </div>
        </Card>
      ) : view === "none" ? (
        <EmptyState
          title={t("plan.none.title")}
          body={t("plan.none.body")}
          action={
            <Link
              href="/participant"
              className="inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
            >
              {t("participant.gate.start")}
            </Link>
          }
        />
      ) : view === "referral" || !plan ? (
        <div data-testid="plan-referral">
          <EmptyState
            title={t("participant.result.referral.heading")}
            body={t("participant.result.referral.planStopped")}
            action={
              <Link
                href="/participant/result"
                className="inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
              >
                {t("participant.nav.result")}
              </Link>
            }
          />
        </div>
      ) : (
        <div className="flex flex-col gap-4" data-testid="plan-progress">
          {/* The whole plan in three counts (Activity reference): numbers the participant made. */}
          <dl className="grid grid-cols-3 gap-3">
            {[
              { label: t("plan.status.done"), value: plan.progress.done, id: "done" },
              { label: t("plan.status.skipped"), value: plan.progress.skipped, id: "skipped" },
              { label: t("plan.status.pending"), value: plan.progress.pending, id: "pending" },
            ].map((tile) => (
              <div
                key={tile.id}
                className="flex flex-col-reverse justify-end gap-2 rounded-xl bg-surface p-4 shadow-1"
              >
                <dt className="text-caption text-ink2">{tile.label}</dt>
                <dd
                  className="numeric font-dots text-h1 font-black leading-none text-primary"
                  data-testid={`plan-count-${tile.id}`}
                >
                  {formatNumber(tile.value, "ar")}
                </dd>
              </div>
            ))}
          </dl>

          {notice ? (
            <p role="status" className="rounded-lg bg-surface2 p-3 text-small text-ink2">
              {notice}
            </p>
          ) : null}

          {plan.phases
            .filter((phase) => phase.items.length > 0)
            .map((phase) => (
              <Card key={phase.phase} data-testid={`plan-phase-${phase.phase}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="inline-flex rounded-pill bg-primarySoft px-4 py-1 font-display text-h3 font-bold text-primary">
                    {phase.title}
                  </h2>
                  <p className="numeric text-small text-ink2">
                    {t("plan.phase.count", {
                      done: formatNumber(phase.progress.done, "ar"),
                      total: formatNumber(phase.progress.total, "ar"),
                    })}
                  </p>
                </div>
                <ul className="mt-4 flex flex-col gap-3">
                  {phase.items.map((item) => {
                    const key = `${item.phase}:${item.itemIndex}`;
                    return (
                      <li key={key}>
                        <fieldset
                          disabled={saving !== null}
                          className={`flex flex-col gap-3 rounded-lg border-2 p-4 ${
                            item.status === "done"
                              ? "border-primary bg-primarySoft"
                              : "border-transparent bg-surface2"
                          }`}
                          data-testid="plan-progress-item"
                          data-status={item.status}
                        >
                          <legend className="float-start w-full text-body text-ink">
                            {item.text} <ExperimentalBadge label={t("common.experimental")} />
                          </legend>
                          <div className="grid grid-cols-3 gap-2">
                            {(["pending", "done", "skipped"] as const).map((status) => (
                              <label
                                key={status}
                                className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-pill border px-2 text-center text-small font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus ${
                                  item.status === status
                                    ? "border-primary bg-primary text-onPrimary"
                                    : "border-line bg-surface text-ink2 hover:border-primary"
                                }`}
                              >
                                <input
                                  type="radio"
                                  className="sr-only"
                                  name={`plan-${key}`}
                                  value={status}
                                  checked={item.status === status}
                                  onChange={() => void choose(item, status)}
                                />
                                {status === "pending"
                                  ? t("plan.status.pending")
                                  : status === "done"
                                    ? t("plan.status.done")
                                    : t("plan.status.skipped")}
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            ))}

          <p className="text-caption text-ink3">
            <Link href="/participant/result" className="font-semibold text-primary underline">
              {t("plan.reasons")}
            </Link>
          </p>
        </div>
      )}
    </ParticipantShell>
  );
}
