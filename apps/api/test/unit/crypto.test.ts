import { describe, expect, it } from "vitest";
import {
  hashPassword,
  hashToken,
  newToken,
  safeEqual,
  verifyPassword,
} from "../../src/auth/crypto";

describe("token and password handling", () => {
  it("generates >=32 characters of entropy and never returns the same token twice", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => newToken()));
    expect(tokens.size).toBe(50);
    for (const token of tokens) expect(token.length).toBeGreaterThanOrEqual(32);
  });

  it("hashes tokens with sha256 (deterministic, no token stored in clear)", () => {
    const token = newToken();
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toBe(token);
  });

  it("compares in constant time and rejects different lengths", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });

  it("hashes passwords with argon2id and verifies them", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).not.toContain("correct-horse");
    await expect(verifyPassword(hash, "correct-horse-battery-staple")).resolves.toBe(true);
    await expect(verifyPassword(hash, "wrong-password")).resolves.toBe(false);
  });

  it("does not throw on a malformed stored hash", async () => {
    await expect(verifyPassword("not-a-hash", "x")).resolves.toBe(false);
  });
});
