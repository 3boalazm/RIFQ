"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { components } from "@masaha/contracts";
import { ICONS, icon } from "@/components/participant/ParticipantShell";
import { api } from "@/lib/api";
import { t } from "@/lib/copy";

type Library = components["schemas"]["Library"];

/**
 * «المقال التالي» at the end of an article: the next available one in the library's own order.
 * It asks for the list only after the read was recorded, renders nothing while it waits or if the
 * list cannot be read, and its title is the server's.
 */
export function NextArticle({ currentKey }: { currentKey: string }) {
  const [next, setNext] = useState<{ key: string; title: string } | null>(null);

  useEffect(() => {
    let live = true;
    api
      .request<Library>("/library")
      .then((library) => {
        const articles = library?.articles ?? [];
        const index = articles.findIndex((article) => article.key === currentKey);
        const found = index < 0 ? undefined : articles.slice(index + 1).find((a) => a.available);
        if (live && found) setNext({ key: found.key, title: found.title });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [currentKey]);

  if (!next) return null;
  return (
    <Link
      href={`/participant/library/${encodeURIComponent(next.key)}`}
      className="flex min-h-[64px] items-center gap-3 rounded-lg bg-surface2 p-4 text-ink hover:bg-primarySoft"
      data-testid="next-article"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-caption text-ink2">{t("library.article.next")}</span>
        <span className="font-display text-h3 font-semibold">{next.title}</span>
      </span>
      <span className="text-primary">{icon(ICONS.arrow, "h-5 w-5")}</span>
    </Link>
  );
}
