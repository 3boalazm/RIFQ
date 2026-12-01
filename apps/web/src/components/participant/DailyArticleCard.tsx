"use client";

import Link from "next/link";
import { SceneImage } from "@/components/participant/SceneImage";
import { useEffect, useState } from "react";
import type { Me, components } from "@masaha/contracts";
import { Card, ExperimentalBadge } from "@/components/ui/Fields";
import { api } from "@/lib/api";
import { t } from "@/lib/copy";

type DailyArticle = components["schemas"]["DailyArticle"];

export function DailyArticleCard({ me }: { me: Me }) {
  const [daily, setDaily] = useState<DailyArticle | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!me.emailVerified) return;
    let active = true;
    api
      .request<DailyArticle>("/library/daily")
      .then((res) => {
        if (active) setDaily(res);
      })
      .catch(() => {
        if (active) setHidden(true);
      });
    return () => {
      active = false;
    };
  }, [me.emailVerified]);

  if (!me.emailVerified || hidden || !daily) return null;

  return (
    <Card
      className="grid grid-cols-[minmax(0,1fr)_88px] items-center gap-4 sm:grid-cols-[minmax(0,1fr)_180px] sm:gap-6"
      data-testid="daily-article-card"
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-h3 font-bold text-ink">{t("library.daily.title")}</h2>
          <ExperimentalBadge label={t("common.experimental")} />
        </div>
        {daily.localDate === null ? (
          <p className="text-small text-ink2">{t("library.daily.noZone")}</p>
        ) : daily.article === null ? (
          <p className="text-small text-ink2">{t("library.daily.none")}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-body font-semibold text-ink" data-testid="daily-article-title">
              {daily.article.title}
            </p>
            <div className="flex flex-wrap items-center gap-3 text-small text-ink2">
              <span>
                {t("library.article.minutes", { minutes: String(daily.article.readingMinutes) })}
              </span>
              <span>
                {daily.article.stage !== null
                  ? t("library.article.stage", { stage: String(daily.article.stage) })
                  : t("library.article.allStages")}
              </span>
            </div>
            <div className="pt-1">
              <Link
                href={`/participant/library/${encodeURIComponent(daily.article.key)}`}
                className="inline-flex min-h-[44px] items-center justify-center rounded-pill bg-primary px-5 py-2 text-small font-semibold text-onPrimary hover:opacity-95"
              >
                {t("library.daily.open")}
              </Link>
            </div>
          </div>
        )}
      </div>
      <SceneImage src="/images/library-peak.webp" className="h-[88px] !rounded-xl sm:h-36" />
    </Card>
  );
}
