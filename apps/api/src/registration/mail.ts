import { Logger } from "@nestjs/common";
import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import type { AppConfig } from "../config";

/**
 * Mail delivery for the participant registration flow (ARENA-006a, D37/D38). Three transports:
 *
 * - `smtp`: real delivery through the Code & Canvas SMTP relay, always over TLS (implicit TLS on
 *   465 when SMTP_SECURE=true, STARTTLS otherwise — `requireTLS` so a server without STARTTLS
 *   fails the send instead of silently relaying in the clear). The password comes from
 *   `SMTP_PASSWORD_FILE` via the container entrypoint. Delivery is fire-and-forget after commit:
 *   the 202 is identical in shape and timing for both registration branches (code mail /
 *   existing-account notice), whether the relay answers fast, fails fast or stalls — the delivery
 *   itself ends within SMTP_SEND_DEADLINE_MS (5 s, end to end) via an abort signal.
 * - `log` (non-production only): writes the code to the API log, for local runs and e2e. The
 *   address is NEVER logged, in any environment.
 * - `none` (the production default): no delivery. `registerParticipant` and
 *   `resendParticipantCode` answer 503 EMAIL_UNAVAILABLE and store nothing.
 */

export type MailMessage =
  | { kind: "code"; code: string; to: string }
  | { kind: "notice"; to: string };

export interface MailTransport {
  /** false → the callers answer 503 EMAIL_UNAVAILABLE and store nothing. */
  readonly available: boolean;
  readonly name: "smtp" | "log" | "none";
  send(message: MailMessage): Promise<void>;
}

/** `a***@e***.com`: enough to confirm the mailbox, never the address itself. */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  const localHead = local.slice(0, 1) || "*";
  const labels = domain.split(".").filter(Boolean);
  const tld = labels.length > 1 ? labels[labels.length - 1] : "";
  const main = (labels.length > 1 ? labels[labels.length - 2] : labels[0]) ?? "";
  const mainHead = main.slice(0, 1) || "*";
  return `${localHead}***@${mainHead}***${tld ? `.${tld}` : ""}`;
}

export class LogMailTransport implements MailTransport {
  readonly available = true;
  readonly name = "log" as const;
  private readonly logger = new Logger("EmailCode");

  async send(message: MailMessage): Promise<void> {
    if (message.kind === "code") {
      // Greppable for e2e (`code=`); never includes the address.
      this.logger.log(`participant email verification code issued: code=${message.code}`);
      return;
    }
    this.logger.log("participant existing-account notice issued");
  }
}

export class NoneMailTransport implements MailTransport {
  readonly available = false;
  readonly name = "none" as const;

  async send(): Promise<void> {
    // Never reached: callers answer 503 before doing any work when this transport is in place.
    throw new Error("no mail transport is configured on this server");
  }
}

/**
 * The participant letters (D39: sent from the Code & Canvas mailbox, Arabic first). Draft copy by
 * the lead. They carry the product name رِفق (D1, owner 2026-11-29), which is neutral, and the
 * Code & Canvas sign-off the privacy notice promises; never what the participant answered, so a
 * shared inbox reveals nothing about the topic. Changing it needs no consent version (it is not
 * the privacy notice).
 */
export const PRODUCT_NAME = "رِفق";
/** The sender is the Code & Canvas mailbox (D39), so the sign-off names both. */
const SIGN_OFF = `${PRODUCT_NAME} · Code & Canvas`;

export function participantMail(message: MailMessage): { subject: string; text: string } {
  if (message.kind === "code") {
    return {
      subject: `رمز التأكيد — ${PRODUCT_NAME}`,
      text: [
        `رمز التأكيد: ${message.code}`,
        "",
        "الرمز صالح لمدة 15 دقيقة.",
        "إذا لم تطلب هذا الرمز فتجاهل هذه الرسالة.",
        "",
        SIGN_OFF,
      ].join("\n"),
    };
  }
  return {
    subject: `محاولة تسجيل ببريدك — ${PRODUCT_NAME}`,
    text: [
      "حاول أحدٌ إنشاء حساب بهذا البريد، وهو مسجّل لدينا بالفعل.",
      "إن كنت أنت فسجّل الدخول ببريدك وكلمة السر.",
      "إذا لم تكن أنت فتجاهل هذه الرسالة، فلم يتغير شيء في حسابك.",
      "",
      SIGN_OFF,
    ].join("\n"),
  };
}

/** End-to-end deadline for one SMTP send (D38): connect, TLS, auth and data together. */
export const SMTP_SEND_DEADLINE_MS = 5_000;

export interface SmtpOptions {
  host: string;
  port: number;
  /** true → implicit TLS (SMTPS, usually 465). false → STARTTLS enforced (`requireTLS`, usually 587). */
  secure: boolean;
  user: string;
  password: string;
  from: string;
  /**
   * PEM CA to trust in addition to (or instead of) the system store — for a private CA on the
   * relay. When unset, the public CA store is used and a self-signed relay certificate is refused.
   */
  tlsCa?: string;
}

export class SmtpMailTransport implements MailTransport {
  readonly available = true;
  readonly name = "smtp" as const;
  private readonly transporter: Transporter;

  constructor(
    private readonly opts: SmtpOptions,
    private readonly deadlineMs: number = SMTP_SEND_DEADLINE_MS,
  ) {
    this.transporter = nodemailer.createTransport({
      host: opts.host,
      port: opts.port,
      secure: opts.secure,
      // No STARTTLS, no mail: a relay that cannot do TLS fails the send instead of degrading.
      requireTLS: !opts.secure,
      auth: { user: opts.user, pass: opts.password },
      tls: {
        minVersion: "TLSv1.2",
        ...(opts.tlsCa ? { ca: opts.tlsCa } : {}),
      },
      // Per-phase bounds; the end-to-end bound is the abort signal in send() (SMTP_SEND_DEADLINE_MS).
      connectionTimeout: SMTP_SEND_DEADLINE_MS,
      greetingTimeout: SMTP_SEND_DEADLINE_MS,
      socketTimeout: SMTP_SEND_DEADLINE_MS,
    });
  }

  async send(message: MailMessage): Promise<void> {
    const { subject, text } = participantMail(message);
    await this.transporter.sendMail({
      from: this.opts.from,
      to: message.to,
      subject,
      text,
      // Quoted-printable keeps the ASCII parts (the code) readable in the raw message.
      textEncoding: "quoted-printable",
      // End-to-end deadline (D38): the SMTP transport honours the signal and closes its connection,
      // so a relay that trickles bytes (resetting the inactivity timeouts) cannot keep a send alive.
      signal: AbortSignal.timeout(this.deadlineMs),
    });
  }
}

/**
 * Builds the transport from config (D38). `log` is honourable only outside production (production
 * with `MAIL_TRANSPORT=log` is refused at startup by loadConfig, and so is production with `smtp`
 * and an incomplete SMTP config); production with no transport configured is `none`.
 */
export function mailTransportFor(config: AppConfig): MailTransport {
  if (
    config.mailTransport === "smtp" &&
    config.smtp.host &&
    config.smtp.user &&
    config.smtp.password &&
    config.mailFrom
  ) {
    return new SmtpMailTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      user: config.smtp.user,
      password: config.smtp.password,
      from: config.mailFrom,
      ...(config.smtpTlsCa ? { tlsCa: config.smtpTlsCa } : {}),
    });
  }
  if (config.mailTransport === "log" && config.nodeEnv !== "production") {
    return new LogMailTransport();
  }
  return new NoneMailTransport();
}
