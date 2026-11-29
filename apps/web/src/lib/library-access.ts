import { ApiError } from "@/lib/api";

/**
 * How a library screen answers a failed request (GPT on #39): the problem code decides, never the
 * status alone. A stale notice goes back to the consent screen, a referral stops the library (plan
 * content, contract 0.12.0-draft), 404 is "not found" (an article that is missing, unavailable or
 * not visible to the caller's faith), anything else is a retryable error.
 */
export type LibraryHalt = "consent" | "referral" | "verify" | "notFound" | "error";

export function libraryHalt(error: unknown): LibraryHalt {
  if (!(error instanceof ApiError)) return "error";
  if (error.status === 409 && error.isProblemCode("CONSENT_VERSION_STALE")) return "consent";
  if (error.status === 409 && error.isProblemCode("PATHWAY_REFERRAL_ACTIVE")) return "referral";
  if (error.status === 403 && error.isProblemCode("EMAIL_VERIFICATION_REQUIRED")) return "verify";
  if (error.status === 404) return "notFound";
  return "error";
}

/** What recording a read ended with; "recorded" only after the API answered 200 or 201. */
export type ReadState = "idle" | "saving" | "recorded" | "noZone" | "failed";
