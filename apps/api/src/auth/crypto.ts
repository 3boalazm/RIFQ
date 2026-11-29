import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { hash as argonHash, verify as argonVerify, argon2id } from "argon2";

/** Opaque tokens are 32 bytes of entropy, base64url (>= 43 chars, contract minLength 32). */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Only hashes of session and invite tokens are stored (AGENTS §2, data-model §7). */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** A one-way, keyed digest (hex) under the participant email-code key. */
export function hmacSha256(key: string, message: string): string {
  return createHmac("sha256", key).update(message, "utf8").digest("hex");
}

/** Compares two hex digests in constant time (different lengths are different digests). */
export function hmacEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * A 6-digit verification code from a cryptographically secure generator. Uniform over 000000–999999;
 * the leading zero is meaningful and kept.
 */
export function newVerificationCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export async function hashPassword(password: string): Promise<string> {
  return argonHash(password, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argonVerify(hash, password);
  } catch {
    return false;
  }
}
