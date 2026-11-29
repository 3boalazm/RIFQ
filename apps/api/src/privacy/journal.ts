import * as fs from "node:fs";
import { dirname } from "node:path";

/** The file operations the journal uses (injectable so tests can fail a sync or short a write). */
export interface JournalIo {
  openSync: (path: string, flags: string, mode?: number) => number;
  writeSync: (fd: number, buffer: Buffer, offset: number, length: number) => number;
  fsyncSync: (fd: number) => void;
  closeSync: (fd: number) => void;
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, encoding: "utf8") => string;
  ftruncateSync: (fd: number, length: number) => void;
}

const nodeIo: JournalIo = {
  openSync: (path, flags, mode) => fs.openSync(path, flags, mode),
  writeSync: (fd, buffer, offset, length) => fs.writeSync(fd, buffer, offset, length),
  fsyncSync: (fd) => fs.fsyncSync(fd),
  closeSync: (fd) => fs.closeSync(fd),
  existsSync: (path) => fs.existsSync(path),
  readFileSync: (path, encoding) => fs.readFileSync(path, encoding),
  ftruncateSync: (fd, length) => fs.ftruncateSync(fd, length),
};

/**
 * The local operation journal (contract 0.15.1-draft): a file on the data volume, OUTSIDE the
 * database transaction, so a rollback or a restart never erases an operation id that may have
 * reached the store. Append-only lines `start <id>` / `done <id> <committed|rejected>`. A record
 * counts as durable only when ALL its bytes were written, the file was fsynced AND — once per
 * process, until it succeeds — the directory holding the file was fsynced (a crash could
 * otherwise lose a new file's directory entry). Any failure throws, and the caller then sends
 * nothing. It holds no account id, email or subject id.
 */
export class OperationJournal {
  private directorySynced = false;

  constructor(
    private readonly path: string,
    private readonly io: JournalIo = nodeIo,
  ) {}

  start(operationId: string): void {
    this.write(`start ${operationId}`);
  }

  done(operationId: string, resolution: "committed" | "rejected"): void {
    this.write(`done ${operationId} ${resolution}`);
  }

  /** Operation ids started and not yet marked done (a torn last line is ignored). */
  pending(): string[] {
    if (!this.io.existsSync(this.path)) return [];
    const open = new Set<string>();
    const text = this.io.readFileSync(this.path, "utf8");
    // Only newline-terminated records are complete.
    const complete = text.endsWith("\n") ? text : text.slice(0, text.lastIndexOf("\n") + 1);
    for (const line of complete.split("\n")) {
      const [kind, id] = line.trim().split(" ");
      if (!id) continue;
      if (kind === "start") open.add(id);
      if (kind === "done") open.delete(id);
    }
    return [...open];
  }

  /**
   * A failed earlier write can leave an unterminated record at the end. Appending after it would
   * join the next record to the fragment, and pending() would never see the new id: cut the file
   * back to its last newline (durably) first.
   */
  private dropTornTail(): void {
    if (!this.io.existsSync(this.path)) return;
    const bytes = Buffer.from(this.io.readFileSync(this.path, "utf8"), "utf8");
    if (bytes.length === 0 || bytes[bytes.length - 1] === 0x0a) return;
    const keep = bytes.lastIndexOf(0x0a) + 1;
    const fd = this.io.openSync(this.path, "r+");
    try {
      this.io.ftruncateSync(fd, keep);
      this.io.fsyncSync(fd);
    } finally {
      this.io.closeSync(fd);
    }
  }

  private write(line: string): void {
    const buffer = Buffer.from(`${line}\n`, "utf8");
    this.dropTornTail();
    const fd = this.io.openSync(this.path, "a", 0o600);
    try {
      let offset = 0;
      while (offset < buffer.length) {
        const written = this.io.writeSync(fd, buffer, offset, buffer.length - offset);
        if (written <= 0) throw new Error("deletion journal: write made no progress");
        offset += written;
      }
      this.io.fsyncSync(fd);
    } finally {
      this.io.closeSync(fd);
    }
    if (!this.directorySynced) {
      const dir = this.io.openSync(dirname(this.path), "r");
      try {
        this.io.fsyncSync(dir);
      } finally {
        this.io.closeSync(dir);
      }
      this.directorySynced = true;
    }
  }
}
