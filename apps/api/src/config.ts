/**
 * Runtime configuration. Every secret is supplied as `<NAME>_FILE` and read into `<NAME>`
 * by the container entrypoint (deploy/api-entrypoint.sh) — never from a committed file.
 */
export interface AppConfig {
  port: number;
  appVersion: string;
  nodeEnv: string;
  reviewBuild: boolean;
  /**
   * The local deletion operation journal (contract 0.15.1-draft): a file on the data volume.
   * Deletion is enabled only with it AND an owner-provided off-host ledger store (D51).
   */
  deletionJournal: string | undefined;
  /** How often a failed deletion-ledger reconciliation is retried. */
  deletionReconcileRetryMs: number;
  publicBaseUrl: string;
  databaseUrl: string;
  /** Session cookie signing/derivation secret (from SESSION_SECRET_FILE). */
  sessionSecret: string;
  /**
   * HMAC key for the participant registration email codes and the address hashes in the
   * issuance ledger (from EMAIL_CODE_KEY_FILE). Production refuses to start without it.
   */
  emailCodeKey: string;
  /** ARENA-012b: base64 of 32 bytes; the identity fields are encrypted with it (field-crypto.ts). */
  fieldEncryptionKey: string;
  /**
   * How `registerParticipant`/`resendParticipantCode` deliver mail (ARENA-006a, D38):
   * - `smtp`: the Code & Canvas SMTP relay, always over TLS — for production, once the owner
   *   approves the domain. Requires the SMTP_* variables below (password from SMTP_PASSWORD_FILE).
   * - `log`: the code goes to the API log (non-production only — local runs and e2e);
   * - `none`: no transport — those operations answer 503 EMAIL_UNAVAILABLE and store nothing.
   * Production without MAIL_TRANSPORT is `none`. `log` is refused in production, and production
   * with `smtp` but an incomplete SMTP config refuses to start (D38).
   */
  mailTransport: "smtp" | "log" | "none";
  /**
   * SMTP settings (D38). Non-secrets come from the environment; the password arrives via
   * SMTP_PASSWORD, which the container entrypoint fills from SMTP_PASSWORD_FILE.
   * `host`/`user`/`password` are optional at the type level only so local dev can leave them
   * unset — `loadConfig` refuses to start with `smtp` and any of them missing (D38).
   */
  smtp: {
    host?: string;
    /** Defaults to 465 with SMTP_SECURE=true, 587 otherwise; SMTP_PORT overrides. */
    port: number;
    /** true → implicit TLS (SMTPS). false → STARTTLS enforced (requireTLS). */
    secure: boolean;
    user?: string;
    password?: string;
  };
  /**
   * The From address for mail (D38/D39). Example only, never a real credential:
   * `support@codeandcanvas.net`. Required when MAIL_TRANSPORT=smtp.
   */
  mailFrom?: string;
  /**
   * Optional PEM CA for the relay (private CAs). When unset the public CA store is used, so a
   * relay with a self-signed certificate is refused rather than silently trusted.
   */
  smtpTlsCa?: string;
  /** Sessions expire after this many hours of inactivity-free lifetime. */
  sessionTtlHours: number;
  /** ARENA-012b: a session unused this long ends, whatever its absolute expiry. */
  sessionIdleMinutes: number;
  /** Rate limits (requests per window) for unauthenticated endpoints. */
  loginRateLimit: { windowMs: number; max: number };
  inviteRateLimit: { windowMs: number; max: number };
  /** Guest session creation per client address (ARENA-006a). */
  guestRateLimit: { windowMs: number; max: number };
  /** Registration issuances per client address (ARENA-006a). */
  registrationRateLimit: { windowMs: number; max: number };
}

export const CONFIG = "MASAHA_CONFIG";

