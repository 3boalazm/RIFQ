"use client";

import { useParams } from "next/navigation";
import { KeyedArticleReader } from "@/components/participant/ArticleReaderScreen";
import { ParticipantGate, ParticipantSurface } from "@/components/participant/ParticipantStates";
import { useParticipantSession } from "@/lib/participant-session";

export default function ArticlePage() {
  return (
    <ParticipantSurface>
      <ArticleGate />
    </ParticipantSurface>
  );
}

function ArticleGate() {
  const params = useParams<{ articleKey: string }>();
  const state = useParticipantSession();
  const articleKey =
    typeof params?.articleKey === "string" ? decodeURIComponent(params.articleKey) : "";
  return (
    <ParticipantGate state={state}>
      {(me) => <KeyedArticleReader me={me} articleKey={articleKey} />}
    </ParticipantGate>
  );
}
