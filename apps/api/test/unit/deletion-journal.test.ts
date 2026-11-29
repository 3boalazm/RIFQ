import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OperationJournal, type JournalIo } from "../../src/privacy/journal";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "journal-"));
  file = path.join(dir, "deletion.journal");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function io(overrides: Partial<JournalIo> = {}): JournalIo & { dirSyncs: number } {
  const state = { dirSyncs: 0 };
  const dirFds = new Set<number>();
  const base: JournalIo = {
    openSync: (p, flags, mode) => {
      const fd = fs.openSync(p, flags, mode);
      if (p === dir) dirFds.add(fd);
      return fd;
    },
    writeSync: (fd, buffer, offset, length) => fs.writeSync(fd, buffer, offset, length),
    fsyncSync: (fd) => {
      if (dirFds.has(fd)) state.dirSyncs++;
      fs.fsyncSync(fd);
    },
    closeSync: (fd) => {
      dirFds.delete(fd);
      fs.closeSync(fd);
    },
    existsSync: (p) => fs.existsSync(p),
    readFileSync: (p, encoding) => fs.readFileSync(p, encoding),
    ftruncateSync: (fd, length) => fs.ftruncateSync(fd, length),
  };
  return Object.assign(state, base, overrides, {
    get dirSyncs() {
      return state.dirSyncs;
    },
  });
}

describe("OperationJournal durability", () => {
  it("syncs the directory before a record counts, and again on a retry after a failed directory sync", () => {
    let failDirSync = true;
    const dirFds = new Set<number>();
    let dirSyncs = 0;
    const custom: JournalIo = {
      ...io(),
      openSync: (p, flags, mode) => {
        const fd = fs.openSync(p, flags, mode);
        if (p === dir) dirFds.add(fd);
        return fd;
      },
      fsyncSync: (fd) => {
        if (dirFds.has(fd)) {
          dirSyncs++;
          if (failDirSync) throw new Error("EIO");
        }
        fs.fsyncSync(fd);
      },
      closeSync: (fd) => {
        dirFds.delete(fd);
        fs.closeSync(fd);
      },
    };
    const journal = new OperationJournal(file, custom);
    expect(() => journal.start("op-1")).toThrow("EIO");
    // The file is visible now — the retry must still sync the directory before succeeding.
    expect(fs.existsSync(file)).toBe(true);
    failDirSync = false;
    expect(() => journal.start("op-1")).not.toThrow();
    expect(dirSyncs).toBe(2);
    journal.done("op-1", "committed");
    expect(dirSyncs).toBe(2); // once synced, not again for this process
  });

  it("writes the whole record across short writes", () => {
    const journal = new OperationJournal(
      file,
      io({
        writeSync: (fd, buffer, offset, length) =>
          fs.writeSync(fd, buffer, offset, Math.min(3, length)),
      }),
    );
    journal.start("0f1e2d3c-aaaa-bbbb-cccc-1234567890ab");
    expect(readFileSync(file, "utf8")).toBe("start 0f1e2d3c-aaaa-bbbb-cccc-1234567890ab\n");
    expect(journal.pending()).toEqual(["0f1e2d3c-aaaa-bbbb-cccc-1234567890ab"]);
  });

  it("throws when a write makes no progress (the caller then sends nothing)", () => {
    const journal = new OperationJournal(file, io({ writeSync: () => 0 }));
    expect(() => journal.start("op-2")).toThrow(/no progress/);
  });

  it("a torn record never hides the next id: a failed partial write, a retry with another id, a reopen", () => {
    let calls = 0;
    // The first write puts 9 bytes on disk and then fails (the caller sends nothing).
    const flaky = new OperationJournal(
      file,
      io({
        writeSync: (fd, buffer, offset, length) => {
          calls++;
          if (calls === 1) {
            fs.writeSync(fd, buffer, offset, Math.min(9, length));
            throw new Error("EIO");
          }
          return fs.writeSync(fd, buffer, offset, length);
        },
      }),
    );
    expect(() => flaky.start("first-id-never-sent")).toThrow("EIO");
    expect(readFileSync(file, "utf8")).toBe("start fir");
    flaky.start("second-id");
    expect(readFileSync(file, "utf8")).toBe("start second-id\n");
    expect(new OperationJournal(file).pending()).toEqual(["second-id"]);
  });

  it("ignores a torn last line", () => {
    fs.writeFileSync(file, "start a\ndone a committed\nstart b");
    expect(new OperationJournal(file).pending()).toEqual([]);
  });
});
