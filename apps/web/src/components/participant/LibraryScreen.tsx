"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Me, components } from "@masaha/contracts";
import { ParticipantShell } from "@/components/participant/ParticipantShell";
import { SceneImage } from "@/components/participant/SceneImage";
import { Card, ExperimentalBadge, Loading } from "@/components/ui/Fields";
import { api } from "@/lib/api";
import { libraryHalt, type LibraryHalt } from "@/lib/library-access";
import { LibraryGuest, LibraryHaltView } from "@/components/participant/LibraryHalts";
import { t } from "@/lib/copy";

type Library = components["schemas"]["Library"];

export function LibraryScreen({ me }: { me: Me }) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [loading, setLoading] = useState(me.emailVerified);
  const [halt, setHalt] = useState<LibraryHalt | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setHalt(null);
    try {
      const res = await api.request<Library>("/library");
      setLibrary(res);
    } catch (error) {
      setHalt(libraryHalt(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (me.emailVerified) void load();
  }, [load, me.emailVerified]);

  return (
    <ParticipantShell me={me}>
      <Card className="flex flex-col gap-3">
        {/* Travel reference: an editorial landscape over the library title. */}
        <SceneImage src="/images/library-peak.webp" className="h-44" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-display text-h2 font-bold text-ink">{t("library.title")}</h1>
          <ExperimentalBadge label={t("common.experimental")} />
        </div>
        <p className="text-body text-ink2">{t("library.intro")}</p>
      </Card>

      {!me.emailVerified ? (
        <LibraryGuest />
      ) : loading ? (
        <Loading label={t("common.loading")} />
      ) : halt || !library ? (
        <LibraryHaltView
          halt={halt ?? "error"}
          notFoundText={t("library.error")}
          onRetry={() => void load()}
        />
      ) : library.articles.length === 0 ? (
        <Card data-testid="library-empty">
          <p className="text-body text-ink2">{t("library.empty")}</p>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="library-list">
          {library.articles.map((article) => (
            <li key={article.key}>
              <Card className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-1">
                  <h2 className="font-display text-h3 font-semibold text-ink">{article.title}</h2>
                  <div className="flex flex-wrap items-center gap-3 text-small text-ink2">
                    <span>
                      {t("library.article.minutes", { minutes: String(article.readingMinutes) })}
                    </span>
                    <span>
                      {article.stage !== null
                        ? t("library.article.stage", { stage: String(article.stage) })
                        : t("library.article.allStages")}
                    </span>
                    {article.lastReadOn ? (
                      <span>{t("library.article.lastRead", { date: article.lastReadOn })}</span>
                    ) : null}
                  </div>
                </div>
                {article.available ? (
                  <Link
                    href={`/participant/library/${encodeURIComponent(article.key)}`}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-pill bg-primary px-5 py-2 text-small font-semibold text-onPrimary hover:opacity-95"
                  >
                    {t("library.article.open")}
                  </Link>
                ) : (
                  <span className="inline-flex min-h-[44px] items-center rounded-pill border border-line bg-surface2 px-4 py-2 text-small text-ink2">
                    {t("library.article.awaiting")}
                  </span>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </ParticipantShell>
  );
}
