"use client";

import { useCallback, useEffect, useState } from "react";
import type { InviteSummary, Role } from "@masaha/contracts";
import { hasPermission } from "@masaha/contracts";
import { AppShell } from "@/components/shell/AppShell";
import { ForbiddenNotice, RequestFailure, ScreenGate } from "@/components/shell/ScreenState";
import { t } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { Card, EmptyState, Field, Loading } from "@/components/ui/Fields";
import { api, requestProblem, type Problem } from "@/lib/api";
import { useSession } from "@/lib/session";

/**
 * Screen 8 — invite administration. The role picker only offers what the caller may grant
 * (data-model §7): `role.grant.clinical` (owner) may invite clinical_approver/admin; an admin with
 * `invite.manage` may invite reviewers only. The server is the authority; this is just honest UI.
 */
export default function InvitesPage() {
  const session = useSession();
  const me = session.status === "ready" ? session.me : null;
  const [invites, setInvites] = useState<InviteSummary[] | null>(null);
  const canManage = hasPermission(me, "invite.manage");
  const [listError, setListError] = useState<Problem | null>(null);
  const [actionError, setActionError] = useState<Problem | null>(null);
  const [form, setForm] = useState<{ email: string; role: Role; expiresInDays: number }>({
    email: "",
    role: "reviewer",
    expiresInDays: 7,
  });
  const [issued, setIssued] = useState<{ inviteId: string; inviteUrl: string } | null>(null);
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed" | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!canManage) return;
    setListError(null);
    try {
      setInvites(await api.admin.invites.list());
    } catch (cause) {
      setListError(requestProblem(cause));
    }
  }, [canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  const grantable: Role[] = hasPermission(me, "role.grant.clinical")
    ? ["reviewer", "clinical_approver", "admin"]
    : ["reviewer"];

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canManage || busy) return;
    setBusy(true);
    setActionError(null);
    setIssued(null);
    setCopyStatus(null);
    try {
      const invite = await api.admin.invites.create(form);
      setIssued(invite);
      setForm({ ...form, email: "" });
      await load();
    } catch (cause) {
      setActionError(requestProblem(cause));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!issued) return;
    setCopyStatus(null);
    try {
      await navigator.clipboard.writeText(issued.inviteUrl);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  };

  const revoke = async (inviteId: string) => {
    if (!canManage || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.admin.invites.revoke(inviteId);
      if (issued?.inviteId === inviteId) {
        setIssued(null);
        setCopyStatus(null);
      }
      setInvites(
        (current) =>
          current?.map((invite) =>
            invite.inviteId === inviteId ? { ...invite, status: "revoked" } : invite,
          ) ?? null,
      );
      await load();
    } catch (cause) {
      setActionError(requestProblem(cause));
    } finally {
      setBusy(false);
    }
  };

  const accessError =
    actionError &&
    (actionError.status === 401 ||
      actionError.status === 403 ||
      (actionError.status === 409 && actionError.code === "CONSENT_VERSION_STALE"))
      ? actionError
      : null;

  return (
    <AppShell me={me}>
      <h1 className="text-h1 font-bold">{t("invites.title")}</h1>
      <p className="max-w-reading text-body text-ink2">{t("invites.intro")}</p>

      <ScreenGate state={session} error={listError ?? accessError} onRetry={() => void load()}>
        {!canManage ? (
          <ForbiddenNotice />
        ) : (
          <>
            {actionError ? <RequestFailure problem={actionError} /> : null}
            <Card>
              <h2 className="text-h2 font-semibold">{t("invites.issue")}</h2>
              <form className="mt-4 flex flex-col gap-4" onSubmit={create}>
                <Field
                  id="invite-email"
                  type="email"
                  label={t("invites.email")}
                  value={form.email}
                  onChange={(event) => setForm({ ...form, email: event.target.value })}
                  required
                  autoComplete="off"
                />
                <div className="flex flex-col gap-2">
                  <label htmlFor="invite-role" className="text-small font-medium text-ink">
                    {t("invites.role")}
                  </label>
                  <select
                    id="invite-role"
                    value={form.role}
                    onChange={(event) => setForm({ ...form, role: event.target.value as Role })}
                    className="min-h-[48px] rounded-md border border-line bg-surface2 px-4 text-body"
                  >
                    {grantable.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                  <p className="text-caption text-ink3">{t("invites.roleHint")}</p>
                </div>
                <Field
                  id="invite-expiry"
                  type="number"
                  min={1}
                  max={30}
                  label={t("invites.expires")}
                  value={String(form.expiresInDays)}
                  onChange={(event) =>
                    setForm({ ...form, expiresInDays: Number(event.target.value) || 7 })
                  }
                />
                <Button type="submit" disabled={busy} data-testid="create-invite">
                  {busy ? t("common.loading") : t("invites.issue")}
                </Button>
              </form>
              {issued ? (
                <div className="mt-4 rounded-md border border-line bg-surface2 p-3">
                  <p className="text-small text-ink2" role="status">
                    {t("invites.created")}
                  </p>
                  <p
                    dir="ltr"
                    className="mt-1 break-all text-caption text-ink"
                    data-testid="invite-url"
                  >
                    {issued.inviteUrl}
                  </p>
                  <Button
                    variant="secondary"
                    className="mt-3"
                    onClick={() => void copy()}
                    data-testid="copy-invite"
                  >
                    {t("common.copy")}
                  </Button>
                  {copyStatus ? (
                    <p className="mt-2 text-small" role="status">
                      {copyStatus === "copied"
                        ? t("invites.copy.copied")
                        : t("invites.copy.failed")}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </Card>

            <section aria-labelledby="invite-list-heading" className="flex flex-col gap-3">
              <h2 id="invite-list-heading" className="text-h2 font-semibold">
                {t("invites.list")}
              </h2>
              {invites === null ? (
                <Loading label={t("common.loading")} />
              ) : invites.length === 0 ? (
                <EmptyState title={t("invites.empty")} body={t("invites.intro")} />
              ) : (
                <ul className="flex flex-col gap-2" data-testid="invite-list">
                  {invites.map((invite) => (
                    <li key={invite.inviteId}>
                      <Card className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p dir="ltr" className="text-body text-ink">
                            {invite.emailMasked}
                          </p>
                          <p className="text-caption text-ink3">
                            {invite.role} · {t("invites.expiresAt")}:{" "}
                            {new Date(invite.expiresAt).toISOString().slice(0, 10)}
                          </p>
                        </div>
                        <span className="rounded-pill bg-surface2 px-3 py-1 text-caption text-ink2">
                          {
                            (
                              {
                                pending: t("invites.status.pending"),
                                accepted: t("invites.status.accepted"),
                                revoked: t("invites.status.revoked"),
                                expired: t("invites.status.expired"),
                              } satisfies Record<typeof invite.status, string>
                            )[invite.status]
                          }
                        </span>
                        {invite.status === "pending" ? (
                          <Button
                            variant="secondary"
                            disabled={busy}
                            data-testid="revoke-invite"
                            aria-label={`${t("invites.revoke")} · ${invite.emailMasked}`}
                            onClick={() => void revoke(invite.inviteId)}
                          >
                            {t("invites.revoke")}
                          </Button>
                        ) : null}
                      </Card>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </ScreenGate>
    </AppShell>
  );
}
