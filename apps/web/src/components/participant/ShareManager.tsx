"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReportShare } from "@masaha/contracts";
import { formatDateTime } from "@masaha/i18n";
import { ApiError } from "@/lib/api";
import { t } from "@/lib/copy";
import { DEFAULT_LIFETIME, reportApi, SHARE_LIFETIMES, shareLink } from "@/lib/report";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Fields";
import { chip, n } from "@/components/participant/TrackingForms";

/**
 * Creating a share link (ARENA-011). The participant is told first that the link shows the live
 * summary until it expires or is revoked (D48). The token comes back once: it is shown once, kept
 * only in this component's state, and dropped when the component unmounts or another link is made.
 */
export function ShareCreator({ onCreated }: { onCreated: () => void }) {
  const [days, setDays] = useState<number>(DEFAULT_LIFETIME);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    setLink(null);
    setCopied(false);
    try {
      const created = await reportApi.create(days);
      setLink(shareLink(created.token));
      onCreated();
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.isProblemCode("SHARE_LIMIT_REACHED")
          ? t("report.share.limit")
          : t("report.share.failed"),
      );
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Card data-testid="share-creator">
      <h2 className="font-display text-h3 font-bold text-ink">{t("report.share.title")}</h2>
      <p className="mt-2 text-body text-ink2" data-testid="share-notice">
        {t("report.share.notice")}
      </p>
      <fieldset className="mt-3">
        <legend className="text-small font-medium text-ink2">{t("report.share.lifetime")}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {SHARE_LIFETIMES.map((option) => (
            <label key={option} className={chip(days === option)}>
              <input
                type="radio"
                name="share-lifetime"
                value={option}
                checked={days === option}
                onChange={() => setDays(option)}
                className="sr-only"
              />
              {t("report.share.days").replace("{days}", n(option))}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-4">
        <Button onClick={() => void create()} disabled={busy} data-testid="share-create">
          {busy ? t("common.loading") : t("report.share.create")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-small text-danger" data-testid="share-error">
          {error}
        </p>
      )}
      {link && (
        <div className="mt-4 rounded-md bg-surface2 p-3" data-testid="share-link-once">
          <p className="text-small text-ink2">{t("report.share.created")}</p>
          <p
            dir="ltr"
            className="mt-2 break-all text-left font-mono text-small text-ink"
            data-testid="share-link"
          >
            {link}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <Button variant="secondary" onClick={() => void copy()}>
              {t("report.share.copy")}
            </Button>
            {copied && (
              <span role="status" className="text-small text-ink2">
                {t("report.share.copied")}
              </span>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

/** The caller's share links with their state, reads and a confirmed revoke. */
export function ShareList({ refresh }: { refresh?: unknown }) {
  const [shares, setShares] = useState<ReportShare[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const list = await reportApi.shares();
      if (ticket !== latest.current) return;
      setShares(list.shares);
      setFailed(false);
    } catch {
      if (ticket === latest.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refresh]);

  const revoke = async (shareId: string) => {
    setBusy(shareId);
    try {
      await reportApi.revoke(shareId);
      setConfirming(null);
      await load();
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  const now = Date.now();
  const state = (share: ReportShare) =>
    share.revokedAt
      ? t("report.shares.revoked")
      : Date.parse(share.expiresAt) <= now
        ? t("report.shares.expired")
        : t("report.shares.active");
  const active = (share: ReportShare) => !share.revokedAt && Date.parse(share.expiresAt) > now;

  return (
    <Card data-testid="share-list">
      <h2 className="font-display text-h3 font-bold text-ink">{t("report.shares.title")}</h2>
      {failed && (
        <p role="alert" className="mt-3 text-small text-danger">
          {t("report.shares.failed")}
        </p>
      )}
      {shares && shares.length === 0 && (
        <p className="mt-3 text-body text-ink2">{t("report.shares.empty")}</p>
      )}
      {shares && shares.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2">
          {shares.map((share) => (
            <li
              key={share.shareId}
              className="rounded-md bg-surface2 p-3"
              data-testid="share-item"
              data-state={active(share) ? "active" : "inactive"}
            >
              <p className="text-body font-semibold text-ink">{state(share)}</p>
              <p className="text-small text-ink2">
                {t("report.shares.expires").replace("{date}", share.expiresAt.slice(0, 10))} ·{" "}
                {t("report.shares.opened").replace("{count}", n(share.accessCount))}
              </p>
              <p className="text-small text-ink2" data-testid="share-last-opened">
                {share.lastAccessedAt
                  ? t("report.shares.lastOpened").replace(
                      "{date}",
                      formatDateTime(share.lastAccessedAt, "ar"),
                    )
                  : t("report.shares.neverOpened")}
              </p>
              {active(share) &&
                (confirming === share.shareId ? (
                  <div className="mt-2 flex gap-2">
                    <Button
                      variant="primary"
                      disabled={busy === share.shareId}
                      onClick={() => void revoke(share.shareId)}
                    >
                      {t("report.shares.confirm")}
                    </Button>
                    <Button variant="secondary" onClick={() => setConfirming(null)}>
                      {t("report.shares.cancel")}
                    </Button>
                  </div>
                ) : (
                  <div className="mt-2">
                    <Button
                      variant="secondary"
                      onClick={() => setConfirming(share.shareId)}
                      data-testid="share-revoke"
                    >
                      {t("report.shares.revoke")}
                    </Button>
                  </div>
                ))}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
