"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/participant/PageHeader";
import type { Me, components } from "@masaha/contracts";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { Button } from "@/components/ui/Button";
import { Card, Loading } from "@/components/ui/Fields";
import { api, ApiError } from "@/lib/api";
import { t } from "@/lib/copy";

type Library = components["schemas"]["ExerciseLibrary"];
type Adherence = components["schemas"]["ExerciseAdherence"];

export function ExerciseScreen({ me }: { me: Me }) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [adherence, setAdherence] = useState<Adherence | null>(null);
  const [loading, setLoading] = useState(me.emailVerified);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [done, setDone] = useState<number[]>([]);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  // In-progress state belongs to the version it began on (its steps); never carried to another.
  const [sessionVersion, setSessionVersion] = useState<string | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const [items, counts] = await Promise.all([
        api.request<Library>("/exercises"),
        api.request<Adherence>("/exercises/adherence"),
      ]);
      setLibrary(items);
      setAdherence(counts);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (me.emailVerified) void load();
  }, [load, me.emailVerified]);
  useEffect(() => {
    if (seconds === null || seconds <= 0) return;
    const timer = window.setTimeout(
      () => setSeconds((n) => (n === null ? null : Math.max(0, n - 1))),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [seconds]);

  const reset = () => {
    setSelected(null);
    setDone([]);
    setStartedAt(null);
    setSeconds(null);
    setSessionVersion(null);
  };
  // A library from another version (a publish happened) ends the session in progress.
  useEffect(() => {
    if (library && sessionVersion && library.versionId !== sessionVersion) reset();
  }, [library, sessionVersion]);

  const exercise = library?.exercises.find((item) => item.key === selected) ?? null;
  const begin = (key: string, timerSeconds: number | null) => {
    setSelected(key);
    setSessionVersion(library?.versionId ?? null);
    setDone([]);
    setStartedAt(new Date().toISOString());
    setSeconds(timerSeconds);
    setMessage("");
  };
  const save = async () => {
    if (!library || !exercise || !startedAt || sessionVersion !== library.versionId) return;
    setSaving(true);
    setMessage("");
    try {
      await api.request("/exercises/sessions", {
        method: "POST",
        body: {
          versionId: sessionVersion,
          exerciseKey: exercise.key,
          startedAt,
          endedAt: new Date().toISOString(),
          completedSteps: done.length,
        },
      });
      setMessage(t("exercises.saved"));
      reset();
      await load();
    } catch (e) {
      if (e instanceof ApiError && e.problem.code === "CONTENT_VERSION_STALE") {
        // The progress was made on steps that are no longer published: drop it, never resend it.
        reset();
        setMessage(t("exercises.stale"));
        await load();
      } else setMessage(t("common.error.generic"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ParticipantShell me={me}>
      <PageHeader
        title={t("exercises.title")}
        intro={t("exercises.intro")}
        image="/images/breathing-still.webp"
      />
      {loading ? (
        <Loading label={t("common.loading")} />
      ) : error ? (
        <Card>
          <p role="alert" className="text-danger">
            {t("common.error.generic")}
          </p>
          <Button className="mt-3" onClick={() => void load()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {adherence && (
        <Card>
          <h2 className="font-display text-h3 font-bold text-ink">{t("exercises.adherence")}</h2>
          {/* Activity reference: one quiet tile per count, the number in the dotted face. */}
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: t("exercises.sessions7"), value: adherence.completedSessionsLast7Days },
              { label: t("exercises.sessions28"), value: adherence.completedSessionsLast28Days },
              { label: t("exercises.days7"), value: adherence.activeDaysLast7Days },
              { label: t("exercises.days28"), value: adherence.activeDaysLast28Days },
            ].map((tile) => (
              <div
                key={tile.label}
                className="flex flex-col-reverse justify-end gap-2 rounded-lg bg-surface2 p-4"
              >
                <dt className="text-caption text-ink2">{tile.label}</dt>
                <dd className="font-dots text-h1 font-black leading-none text-primary">
                  {tile.value}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
      {!me.emailVerified ? (
        <Card>
          <p className="text-body text-ink2">{t("exercises.verify")}</p>
          <Link
            href="/participant/register"
            className="mt-4 inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
          >
            {t("tracking.verify.link")}
          </Link>
        </Card>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2">
        {library?.exercises.map((item) => (
          <Card key={item.key}>
            <h2 className="font-display text-h3 font-bold text-ink">{item.title}</h2>
            {!item.available ? (
              <p className="mt-2 text-small text-ink3">{t("exercises.awaiting")}</p>
            ) : (
              <>
                {selected === item.key ? null : (
                  <ol className="mt-3 list-decimal space-y-2 ps-6 text-body text-ink2">
                    {item.steps.map((step, index) => (
                      <li key={`${item.key}-${index}`}>{step.text ?? t("exercises.awaiting")}</li>
                    ))}
                  </ol>
                )}
                {selected === item.key ? (
                  <div className="mt-4">
                    {seconds !== null && (
                      <p className="numeric text-h3 text-ink" aria-live="polite">
                        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
                      </p>
                    )}
                    <fieldset className="mt-3 space-y-2">
                      <legend className="text-small font-medium text-ink">
                        {t("exercises.complete")}
                      </legend>
                      {item.steps.map((step, index) => (
                        <label
                          key={index}
                          className="flex min-h-11 items-center gap-3 text-body text-ink2"
                        >
                          <input
                            type="checkbox"
                            checked={done.includes(index)}
                            onChange={(event) =>
                              setDone((current) =>
                                event.target.checked
                                  ? [...current, index]
                                  : current.filter((value) => value !== index),
                              )
                            }
                          />
                          {step.text ?? t("exercises.awaiting")}
                        </label>
                      ))}
                    </fieldset>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button disabled={saving} onClick={() => void save()}>
                        {saving ? t("common.loading") : t("exercises.save")}
                      </Button>
                      <Button variant="secondary" disabled={saving} onClick={reset}>
                        {t("common.cancel")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button className="mt-4" onClick={() => begin(item.key, item.timerSeconds)}>
                    {t("exercises.start")}
                  </Button>
                )}
              </>
            )}
          </Card>
        ))}
      </div>
      {message && (
        <p role="status" className="text-small text-ink2">
          {message}
        </p>
      )}
    </ParticipantShell>
  );
}
