import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ENVELOPE, FieldCrypto } from "../../src/common/field-crypto";
import { loadConfig } from "../../src/config";

/** ARENA-012b: the field envelope (AES-256-GCM, versioned) and the keyed email lookup. */
const key = () => randomBytes(32).toString("base64");

describe("FieldCrypto", () => {
  const crypto = new FieldCrypto(key());

  it("round-trips UTF-8 (Arabic included) in a v1 envelope, a fresh IV every time", () => {
    for (const plain of ["participant@example.invalid", "مشارك تجريبي", "", "x".repeat(500)]) {
      const a = crypto.encrypt(plain);
      const b = crypto.encrypt(plain);
      expect(a).toMatch(ENVELOPE);
      expect(a).not.toBe(b);
      expect(a).not.toContain(plain || "\u0000");
      expect(crypto.decrypt(a)).toBe(plain);
    }
  });

  it("refuses a tampered IV, ciphertext or tag, another key's envelope, and a plain value", () => {
    const env = crypto.encrypt("someone@example.invalid");
    const [v, iv, body, tag] = env.split(":") as [string, string, string, string];
    const flip = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
    for (const bad of [
      `${v}:${flip(iv)}:${body}:${tag}`,
      `${v}:${iv}:${flip(body)}:${tag}`,
      `${v}:${iv}:${body}:${flip(tag)}`,
    ]) {
      expect(() => crypto.decrypt(bad)).toThrow();
    }
    expect(() => new FieldCrypto(key()).decrypt(env)).toThrow();
    expect(() => crypto.decrypt("someone@example.invalid")).toThrow("not a field envelope");
  });

  it("the email lookup is exact after trim + lower-case, and keyed", () => {
    expect(crypto.emailLookup(" Someone@Example.INVALID ")).toBe(
      crypto.emailLookup("someone@example.invalid"),
    );
    expect(crypto.emailLookup("a@example.invalid")).not.toBe(
      crypto.emailLookup("b@example.invalid"),
    );
    expect(crypto.emailLookup("a@example.invalid")).toMatch(/^[0-9a-f]{64}$/);
    expect(new FieldCrypto(key()).emailLookup("a@example.invalid")).not.toBe(
      crypto.emailLookup("a@example.invalid"),
    );
  });

  it("refuses a key that is not base64 of exactly 32 bytes", () => {
    expect(() => new FieldCrypto(randomBytes(16).toString("base64"))).toThrow("32 bytes");
    expect(() => new FieldCrypto("")).toThrow("32 bytes");
  });

  it("production refuses to start without FIELD_ENCRYPTION_KEY", () => {
    const env = {
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/db",
      SESSION_SECRET: "s",
      EMAIL_CODE_KEY: "k",
    };
    expect(() => loadConfig(env)).toThrow("FIELD_ENCRYPTION_KEY");
    expect(loadConfig({ ...env, FIELD_ENCRYPTION_KEY: key() }).fieldEncryptionKey).toBeTruthy();
  });
});
