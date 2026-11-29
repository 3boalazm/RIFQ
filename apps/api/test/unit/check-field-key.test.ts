import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { FieldCrypto } from "../../src/common/field-crypto";
import { KEY_CHECK_TEXT } from "../../src/common/field-backfill";
import { judgeKeyCheck } from "../../src/cli/check-field-key";

const key = () => new FieldCrypto(randomBytes(32).toString("base64"));

describe("restore key check (ARENA-012b)", () => {
  it("matches the key the state was made with, refuses any other, accepts a not-yet-encrypted backup", () => {
    const mine = key();
    const row = [{ key_check: mine.encrypt(KEY_CHECK_TEXT) }];
    expect(judgeKeyCheck(row, mine)).toBe("match");
    expect(judgeKeyCheck(row, key())).toBe("mismatch");
    expect(judgeKeyCheck([{ key_check: mine.encrypt("something else") }], mine)).toBe("mismatch");
    expect(judgeKeyCheck([{ key_check: "not an envelope" }], mine)).toBe("mismatch");
    expect(judgeKeyCheck([], mine)).toBe("not-yet-encrypted");
  });
});
