import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FileLedgerStore } from "../../src/privacy/file-ledger-store";
import { GENESIS, LedgerUnavailableError } from "../../src/privacy/ledger";
import { createLedgerStore } from "../../src/privacy/ledger-store-factory";

describe("createLedgerStore", () => {
  it("is null without configuration: deletion not enabled (no production adapter ships)", () => {
    expect(createLedgerStore({ NODE_ENV: "production" })).toBeNull();
  });
  it("refuses the on-host test store outside NODE_ENV=test", () => {
    for (const NODE_ENV of ["production", "development", undefined]) {
      expect(() => createLedgerStore({ NODE_ENV, MASAHA_TEST_LEDGER_FILE: "/tmp/x" })).toThrow(
        /tests only/,
      );
    }
  });
  it("gives the file store under NODE_ENV=test", () => {
    expect(
      createLedgerStore({ NODE_ENV: "test", MASAHA_TEST_LEDGER_FILE: "/tmp/x" }),
    ).toBeInstanceOf(FileLedgerStore);
  });
});

describe("FileLedgerStore", () => {
  it("conditional append, epochs, fence and definitive resolution", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
    try {
      const file = path.join(dir, "ledger.json");
      await expect(new FileLedgerStore(file).readAll()).rejects.toBeInstanceOf(
        LedgerUnavailableError,
      );
      const store = FileLedgerStore.init(file);
      const epoch = await store.open();
      const entry = {
        seq: 1,
        accountHash: "a".repeat(64),
        subjectHash: "b".repeat(64),
        deletedAt: "2026-11-29T00:00:00.000Z",
        prevHash: GENESIS,
      };
      expect(
        await store.append(entry, {
          operationId: "op1",
          epoch,
          expectedSeq: 0,
          expectedHash: GENESIS,
        }),
      ).toBe("committed");
      expect(
        await store.append(entry, {
          operationId: "op2",
          epoch,
          expectedSeq: 0,
          expectedHash: GENESIS,
        }),
      ).toBe("rejected");
      expect(await store.resolve("op1")).toBe("committed");
      expect(await store.resolve("op3")).toBe("rejected");
      const last = (await store.last())!;
      expect(
        await store.append(
          { ...entry, seq: 2, prevHash: last.entryHash },
          { operationId: "op3", epoch, expectedSeq: 1, expectedHash: last.entryHash },
        ),
      ).toBe("rejected");
      await store.fence();
      expect(
        await store.append(
          { ...entry, seq: 2, prevHash: last.entryHash },
          { operationId: "op4", epoch, expectedSeq: 1, expectedHash: last.entryHash },
        ),
      ).toBe("rejected");
      expect(await store.readAll()).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

import { restoreTarget } from "../../src/cli/apply-deletions";

describe("apply-deletions target", () => {
  const live = "postgresql://u:p@db:5432/masaha";
  it("requires an explicit restore URL (never falls back to the application URL)", () => {
    expect(() => restoreTarget({}, live)).toThrow(/required/);
    expect(() => restoreTarget({ MASAHA_RESTORE_DATABASE_URL: "  " }, live)).toThrow(/required/);
  });
  it("refuses the live database or any non-restore database", () => {
    expect(() => restoreTarget({ MASAHA_RESTORE_DATABASE_URL: live }, live)).toThrow(
      /restore_stage/,
    );
    expect(() =>
      restoreTarget({ MASAHA_RESTORE_DATABASE_URL: "postgresql://u:p@db/other" }, live),
    ).toThrow(/restore_stage/);
    expect(() =>
      restoreTarget(
        { MASAHA_RESTORE_DATABASE_URL: "postgresql://u:p@db/masaha_restore_stage" },
        "postgresql://u:p@db/masaha_restore_stage",
      ),
    ).toThrow(/live database/);
  });
  it("accepts the stage and check copies", () => {
    for (const name of ["masaha_restore_stage", "masaha_restore_check"]) {
      const url = `postgresql://u:p@db:5432/${name}`;
      expect(restoreTarget({ MASAHA_RESTORE_DATABASE_URL: url }, live)).toBe(url);
    }
    expect(
      restoreTarget(
        { MASAHA_RESTORE_DATABASE_URL: "postgresql:///masaha_restore_check?host=/tmp" },
        live,
      ),
    ).toContain("masaha_restore_check");
  });
});
