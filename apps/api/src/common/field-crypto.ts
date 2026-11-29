import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

/**
 * Field-level encryption for identity data at rest (ARENA-012b): the account email, name and phone,
 * an invite's email, and a pending registration's email. AES-256-GCM with a fresh 96-bit IV per
 * value, in a versioned envelope
 *
 *     v1:<iv>:<ciphertext>:<tag>          (base64url parts)
 *
 * so a later key can re-encrypt under "v2" while "v1" values still decrypt. An exact email lookup
 * uses a keyed hash (HMAC-SHA-256 with a key derived from the field key by HKDF), never the
 * ciphertext. The key comes from FIELD_ENCRYPTION_KEY (FIELD_ENCRYPTION_KEY_FILE in production:
 * base64 of 32 random bytes). Neither the key nor a plaintext is ever logged.
 */
export const ENVELOPE = /^v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]*:[A-Za-z0-9_-]{22}$/;

export class FieldCrypto {
  private readonly key: Buffer;
  private readonly lookupKey: Buffer;

  constructor(keyBase64: string) {
    const key = Buffer.from(keyBase64.trim(), "base64");
    if (key.length !== 32) {
      throw new Error("FIELD_ENCRYPTION_KEY must be base64 of exactly 32 bytes");
    }
    this.key = key;
    this.lookupKey = Buffer.from(
      hkdfSync("sha256", key, Buffer.from("masaha-field-lookup"), Buffer.from("email"), 32),
    );
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString("base64url")}:${body.toString("base64url")}:${tag.toString("base64url")}`;
  }

  /** Throws on anything that is not a v1 envelope made with this key (tampered, foreign, plain). */
  decrypt(envelope: string): string {
    if (!ENVELOPE.test(envelope)) throw new Error("not a field envelope");
    const [, iv, body, tag] = envelope.split(":") as [string, string, string, string];
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(body, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  }

  encryptNullable(plain: string | null | undefined): string | null {
    return plain === null || plain === undefined ? null : this.encrypt(plain);
  }

  decryptNullable(envelope: string | null): string | null {
    return envelope === null ? null : this.decrypt(envelope);
  }

  /** The exact-match lookup key for an email: lower-cased and trimmed, then keyed-hashed. */
  emailLookup(email: string): string {
    return createHmac("sha256", this.lookupKey).update(email.trim().toLowerCase()).digest("hex");
  }

  static isEnvelope(value: string): boolean {
    return ENVELOPE.test(value);
  }
}

export const FIELD_CRYPTO = Symbol("FIELD_CRYPTO");
