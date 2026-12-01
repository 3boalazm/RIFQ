"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Me, components } from "@masaha/contracts";
import { ParticipantShell, icon } from "@/components/participant/ParticipantShell";
import { LibraryGuest, LibraryHaltView } from "@/components/participant/LibraryHalts";
import { NextArticle } from "@/components/participant/NextArticle";
import { Button } from "@/components/ui/Button";
import { Card, ExperimentalBadge, Loading } from "@/components/ui/Fields";
import { ApiError, api } from "@/lib/api";
import { t } from "@/lib/copy";
import { libraryHalt, type LibraryHalt, type ReadState } from "@/lib/library-access";

type Article = components["schemas"]["Article"];

/**
 * The article reader. Opening an article records one read (contract 0.12.0-draft): the read counts
 * as recorded ONLY after the API answers 200 or 201. A publication in between (409
 * CONTENT_VERSION_STALE) reloads the article and records it against the new version; no tracking
 * zone (409 TIME_ZONE_REQUIRED) offers the way to set one; any other failure offers a retry.
 *
 * Every request belongs to one OPENING (this account, this article key, this load): a response
 * that arrives after another opening started is dropped, so it can never show or mark another
 * article or account. The read's timestamp is taken once per opening and reused by every retry
 * (the stale-version one included), so a retry after local midnight cannot add a second record.
 */
/**
 * The reader as the route mounts it: keyed by account AND article, so a different account or
 * article is a NEW reader whose very first render has no previous article, badge or state (GPT on
 * #39), and the old one is invalidated before it could send anything.
 */
export function KeyedArticleReader({ me, articleKey }: { me: Me; articleKey: string }) {
  return (
    <ArticleReaderScreen key={`${me.accountId}:${articleKey}`} me={me} articleKey={articleKey} />
  );
}

