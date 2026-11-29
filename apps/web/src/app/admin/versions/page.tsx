"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { hasPermission, type Schemas, type Problem } from "@masaha/contracts";
import { approvalItems } from "@masaha/assessment";
import { useSession } from "@/lib/session";
import { readCsrfCookie } from "@/lib/api";
import { AppShell } from "@/components/shell/AppShell";
import { ForbiddenNotice, ScreenGate } from "@/components/shell/ScreenState";
import { Button } from "@/components/ui/Button";
import { Card, Field, ExperimentalBadge } from "@/components/ui/Fields";
const root = "/api/admin/versions";
async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  match?: string,
): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    headers: {
      ...(method !== "GET" ? { "x-masaha-csrf": readCsrfCookie() ?? "" } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(match ? { "If-Match": `"${match}"` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw await res.json();
  return res.json();
}
const status = { draft: "مسودة", published: "منشور", retired: "متقاعد" };
const change = { added: "إضافة", changed: "تعديل", removed: "حذف" };
type List = Schemas["AssessmentVersionList"];
type Detail = Schemas["AssessmentVersionDetail"];
type Envelope = Schemas["VersionPayload"];
export default function VersionsPage() {
  const session = useSession(),
    me = session.status === "ready" ? session.me : null;
  const approve = hasPermission(me, "content.approve"),
    publish = hasPermission(me, "content.publish");
  const [list, setList] = useState<List>(),
    [detail, setDetail] = useState<Detail>(),
    [doc, setDoc] = useState<Envelope>(),
    [edit, setEdit] = useState(""),
    [id, setId] = useState(""),
    [against, setAgainst] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<Problem | null>(null),
    [validation, setValidation] = useState<Schemas["VersionValidation"]>(),
    [diff, setDiff] = useState<Schemas["VersionDiff"]>(),
    [message, setMessage] = useState("");
  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(
        e && typeof e === "object" && "status" in e
          ? (e as Problem)
          : { status: 400, title: "تعذّر تنفيذ الطلب", type: "about:blank" },
      );
    } finally {
      setBusy(false);
    }
  }, []);
  const refresh = useCallback(async () => {
    setList(await request<List>(root));
  }, []);
  useEffect(() => {
    if (approve || publish) void run(refresh);
  }, [approve, publish, refresh, run]);
  const select = async (version: string) => {
    const path = root + "/" + encodeURIComponent(version);
    const d = await request<Detail>(path);
    const p = await request<Envelope>(path + "/payload");
    if (d.contentHash !== p.contentHash)
      throw { status: 412, code: "VERSION_CHANGED", title: "تغيّر الإصدار" };
    setDetail(d);
    setDoc(p);
    setEdit(JSON.stringify(p.payload, null, 2));
    setAgainst(d.basedOnVersionId ?? "");
    setValidation(undefined);
    setDiff(undefined);
  };
  const preview = useMemo(() => (doc ? approvalItems(doc.payload) : new Map()), [doc]);
  const path = detail ? root + "/" + encodeURIComponent(detail.versionId) : "";
  const draft = detail?.status === "draft";
  const dirty = doc && edit !== JSON.stringify(doc.payload, null, 2);
  return (
    <AppShell me={me}>
      <h1 className="text-h1 font-bold">إصدارات التقييم</h1>
      <ScreenGate
        state={session}
        error={
          error && ([401, 403].includes(error.status) || error.code === "CONSENT_VERSION_STALE")
            ? error
            : null
        }
        onRetry={() => void run(refresh)}
      >
        {!approve && !publish ? (
          <ForbiddenNotice />
        ) : (
          <>
            {error && (
              <Card role="alert">
                <strong>
                  {error.code === "VERSION_CHANGED"
                    ? "تغيّر الإصدار. احتفظ بنسخة من تعديلاتك ثم أعد التحميل."
                    : error.code === "PUBLISH_BLOCKED"
                      ? "تعذّر النشر"
                      : error.title}
                </strong>{" "}
                <bdi>{error.code}</bdi>
                {error.detail && <p>{error.detail}</p>}
                {error.items?.map((k) => (
                  <div key={k}>
                    <bdi>{k}</bdi>
                  </div>
                ))}
                {detail && (
                  <Button disabled={busy} onClick={() => void run(() => select(detail.versionId))}>
                    إعادة تحميل الإصدار
                  </Button>
                )}
              </Card>
            )}
            {message && <p role="status">{message}</p>}
            <fieldset disabled={busy} className="min-w-0 space-y-4">
              <Card>
                <h2 className="text-h2">سجل الإصدارات</h2>
                {list && (
                  <p>
                    وضع النشر: {list.publishMode === "review" ? "المراجعة" : "المشاركون"} ·{" "}
                    <bdi>{list.publishMode}</bdi>
                  </p>
                )}
                <ul>
                  {list?.versions.map((v) => (
                    <li key={v.versionId}>
                      <Button variant="text" onClick={() => void run(() => select(v.versionId))}>
                        <bdi>{v.versionId}</bdi> · {status[v.status]}
                      </Button>
                    </li>
                  ))}
                </ul>
              </Card>
              {detail && doc && (
                <>
                  <Card>
                    <h2 className="text-h2">
                      <bdi>{detail.versionId}</bdi> · {status[detail.status]}
                    </h2>
                    {approve && (
                      <Button
                        variant="text"
                        onClick={() =>
                          void run(async () => {
                            const r = await fetch(
                              "/api/admin/comments/export?format=csv&assessmentVersionId=" +
                                encodeURIComponent(detail.versionId),
                            );
                            if (!r.ok) throw await r.json();
                            const url = URL.createObjectURL(await r.blob());
                            const link = document.createElement("a");
                            link.href = url;
                            link.download = "comments.csv";
                            link.click();
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                          })
                        }
                      >
                        تصدير تعليقات الإصدار
                      </Button>
                    )}
                    {approve && (
                      <form
                        className="space-y-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void run(async () => {
                            const v = await request<Detail>(root, "POST", {
                              versionId: id,
                              basedOnVersionId: detail.versionId,
                              payload: doc.payload,
                            });
                            await refresh();
                            await select(v.versionId);
                            setId("");
                          });
                        }}
                      >
                        <Field
                          id="new-version"
                          label="معرّف المسودة الجديدة"
                          value={id}
                          required
                          onChange={(e) => setId(e.target.value)}
                        />
                        <Button type="submit">إنشاء مسودة من الإصدار</Button>
                      </form>
                    )}
                  </Card>
                  <Card>
                    <h2 className="text-h2">مستند الإصدار</h2>
                    <label htmlFor="payload">المحتوى بصيغة JSON</label>
                    <textarea
                      dir="ltr"
                      id="payload"
                      className="block w-full rounded-md border border-line bg-surface2 p-3 text-small"
                      rows={10}
                      value={edit}
                      readOnly={!draft || !approve}
                      onChange={(e) => setEdit(e.target.value)}
                    />
                    {draft && approve && (
                      <Button
                        disabled={!dirty}
                        onClick={() =>
                          void run(async () => {
                            await request(
                              path + "/payload",
                              "PUT",
                              { payload: JSON.parse(edit) },
                              doc.contentHash,
                            );
                            await select(detail.versionId);
                            setMessage("حُفظت المسودة");
                          })
                        }
                      >
                        حفظ المسودة
                      </Button>
                    )}
                  </Card>
                  <Card>
                    <h2 className="text-h2">الفحص والمقارنة والنشر</h2>
                    <Button
                      variant="secondary"
                      disabled={!!dirty}
                      onClick={() =>
                        void run(async () =>
                          setValidation(await request(path + "/validate", "POST")),
                        )
                      }
                    >
                      فحص الإصدار
                    </Button>
                    {validation && (
                      <div role="status">
                        {validation.ok ? "اكتمل الفحص دون أخطاء" : "أخطاء في المستند"}
                        {[...validation.errors, ...validation.warnings].map((e, i) => (
                          <p key={i}>{e.message}</p>
                        ))}
                      </div>
                    )}
                    <label className="block" htmlFor="against">
                      المقارنة مع
                    </label>
                    <select
                      id="against"
                      value={against}
                      onChange={(e) => {
                        setAgainst(e.target.value);
                        setDiff(undefined);
                      }}
                    >
                      <option value="">اختر إصداراً</option>
                      {list?.versions
                        .filter((v) => v.versionId !== detail.versionId)
                        .map((v) => <option key={v.versionId}>{v.versionId}</option>)}
                    </select>
                    <Button
                      variant="text"
                      disabled={!against || !!dirty}
                      onClick={() =>
                        void run(async () =>
                          setDiff(
                            await request(path + "/diff?against=" + encodeURIComponent(against)),
                          ),
                        )
                      }
                    >
                      عرض الفروق
                    </Button>
                    {diff && (
                      <div>
                        {diff.changes.length === 0
                          ? "لا توجد فروق"
                          : diff.changes.map((c) => (
                              <details key={c.itemKey}>
                                <summary>
                                  {change[c.change]} · <bdi>{c.itemKey}</bdi>
                                </summary>
                                <dl className="break-all">
                                  {c.change === "changed" && c.fields?.length ? (
                                    <>
                                      <dt>الحقول المعدّلة</dt>
                                      <dd>
                                        {c.fields.map((f) => (
                                          <bdi key={f} className="ms-2">
                                            {f}
                                          </bdi>
                                        ))}
                                      </dd>
                                    </>
                                  ) : null}
                                  <dt>البصمة السابقة</dt>
                                  <dd>
                                    <bdi>{c.fromItemHash ?? "—"}</bdi>
                                  </dd>
                                  <dt>البصمة الحالية</dt>
                                  <dd>
                                    <bdi>{c.toItemHash ?? "—"}</bdi>
                                  </dd>
                                </dl>
                              </details>
                            ))}
                      </div>
                    )}
                    {draft && publish && (
                      <Button
                        disabled={!!dirty}
                        onClick={() =>
                          void run(async () => {
                            const result = await request<Schemas["PublishResult"]>(
                              path + "/publish",
                              "POST",
                              undefined,
                              doc.contentHash,
                            );
                            await refresh();
                            await select(detail.versionId);
                            setMessage(`تم النشر · عناصر تجريبية: ${result.experimentalItems}`);
                          })
                        }
                      >
                        نشر الإصدار
                      </Button>
                    )}
                  </Card>
                  <Card>
                    <h2 className="text-h2">اعتمادات العناصر</h2>
                    <ul className="divide-y divide-line">
                      {detail.items.map((i) => (
                        <li key={i.itemKey} className="py-2" data-item={i.itemKey}>
                          <details>
                            <summary className="cursor-pointer break-all">
                              <bdi>{i.itemKey}</bdi> ·{" "}
                              {i.approvalStatus === "approved" ? (
                                "معتمد"
                              ) : (
                                <ExperimentalBadge label="تجريبي" />
                              )}{" "}
                              {i.staleApproval ? " · اعتماد قديم" : ""}
                            </summary>
                            <pre
                              dir="auto"
                              className="whitespace-pre-wrap break-all bg-surface2 p-3"
                            >
                              {JSON.stringify(preview.get(i.itemKey), null, 2)}
                            </pre>
                            <bdi className="break-all text-caption">{i.itemHash}</bdi>
                            {i.staleApproval && (
                              <p className="break-all text-caption">
                                البصمة المعتمدة سابقاً: <bdi>{i.approvedItemHash}</bdi>
                              </p>
                            )}
                            {draft && approve && i.staleApproval && (
                              <Button
                                variant="text"
                                disabled={!!dirty}
                                onClick={() =>
                                  void run(async () => {
                                    await request(
                                      path + "/approvals/" + encodeURIComponent(i.itemKey),
                                      "PUT",
                                      { approved: false, itemHash: i.itemHash },
                                    );
                                    await select(detail.versionId);
                                  })
                                }
                              >
                                سحب الاعتماد القديم
                              </Button>
                            )}
                            {draft && approve && (
                              <Button
                                disabled={!!dirty}
                                variant="secondary"
                                onClick={() =>
                                  void run(async () => {
                                    await request(
                                      path + "/approvals/" + encodeURIComponent(i.itemKey),
                                      "PUT",
                                      {
                                        approved: i.approvalStatus !== "approved",
                                        itemHash: i.itemHash,
                                      },
                                    );
                                    await select(detail.versionId);
                                  })
                                }
                              >
                                {i.approvalStatus === "approved" ? "سحب الاعتماد" : "اعتماد العنصر"}
                              </Button>
                            )}
                          </details>
                        </li>
                      ))}
                    </ul>
                  </Card>
                </>
              )}
            </fieldset>
          </>
        )}
      </ScreenGate>
    </AppShell>
  );
}
