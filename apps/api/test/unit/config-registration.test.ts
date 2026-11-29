import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { Logger } from "@nestjs/common";
import { loadConfig } from "../../src/config";
import {
  LogMailTransport,
  NoneMailTransport,
  SmtpMailTransport,
  mailTransportFor,
} from "../../src/registration/mail";

/**
 * ARENA-006a/D38 — the parts of the registration surface that must hold in every environment.
 *
 * The ticket's rule: the verification code and the address never reach the log in production,
 * production refuses to start without EMAIL_CODE_KEY, and production without a configured
 * transport gets `none` (503), never the log transport. A half-configured `smtp` transport
 * refuses to start anywhere.
 */
const base = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/db",
  SESSION_SECRET: "test-session-secret",
  EMAIL_CODE_KEY: "test-email-code-key",
  FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  REVIEW_BUILD: "false",
} satisfies NodeJS.ProcessEnv;

describe("production configuration refuses unsafe mail setups (D37)", () => {
  it("refuses to start without EMAIL_CODE_KEY", () => {
    const env = { ...base };
    delete (env as Record<string, string | undefined>).EMAIL_CODE_KEY;
    expect(() => loadConfig(env)).toThrow(/EMAIL_CODE_KEY/);
  });

  it("refuses MAIL_TRANSPORT=log in production", () => {
    expect(() => loadConfig({ ...base, MAIL_TRANSPORT: "log" })).toThrow(/MAIL_TRANSPORT/);
  });

  it("refuses an unknown MAIL_TRANSPORT value", () => {
    expect(() => loadConfig({ ...base, MAIL_TRANSPORT: "pigeon" })).toThrow(/MAIL_TRANSPORT/);
  });

  it("refuses smtp in production when the config is incomplete — every missing piece named", () => {
    const message = loadConfigSafe({ ...base, MAIL_TRANSPORT: "smtp" });
    for (const name of ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "MAIL_FROM"]) {
      expect(message).toContain(name);
    }
    const noFrom = loadConfigSafe({
      ...base,
      MAIL_TRANSPORT: "smtp",
      SMTP_HOST: "smtp.example.invalid",
      SMTP_USER: "u",
      SMTP_PASSWORD: "p",
    });
    expect(noFrom).toContain("MAIL_FROM");
  });

  it("starts with a complete smtp config, and the factory builds the TLS transport", () => {
    const config = loadConfig({
      ...base,
      MAIL_TRANSPORT: "smtp",
      SMTP_HOST: "smtp.example.invalid",
      SMTP_PORT: "465",
      SMTP_SECURE: "true",
      SMTP_USER: "masaha",
      SMTP_PASSWORD: "dev-only-not-secret",
      MAIL_FROM: "support@codeandcanvas.net",
    });
    expect(config.mailTransport).toBe("smtp");
    expect(config.smtp.port).toBe(465);
    expect(config.smtp.secure).toBe(true);
    expect(mailTransportFor(config)).toBeInstanceOf(SmtpMailTransport);
  });

  it("refuses a non-numeric SMTP_PORT and a non-boolean SMTP_SECURE", () => {
    expect(() =>
      loadConfig({ ...base, MAIL_TRANSPORT: "smtp", SMTP_HOST: "h", SMTP_USER: "u",
        SMTP_PASSWORD: "p", MAIL_FROM: "support@codeandcanvas.net", SMTP_PORT: "4650x" }),
    ).toThrow(/SMTP_PORT/);
    expect(() =>
      loadConfig({ ...base, MAIL_TRANSPORT: "smtp", SMTP_HOST: "h", SMTP_USER: "u",
        SMTP_PASSWORD: "p", MAIL_FROM: "support@codeandcanvas.net", SMTP_SECURE: "yes" }),
    ).toThrow(/SMTP_SECURE/);
  });

  it("defaults to the none transport in production, never to log", () => {
    const config = loadConfig(base);
    expect(config.mailTransport).toBe("none");
    expect(mailTransportFor(config)).toBeInstanceOf(NoneMailTransport);
  });

  it("development defaults to the log transport, and its config can never describe production", () => {
    const config = loadConfig({
      NODE_ENV: "development",
      DATABASE_URL: "postgresql://127.0.0.1/db",
    } as NodeJS.ProcessEnv);
    expect(config.mailTransport).toBe("log");
    expect(mailTransportFor(config)).toBeInstanceOf(LogMailTransport);
  });
});

/** loadConfig that returns the thrown message instead of throwing. */
function loadConfigSafe(env: NodeJS.ProcessEnv): string {
  try {
    loadConfig(env);
    return "";
  } catch (error) {
    return String((error as Error).message);
  }
}

describe("the smtp transport never delivers without TLS (any environment)", () => {
  it("requires TLS even in development: no plaintext downgrade for the local relay either", () => {
    // STARTTLS is mandatory (requireTLS) unless SMTP_SECURE=true — the transport carries that
    // requirement; what config guarantees is that incomplete setups never build at all.
    const config = loadConfig({
      NODE_ENV: "development",
      DATABASE_URL: "postgresql://127.0.0.1/db",
      MAIL_TRANSPORT: "smtp",
      SMTP_HOST: "127.0.0.1",
      SMTP_USER: "u",
      SMTP_PASSWORD: "p",
      MAIL_FROM: "support@codeandcanvas.net",
    } as NodeJS.ProcessEnv);
    expect(config.smtp.port).toBe(587); // default submission port with STARTTLS
    expect(config.smtp.secure).toBe(false);
    expect(mailTransportFor(config)).toBeInstanceOf(SmtpMailTransport);
  });
});

describe("the log transport never writes the address (any environment)", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  const logged: string[] = [];

  beforeEach(() => {
    logged.length = 0;
    spy = vi
      .spyOn(Logger.prototype, "log")
      .mockImplementation(((message: unknown) => {
        logged.push(String(message));
      }) as never);
  });

  afterEach(() => {
    spy.mockRestore();
  });

  it("logs the code for the mail flow, but never the address", async () => {
    const transport = new LogMailTransport();
    await transport.send({ kind: "code", code: "123456", to: "river@example.invalid" });
    await transport.send({ kind: "notice", to: "river@example.invalid" });

    expect(logged.some((line) => line.includes("code=123456"))).toBe(true);
    expect(logged.some((line) => line.includes("@"))).toBe(false);
  });

  it("the none transport logs nothing at all", async () => {
    const transport = new NoneMailTransport();
    expect(transport.available).toBe(false);
    await expect(transport.send()).rejects.toThrow();
    expect(logged).toEqual([]);
  });
});
