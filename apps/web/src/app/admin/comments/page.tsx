"use client";
import { useCallback, useEffect, useState } from "react";
import { hasPermission, type Problem, type ReviewComment } from "@masaha/contracts";
import { AppShell } from "@/components/shell/AppShell";
import { ForbiddenNotice, ScreenGate } from "@/components/shell/ScreenState";
import { Card, Field, Loading } from "@/components/ui/Fields";
import { useSession } from "@/lib/session";

export default function ReviewerComments() {
  const session = useSession(),
    me = session.status === "ready" ? session.me : null;
  const allowed = hasPermission(me, "content.approve");
  const [rows, setRows] = useState<ReviewComment[] | null>(null),
    [error, setError] = useState<Problem | null>(null);
  const [version, setVersion] = useState(""),
    [item, setItem] = useState(""),
    [author, setAuthor] = useState("");
  const load = useCallback(async () => {
    if (!allowed) return;
    setError(null);
    try {
      const response = await fetch("/api/admin/comments/export?format=json", { cache: "no-store" });
      if (!response.ok) {
        setError(await response.json());
        return;
      }
      setRows(await response.json());
    } catch {
      setError({ type: "about:blank", status: 503, title: "تعذّر تحميل التعليقات" });
    }
  }, [allowed]);
  useEffect(() => {
    void load();
  }, [load]);
  const filtered = rows?.filter(
    (r) =>
      r.assessmentVersionId.includes(version.trim()) &&
      r.itemKey.includes(item.trim()) &&
      r.authorId.includes(author.trim()),
  );
  return (
    <AppShell me={me}>
      <h1 className="text-h1 font-bold">تعليقات المراجعين</h1>
      <ScreenGate state={session} error={error} onRetry={() => void load()}>
        {!allowed ? (
          <ForbiddenNotice />
        ) : (
          <>
            <Card className="grid gap-4 sm:grid-cols-3">
              <Field
                id="version"
                label="الإصدار"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
              />
              <Field
                id="item"
                label="العنصر"
                value={item}
                onChange={(e) => setItem(e.target.value)}
              />
              <Field
                id="reviewer"
                label="المراجع"
                hint="معرّف الحساب"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
              />
            </Card>
            {!filtered ? (
              <Loading label="جارٍ تحميل التعليقات" />
            ) : !filtered.length ? (
              <p role="status">لا توجد تعليقات مطابقة.</p>
            ) : (
              <ul className="space-y-3">
                {filtered.map((c) => (
                  <li data-testid="export-comment" key={c.commentId}>
                    <Card className="break-words">
                      <p className="whitespace-pre-wrap">{c.body}</p>
                      <dl className="mt-2 break-all text-small text-ink2">
                        {[
                          ["الإصدار", c.assessmentVersionId],
                          ["العنصر", c.itemKey],
                          ["المراجع", c.authorId],
                        ].map(([label, value]) => (
                          <div key={label}>
                            <dt className="inline">{label}: </dt>
                            <dd className="inline">
                              <bdi>{value}</bdi>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </ScreenGate>
    </AppShell>
  );
}