export function ArticleReaderScreen({ me, articleKey }: { me: Me; articleKey: string }) {
  const [article, setArticle] = useState<Article | null>(null);
  const [loading, setLoading] = useState(me.emailVerified);
  const [halt, setHalt] = useState<LibraryHalt | null>(null);
  const [read, setRead] = useState<ReadState>("idle");
  // The current opening; bumped by every load and on unmount. Responses of an older one are dropped.
  const opening = useRef(0);
  const readAt = useRef<string | null>(null);
  // Invalidated in the LAYOUT cleanup, i.e. synchronously when this reader is unmounted, before any
  // later microtask (a late GET or POST response) can run its continuation.
  useLayoutEffect(
    () => () => {
      opening.current += 1;
    },
    [],
  );

  const recordRead = useCallback(
    async (opened: Article, ticket: number, staleRetries = 1): Promise<void> => {
      const live = () => opening.current === ticket;
      if (!live()) return;
      setRead("saving");
      try {
        await api.request("/library/reads", {
          method: "POST",
          body: { versionId: opened.versionId, articleKey: opened.key, readAt: readAt.current },
        });
        if (live()) setRead("recorded");
      } catch (error) {
        if (!live()) return;
        if (
          error instanceof ApiError &&
          error.status === 409 &&
          error.isProblemCode("TIME_ZONE_REQUIRED")
        ) {
          setRead("noZone");
          return;
        }
        if (
          error instanceof ApiError &&
          error.status === 409 &&
          error.isProblemCode("CONTENT_VERSION_STALE") &&
          staleRetries > 0
        ) {
          // A version was published after the article was opened: show it from the new version,
          // then record the read against that version (same opening, same timestamp).
          try {
            const fresh = await api.request<Article>(
              `/library/articles/${encodeURIComponent(opened.key)}`,
            );
            if (!live()) return;
            setArticle(fresh);
            await recordRead(fresh, ticket, staleRetries - 1);
          } catch (reloadError) {
            if (!live()) return;
            setRead("idle");
            setArticle(null);
            setHalt(libraryHalt(reloadError));
          }
          return;
        }
        const stop = libraryHalt(error);
        if (stop === "consent" || stop === "referral" || stop === "verify") {
          setRead("idle");
          setHalt(stop);
          return;
        }
        setRead("failed");
      }
    },
    [],
  );

  const accountId = me.accountId;
  const load = useCallback(async () => {
    opening.current += 1;
    const ticket = opening.current;
    readAt.current = new Date().toISOString(); // once per opening, reused by every retry
    setArticle(null);
    setLoading(true);
    setHalt(null);
    setRead("idle");
    try {
      const opened = await api.request<Article>(
        `/library/articles/${encodeURIComponent(articleKey)}`,
      );
      if (opening.current !== ticket) return;
      setArticle(opened);
      setLoading(false);
      await recordRead(opened, ticket);
    } catch (error) {
      if (opening.current !== ticket) return;
      setHalt(libraryHalt(error));
      setLoading(false);
    }
  }, [articleKey, accountId, recordRead]);

  useEffect(() => {
    if (me.emailVerified) void load();
    else opening.current += 1;
  }, [load, me.emailVerified]);

  return (
    <ParticipantShell me={me}>
      <div>
        <Link
          href="/participant/library"
          className="inline-flex min-h-[44px] items-center gap-2 rounded-pill border border-line bg-surface pe-4 ps-3 text-small font-medium text-ink hover:bg-surface2"
        >
          {icon("M9 6l6 6-6 6", "h-4 w-4")}
          {t("library.article.back")}
        </Link>
      </div>

      {!me.emailVerified ? (
        <LibraryGuest />
      ) : loading ? (
        <Loading label={t("common.loading")} />
      ) : halt || !article ? (
        <LibraryHaltView
          halt={halt ?? "error"}
          notFoundText={t("library.article.notFound")}
          onRetry={() => void load()}
        />
      ) : (
        <Card
          className="mx-auto flex w-full max-w-reading flex-col gap-5 sm:p-10"
          data-testid="article-reader"
        >
          <span className="self-start">
            <ExperimentalBadge label={t("common.experimental")} />
          </span>
          <h1 className="font-display text-h1 font-bold leading-tight text-ink">{article.title}</h1>
          <div className="flex flex-wrap items-center gap-2 text-caption text-ink2">
            <span className="rounded-pill bg-surface2 px-3 py-1">
              {t("library.article.minutes", { minutes: String(article.readingMinutes) })}
            </span>
            <span className="rounded-pill bg-surface2 px-3 py-1">
              {article.stage !== null
                ? t("library.article.stage", { stage: String(article.stage) })
                : t("library.article.allStages")}
            </span>
            {read === "recorded" ? (
              <span
                role="status"
                data-testid="read-recorded"
                className="rounded-pill bg-primarySoft px-3 py-1 text-primary"
              >
                {t("library.article.readRecorded")}
              </span>
            ) : null}
          </div>
          <hr className="border-line" />
          {read === "noZone" ? (
            <p className="text-small text-ink2" data-testid="read-no-zone">
              {t("library.article.noZone")}{" "}
              <Link className="font-semibold text-primary underline" href="/participant/tracking">
                {t("library.article.setZone")}
              </Link>
            </p>
          ) : null}
          {read === "failed" ? (
            <div className="flex flex-wrap items-center gap-3" data-testid="read-failed">
              <p className="text-small text-ink2" role="alert">
                {t("library.article.readFailed")}
              </p>
              <Button variant="secondary" onClick={() => void recordRead(article, opening.current)}>
                {t("common.retry")}
              </Button>
            </div>
          ) : null}
          {/* Reading measure: the larger body size on a loose line, one paragraph per thought. */}
          <div className="flex flex-col gap-5">
            {article.paragraphs.map((paragraph, idx) =>
              paragraph !== null ? (
                <p key={idx} className="text-body-lg leading-loose text-ink">
                  {paragraph}
                </p>
              ) : (
                <p
                  key={idx}
                  className="rounded-lg border border-dashed border-line bg-surface2 px-4 py-3 text-small text-ink2"
                >
                  {t("library.article.awaiting")}
                </p>
              ),
            )}
          </div>
          {read === "recorded" ? <NextArticle currentKey={article.key} /> : null}
          <hr className="border-line" />
          <Link
            href="/participant/library"
            className="inline-flex min-h-[48px] items-center gap-2 self-start rounded-pill bg-ink px-5 text-small font-semibold text-bg hover:opacity-90"
          >
            {icon("M9 6l6 6-6 6", "h-4 w-4")}
            {t("library.article.back")}
          </Link>
        </Card>
      )}
    </ParticipantShell>
  );
}
