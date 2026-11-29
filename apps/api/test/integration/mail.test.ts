import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { SMTPServer, type SMTPServerAuthentication, type SMTPServerSession } from "smtp-server";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { SmtpMailTransport, SMTP_SEND_DEADLINE_MS } from "../../src/registration/mail";
import { bootApp, client, createParticipant, resetDatabase, sql, STRONG_PASSWORD } from "./harness";

/**
 * ARENA-006a · D38 — the `smtp` mail transport, against a real in-process SMTP server with real
 * TLS, on a CA created for this test only. No real server, no real credentials, no internet:
 *
 *   - both registration branches (new address → code mail; existing account → notice) are
 *     delivered through the same code path, and the response is 202 either way;
 *   - the code in the mail actually verifies (round trip through the relay);
 *   - the notice branch never carries a code;
 *   - when the relay cannot be reached — or stalls — the answer is STILL 202, promptly, and the
 *     pending registration IS stored (the send happens after commit, fire-and-forget, bounded by
 *     nodemailer's connection/greeting/socket timeouts);
 *   - delivery goes over STARTTLS with a CA the relay itself cannot talk us out of trusting.
 */

const MAIL_FROM = "support@codeandcanvas.net";
const SMTP_USER = "masaha-test";
const SMTP_PASSWORD = "test-only-not-a-real-password";

interface CapturedMail {
  raw: string;
  to: string | undefined;
}

let workDir: string;
let smtp: SMTPServer;
let smtpPort: number;
const captured: CapturedMail[] = [];
let smtpApp: INestApplication;

function captureStart(server: SMTPServer): Promise<number> {
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    // Port 0 → the kernel assigns a free port.
    server.listen(0, "127.0.0.1", () => {
      const address = server.server.address() as AddressInfo;
      resolve(address.port);
    });
  });
}

beforeAll(async () => {
  await resetDatabase();

  // A throwaway CA and a server certificate for 127.0.0.1/localhost, created here and deleted
  // after the suite. openssl is part of the CI image and of every supported dev machine.
  workDir = mkdtempSync(path.join(tmpdir(), "masaha-smtp-"));
  const caKey = path.join(workDir, "ca-key.pem");
  const caCert = path.join(workDir, "ca.pem");
  const key = path.join(workDir, "key.pem");
  const csr = path.join(workDir, "csr.pem");
  const cert = path.join(workDir, "cert.pem");
  const sanFile = path.join(workDir, "san.cnf");
  const openssl = { stdio: "ignore" } as const;
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      caKey,
      "-out",
      caCert,
      "-days",
      "2",
      "-subj",
      "/CN=Mashaha Test CA (not a real CA)",
    ],
    openssl,
  );
  execFileSync(
    "openssl",
    ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", csr, "-subj", "/CN=localhost"],
    openssl,
  );
  writeFileSync(sanFile, "[san]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n");
  execFileSync(
    "openssl",
    [
      "x509",
      "-req",
      "-in",
      csr,
      "-CA",
      caCert,
      "-CAkey",
      caKey,
      "-CAcreateserial",
      "-out",
      cert,
      "-days",
      "2",
      "-extensions",
      "san",
      "-extfile",
      sanFile,
    ],
    openssl,
  );

  smtp = new SMTPServer({
    // STARTTLS (the submission pattern): the server starts in the clear and upgrades. `secure:
    // false` + key/cert is what smtp-server documents for STARTTLS; the port is dynamic.
    secure: false,
    key: readFileSync(key),
    cert: readFileSync(cert),
    logger: false,
    onAuth(auth: SMTPServerAuthentication, _session: SMTPServerSession, callback) {
      if (auth.username === SMTP_USER && auth.password === SMTP_PASSWORD) {
        callback(null, { user: SMTP_USER });
        return;
      }
      callback(new Error("535 authentication failed"));
    },
    onData(stream, _session, callback) {
      let raw = "";
      stream.on("data", (chunk: Buffer) => {
        raw += chunk.toString("utf8");
      });
      stream.on("end", () => {
        const to = /^To:\s*(.+)$/im.exec(raw)?.[1]?.trim();
        captured.push({ raw, to });
        callback();
      });
    },
  });
  smtpPort = await captureStart(smtp);

  smtpApp = await bootApp(undefined, {
    env: {
      REVIEW_BUILD: "false",
      MAIL_TRANSPORT: "smtp",
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(smtpPort),
      SMTP_SECURE: "false",
      SMTP_USER,
      SMTP_PASSWORD,
      MAIL_FROM,
      SMTP_TLS_CA: readFileSync(caCert, "utf8"),
    },
  });
});

