import type {
  ReportShare,
  ReportShareCreated,
  ReportShareList,
  SharedReport,
  TherapistReport,
} from "@masaha/contracts";
import { api } from "@/lib/api";

/**
 * The therapist report and its share links (ARENA-011, contract 0.14.0-draft). Nothing here is
 * kept in browser storage: the report is read on every visit, and a share token lives only in the
 * component that just created it (it is shown once) or the shared page that read it from the URL.
 */
export const SHARE_LIFETIMES = [1, 7, 14, 30] as const;
export const DEFAULT_LIFETIME = 7;

export const reportApi = {
  get: () => api.request<TherapistReport>("/participant/report"),
  shares: () => api.request<ReportShareList>("/participant/report/shares"),
  create: (expiresInDays: number) =>
    api.request<ReportShareCreated>("/participant/report/shares", {
      method: "POST",
      body: { expiresInDays },
    }),
  revoke: (shareId: string) =>
    api.request<ReportShare>(`/participant/report/shares/${encodeURIComponent(shareId)}`, {
      method: "DELETE",
    }),
};

/** The share link: the token rides in the fragment, which never reaches a server or a log. */
export function shareLink(token: string): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}/shared#${token}`;
}

/** Saves a PDF response as `report.pdf` through a temporary object URL (revoked right after). */
export async function downloadPdf(response: Response): Promise<void> {
  if (!response.ok) throw new Error(String(response.status));
  const blob = await response.blob();
  const href = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = href;
    link.download = "report.pdf";
    link.rel = "noreferrer";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(href), 0);
  }
}

/** The participant's own PDF (same origin, session cookie; a GET needs no CSRF header). */
export async function downloadOwnPdf(): Promise<void> {
  await downloadPdf(
    await fetch("/api/participant/report/pdf", { credentials: "same-origin", cache: "no-store" }),
  );
}

export type SharedRead =
  | { kind: "ok"; shared: SharedReport }
  | { kind: "unavailable" }
  | { kind: "limited" }
  | { kind: "error" };

/** A shared read: no session at all (`credentials: "omit"`), the token in the POST body only. */
export async function readShared(token: string): Promise<SharedRead> {
  try {
    const response = await fetch("/api/shared/report", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (response.status === 200)
      return { kind: "ok", shared: (await response.json()) as SharedReport };
    if (response.status === 404 || response.status === 400) return { kind: "unavailable" };
    if (response.status === 429) return { kind: "limited" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export async function downloadSharedPdf(token: string): Promise<void> {
  await downloadPdf(
    await fetch("/api/shared/report/pdf", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    }),
  );
}
