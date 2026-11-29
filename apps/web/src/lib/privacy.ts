import { api } from "@/lib/api";

/**
 * The privacy block (contract 0.15.1-draft, D50/D51). The export is saved straight to a file
 * through a temporary object URL (revoked right after): nothing of it is kept in the page or in
 * browser storage. The delete's password lives only in the form until it is sent.
 */
export type ExportOutcome = "done" | "limited" | "failed";

export async function downloadMyData(): Promise<ExportOutcome> {
  let response: Response;
  try {
    response = await fetch("/api/participant/data-export", {
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return "failed";
  }
  if (response.status === 429) return "limited";
  if (!response.ok) return "failed";
  const blob = await response.blob();
  const href = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = href;
    link.download = "export.json";
    link.rel = "noreferrer";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(href), 0);
  }
  return "done";
}

export const privacyApi = {
  deleteAccount: (password: string | null) =>
    api.request<void>("/participant/account/delete", {
      method: "POST",
      body: password === null ? { confirm: true } : { confirm: true, password },
    }),
};
