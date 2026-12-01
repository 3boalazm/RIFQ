"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Me, components } from "@masaha/contracts";
import { ICONS, ParticipantShell, icon } from "@/components/participant/ParticipantShell";
import { PageHeader } from "@/components/participant/PageHeader";
import { Card, Loading } from "@/components/ui/Fields";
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
      <PageHeader
        title={t("library.title")}
        intro={t("library.intro")}
        image="/images/library-peak.webp"
      />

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
        <ul
          className="grid grid-cols-[minmax(0,1fr)] gap-3 xl:grid-cols-2"
          data-testid="library-list"
        >
          {library.articles.map((article, index) => (
            <li key={article.key} className="flex">
              {/* Travel / meditation-list references: a dotted index, the editorial title, the
                  facts as quiet chips and a round action at the end. */}
              <Card className="flex flex-1 items-center gap-4 p-4 sm:p-5">
                <span
                  aria-hidden="true"
                  className="hidden w-12 shrink-0 font-dots text-h1 font-black leading-none text-primary sm:block"
                >
                  {String(index + 1).padStart(2, "0")}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <h2 className="font-display text-h3 font-semibold text-ink">{article.title}</h2>
                  <div className="flex flex-wrap items-center gap-2 text-caption text-ink2">
                    <span className="rounded-pill bg-surface2 px-3 py-1">
                      {t("library.article.minutes", { minutes: String(article.readingMinutes) })}
                    </span>
                    <span className="rounded-pill bg-surface2 px-3 py-1">
                      {article.stage !== null
                        ? t("library.article.stage", { stage: String(article.stage) })
                        : t("library.article.allStages")}
                    </span>
                    {article.lastReadOn ? (
                      <span className="rounded-pill bg-primarySoft px-3 py-1 text-primary">
                        {t("library.article.lastRead", { date: article.lastReadOn })}
                      </span>
                    ) : null}
                  </div>
                </div>
                {article.available ? (
                  <Link
                    href={`/participant/library/${encodeURIComponent(article.key)}`}
                    className="inline-flex min-h-[48px] shrink-0 items-center gap-2 rounded-pill bg-ink px-4 text-small font-semibold text-bg hover:opacity-90 sm:px-5"
                  >
                    <span className="hidden sm:inline">{t("library.article.open")}</span>
                    <span className="sr-only sm:hidden">{t("library.article.open")}</span>
                    {icon(ICONS.arrow, "h-5 w-5")}
                  </Link>
                ) : (
                  <span className="inline-flex min-h-[44px] shrink-0 items-center rounded-pill border border-line bg-surface2 px-4 text-caption text-ink2">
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