beforeEach(async () => {
  captured.length = 0;
  await sql(
    `TRUNCATE identity.account, identity.invite, identity.session, identity.audit_log, identity.consent, identity.role_grant CASCADE`,
  );
  await sql(`TRUNCATE identity.participant_registration, identity.registration_event CASCADE`);
});

afterAll(async () => {
  await smtpApp?.close();
  await new Promise<void>((resolve) => smtp.close(() => resolve()));
  rmSync(workDir, { recursive: true, force: true });
});

/** The raw message's body (7bit ASCII in every message this transport sends). */
/** Body of a raw RFC 5322 message, quoted-printable decoded (the transport sends QP, UTF-8). */
const mailBody = (raw: string): string => {
  const body = raw
    .split(/\r?\n\r?\n/)
    .slice(1)
    .join("\n\n")
    .replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const hex = body[i] === "=" ? body.slice(i + 1, i + 3) : "";
    if (/^[0-9A-F]{2}$/i.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(body[i] ?? "", "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
};

const guestOn = (app: INestApplication) => {
  const api = client(app);
  return api;
};

/** Delivery is fire-and-forget after the 202: poll until the relay captured `n` letters. */
const waitForCaptured = async (n: number, timeoutMs = 5_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (captured.length >= n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`expected ${n} captured mail(s) within ${timeoutMs}ms, got ${captured.length}`);
};

describe("the smtp transport delivers over TLS (D38)", () => {
  it("code branch: sends the code mail and the code verifies", async () => {
    const api = guestOn(smtpApp);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);

    const res = await api.post("/api/auth/participant/register", {
      email: "river@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(202);
    // The 202 answers without awaiting delivery; the letter arrives in the background.
    await waitForCaptured(1);
    expect(captured).toHaveLength(1);
    const mail = captured[0]!;
    expect(mail.to).toBe("river@example.invalid");
    expect(mail.raw).toContain(`From: ${MAIL_FROM}`);
    const match = /رمز التأكيد: (\d{6})/.exec(mailBody(mail.raw));
    expect(match, `expected a 6-digit code in:\n${mail.raw}`).toBeTruthy();
    const code = match![1]!;

    const verify = await api.post("/api/auth/participant/verify", { code });
    expect(verify.status).toBe(200);
    expect(verify.body).toMatchObject({ emailVerified: true, guest: false });
  });

  it("existing-account branch: sends the notice — never a code", async () => {
    // The address already belongs to an account: notice branch, indistinguishable from outside.
    await createParticipant({ email: "already@example.invalid" });

    const api = guestOn(smtpApp);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    const res = await api.post("/api/auth/participant/register", {
      email: "already@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(202);
    // Same shape as the code branch — no signal which branch ran.
    expect(Object.keys(res.body).sort()).toEqual(["emailMasked", "expiresAt", "resendAfter"]);

    await waitForCaptured(1);
    expect(captured).toHaveLength(1);
    const mail = captured[0]!;
    expect(mail.to).toBe("already@example.invalid");
    expect(mail.raw).toContain(`From: ${MAIL_FROM}`);
    expect(mailBody(mail.raw)).not.toMatch(/\d{6}/); // no code in the notice body
    expect(mailBody(mail.raw)).toContain("سجّل الدخول");
  });
});

describe("a failing relay changes nothing the caller can see (D38)", () => {
  let deadApp: INestApplication;
  let deadPort: number;

  beforeAll(async () => {
    // A port with nothing behind it: every delivery attempt fails fast (ECONNREFUSED).
    deadPort = await new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.on("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
      });
    });
    deadApp = await bootApp(undefined, {
      env: {
        REVIEW_BUILD: "false",
        MAIL_TRANSPORT: "smtp",
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: String(deadPort),
        SMTP_SECURE: "false",
        SMTP_USER,
        SMTP_PASSWORD,
        MAIL_FROM,
      },
    });
  });

  afterAll(async () => {
    await deadApp?.close();
  });

  it("register still answers 202, and the pending registration is stored", async () => {
    const api = guestOn(deadApp);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    const res = await api.post("/api/auth/participant/register", {
      email: "undeliverable@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(202);
    expect(Object.keys(res.body).sort()).toEqual(["emailMasked", "expiresAt", "resendAfter"]);
    const rows = await sql(
      `SELECT branch FROM identity.participant_registration
        WHERE consumed_at IS NULL AND replaced_at IS NULL`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.branch).toBe("code");
  });

  it("the notice branch answers 202 the same way when the relay is down", async () => {
    await createParticipant({ email: "taken@example.invalid" });
    const api = guestOn(deadApp);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    const res = await api.post("/api/auth/participant/register", {
      email: "taken@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(202);
    const rows = await sql(
      `SELECT branch FROM identity.participant_registration
        WHERE consumed_at IS NULL AND replaced_at IS NULL`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.branch).toBe("notice");
  });
});
describe("a stalled relay does not delay the 202 (D38)", () => {
  let stalled: Server;
  let stalledApp: INestApplication;
  const sockets = new Set<Socket>();

  beforeAll(async () => {
    // Accepts connections and then says nothing: the relay stalls before the TLS handshake.
    stalled = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    const stalledPort = await new Promise<number>((resolve, reject) => {
      stalled.on("error", reject);
      stalled.listen(0, "127.0.0.1", () => {
        resolve((stalled.address() as AddressInfo).port);
      });
    });
    stalledApp = await bootApp(undefined, {
      env: {
        REVIEW_BUILD: "false",
        MAIL_TRANSPORT: "smtp",
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: String(stalledPort),
        SMTP_SECURE: "false",
        SMTP_USER,
        SMTP_PASSWORD,
        MAIL_FROM,
      },
    });
  });

  afterAll(async () => {
    await stalledApp?.close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => stalled.close(() => resolve()));
  });

  it("register answers 202 promptly, with the same body as any other relay state", async () => {
    const api = guestOn(stalledApp);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    const started = Date.now();
    const res = await api.post("/api/auth/participant/register", {
      email: "stalled@example.invalid",
      password: STRONG_PASSWORD,
    });
    const elapsedMs = Date.now() - started;
    expect(res.status).toBe(202);
    // Fire-and-forget: no waiting on the relay. The old bounded wait sat at 5 s; this must be
    // far below that, whatever the relay does with its socket.
    expect(elapsedMs).toBeLessThan(4_000);
    expect(Object.keys(res.body).sort()).toEqual(["emailMasked", "expiresAt", "resendAfter"]);
  });
});

describe("the SMTP send itself ends at the deadline (D38)", () => {
  it("a relay that never finishes its EHLO reply is cut off at SMTP_SEND_DEADLINE_MS and its socket closed", async () => {
    // Greets normally, then answers EHLO with an endless multi-line reply ("250-…" every second,
    // never the final "250 "): the greeting timeout is satisfied and every inactivity timeout keeps
    // being reset, so only an end-to-end deadline can stop the send.
    const open = new Set<Socket>();
    let closedAt = 0;
    const trickle = createServer((socket) => {
      open.add(socket);
      let timer: NodeJS.Timeout | undefined;
      socket.write("220 relay.invalid ESMTP\r\n");
      socket.once("data", () => {
        timer = setInterval(() => socket.write("250-still-thinking\r\n"), 1_000);
      });
      socket.on("error", () => undefined);
      socket.on("close", () => {
        if (timer) clearInterval(timer);
        open.delete(socket);
        closedAt = Date.now();
      });
    });
    const port = await new Promise<number>((resolve, reject) => {
      trickle.on("error", reject);
      trickle.listen(0, "127.0.0.1", () => resolve((trickle.address() as AddressInfo).port));
    });
    try {
      const transport = new SmtpMailTransport({
        host: "127.0.0.1",
        port,
        secure: false,
        user: SMTP_USER,
        password: SMTP_PASSWORD,
        from: MAIL_FROM,
      });
      const started = Date.now();
      const error = await transport
        .send({ kind: "code", code: "123456", to: "trickle@example.invalid" })
        .then(
          () => null,
          (e: unknown) => e as { name?: string; code?: string },
        );
      const elapsed = Date.now() - started;
      expect(error, "the send must fail, not hang").not.toBeNull();
      expect(elapsed).toBeGreaterThanOrEqual(SMTP_SEND_DEADLINE_MS - 250);
      expect(elapsed).toBeLessThan(SMTP_SEND_DEADLINE_MS + 2_000);
      // The connection is closed by the client, not left open on the relay.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(open.size).toBe(0);
      expect(closedAt).toBeGreaterThan(0);
    } finally {
      for (const socket of open) socket.destroy();
      await new Promise<void>((resolve) => trickle.close(() => resolve()));
    }
  });
});