/** Development-only fallbacks. Production must supply the file-backed secrets (compose.yaml). */
const DEV_SESSION_SECRET = "dev-only-not-secret-dev-only-not-secret";
// Labelled like DEV_SESSION_SECRET: this fallback is for local development and tests ONLY.
const DEV_EMAIL_CODE_KEY = "dev-only-not-secret-email-code-dev-only-not-secret";
/** Development and tests only: base64 of 32 fixed bytes. Production refuses to start without its own. */
export const DEV_FIELD_ENCRYPTION_KEY = Buffer.from("dev-only-not-secret-field-key-32").toString(
  "base64",
);
const DEV_DATABASE_URL =
  "postgresql://masaha_dev:dev-only-not-secret@127.0.0.1:55432/masaha_dev?schema=public";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const isProd = (env.NODE_ENV ?? "development") === "production";
  const reviewBuild = (env.REVIEW_BUILD ?? "true").toLowerCase() !== "false";

  if (isProd && !env.SESSION_SECRET) {
    throw new Error("SESSION_SECRET is required in production (provide SESSION_SECRET_FILE)");
  }
  if (isProd && !env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required in production (provide DATABASE_URL_FILE)");
  }
  if (isProd && !env.FIELD_ENCRYPTION_KEY) {
    throw new Error(
      "FIELD_ENCRYPTION_KEY is required in production (provide FIELD_ENCRYPTION_KEY_FILE)",
    );
  }
  if (isProd && !env.EMAIL_CODE_KEY) {
    throw new Error("EMAIL_CODE_KEY is required in production (provide EMAIL_CODE_KEY_FILE)");
  }
  // Session limits (ARENA-012b): whole numbers; the idle window fits inside the absolute one.
  const sessionTtlHours = Number(env.SESSION_TTL_HOURS ?? 12);
  const sessionIdleMinutes = Number(env.SESSION_IDLE_MINUTES ?? 30);
  if (!Number.isInteger(sessionTtlHours) || sessionTtlHours < 1 || sessionTtlHours > 24 * 30) {
    throw new Error("SESSION_TTL_HOURS must be a whole number of hours from 1 to 720");
  }
  if (
    !Number.isInteger(sessionIdleMinutes) ||
    sessionIdleMinutes < 1 ||
    sessionIdleMinutes > sessionTtlHours * 60
  ) {
    throw new Error("SESSION_IDLE_MINUTES must be a whole number from 1 to SESSION_TTL_HOURS × 60");
  }
  const mailTransportEnv = (env.MAIL_TRANSPORT ?? "").trim().toLowerCase();
  if (mailTransportEnv && !["smtp", "log", "none"].includes(mailTransportEnv)) {
    throw new Error(`MAIL_TRANSPORT must be "smtp", "log" or "none", got "${mailTransportEnv}"`);
  }
  // A log transport is allowed outside production only (D37/D38).
  if (isProd && mailTransportEnv === "log") {
    throw new Error("MAIL_TRANSPORT=log is not allowed in production");
  }
  // Development and tests default to the log transport (local runs and e2e read the code from
  // the log); production with no transport configured is `none`.
  const mailTransport = (mailTransportEnv || (isProd ? "none" : "log")) as "smtp" | "log" | "none";

  const smtpSecureEnv = (env.SMTP_SECURE ?? "").trim().toLowerCase();
  if (smtpSecureEnv && smtpSecureEnv !== "true" && smtpSecureEnv !== "false") {
    throw new Error(`SMTP_SECURE must be "true" or "false", got "${smtpSecureEnv}"`);
  }
  const smtpSecure = smtpSecureEnv === "true";
  const smtpPortRaw = (env.SMTP_PORT ?? "").trim();
  const smtpPort = smtpPortRaw ? Number(smtpPortRaw) : smtpSecure ? 465 : 587;
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    throw new Error(`SMTP_PORT must be an integer between 1 and 65535, got "${smtpPortRaw}"`);
  }
  const smtp = {
    host: env.SMTP_HOST?.trim() || undefined,
    port: smtpPort,
    secure: smtpSecure,
    user: env.SMTP_USER?.trim() || undefined,
    // SMTP_PASSWORD is mapped from SMTP_PASSWORD_FILE by the container entrypoint.
    password: env.SMTP_PASSWORD || undefined,
  };
  const mailFrom = env.MAIL_FROM?.trim() || undefined;
  const smtpTlsCa = env.SMTP_TLS_CA?.trim() || undefined;
  // D38: a half-configured SMTP relay must not start and silently 503 — or worse, send — later.
  // Applies in every environment; production is not special-cased beyond MAIL_TRANSPORT itself.
  if (mailTransport === "smtp") {
    const missing: string[] = [];
    if (!smtp.host) missing.push("SMTP_HOST");
    if (!smtp.user) missing.push("SMTP_USER");
    if (!smtp.password) missing.push("SMTP_PASSWORD (provide SMTP_PASSWORD_FILE)");
    if (!mailFrom) missing.push("MAIL_FROM");
    if (missing.length > 0) {
      throw new Error(`MAIL_TRANSPORT=smtp requires ${missing.join(", ")} — refusing to start`);
    }
  }

  return {
    port: Number(env.PORT ?? 3001),
    // APP_VERSION is the immutable image tag (git SHA or release tag); see deploy/env.example.
    appVersion: env.APP_VERSION ?? "dev",
    nodeEnv: env.NODE_ENV ?? "development",
    reviewBuild,
    deletionJournal: env.MASAHA_DELETION_JOURNAL?.trim() || undefined,
    deletionReconcileRetryMs: Number(env.DELETION_RECONCILE_RETRY_MS ?? 5000),
    publicBaseUrl: env.PUBLIC_BASE_URL ?? "http://127.0.0.1:3000",
    databaseUrl: env.DATABASE_URL ?? DEV_DATABASE_URL,
    sessionSecret: env.SESSION_SECRET ?? DEV_SESSION_SECRET,
    emailCodeKey: env.EMAIL_CODE_KEY ?? DEV_EMAIL_CODE_KEY,
    fieldEncryptionKey: env.FIELD_ENCRYPTION_KEY ?? DEV_FIELD_ENCRYPTION_KEY,
    mailTransport,
    smtp,
    ...(mailFrom ? { mailFrom } : {}),
    ...(smtpTlsCa ? { smtpTlsCa } : {}),
    sessionTtlHours,
    sessionIdleMinutes,
    loginRateLimit: { windowMs: 15 * 60_000, max: 10 },
    inviteRateLimit: { windowMs: 60 * 60_000, max: 20 },
    guestRateLimit: { windowMs: 60 * 60_000, max: 20 },
    registrationRateLimit: { windowMs: 60 * 60_000, max: 20 },
  };
}
