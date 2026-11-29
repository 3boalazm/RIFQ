import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDeviceReminder, saveDeviceReminder } from "../device-reminder";

/**
 * GPT on #34: the ownership check and the deletion of a foreign record must be one transaction, so a
 * save that lands between them is never deleted. A minimal IndexedDB stand-in that, like the real
 * one, runs transactions on a store strictly in creation order, one at a time.
 */
type Op = () => void;
function fakeIndexedDb() {
  const data = new Map<string, unknown>();
  const modes: string[] = [];
  let queue: Promise<void> = Promise.resolve();
  const request = <T>(run: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void; error: null } = {
      error: null,
    };
    return {
      req,
      op: (() => {
        req.result = run();
        req.onsuccess?.();
      }) as Op,
    };
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction(_store: string, mode: string) {
      modes.push(mode);
      const ops: Op[] = [];
      const tx: {
        oncomplete?: () => void;
        onerror?: () => void;
        error: null;
        objectStore: () => unknown;
      } = {
        error: null,
        objectStore: () => ({
          get: (key: string) => {
            const r = request(() => data.get(key));
            ops.push(r.op);
            return r.req;
          },
          put: (value: unknown, key: string) => {
            const r = request(() => void data.set(key, value));
            ops.push(r.op);
            return r.req;
          },
          delete: (key: string) => {
            const r = request(() => void data.delete(key));
            ops.push(r.op);
            return r.req;
          },
        }),
      };
      queue = queue.then(async () => {
        await Promise.resolve();
        // Requests queued by success handlers join the same transaction, as in IndexedDB.
        while (ops.length) ops.shift()!();
        tx.oncomplete?.();
      });
      return tx;
    },
  };
  const factory = {
    open: () => {
      const req: {
        result: typeof db;
        onsuccess?: () => void;
        onupgradeneeded?: () => void;
        onerror?: () => void;
      } = {
        result: db,
      };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };
  return { factory, data, modes };
}

let fake: ReturnType<typeof fakeIndexedDb>;
beforeEach(() => {
  fake = fakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.factory);
});
afterEach(() => vi.unstubAllGlobals());

describe("device reminder ownership", () => {
  it("returns the owner's own text and leaves it in place", async () => {
    await saveDeviceReminder("a", "mine");
    expect(await readDeviceReminder("a")).toBe("mine");
    expect(fake.data.get("reminder")).toEqual({ owner: "a", text: "mine" });
  });

  it("deletes another identity's record (and an unbound older one) in the reading transaction", async () => {
    await saveDeviceReminder("a", "a's reminder");
    fake.modes.length = 0;
    expect(await readDeviceReminder("b")).toBe("");
    expect(fake.data.has("reminder")).toBe(false);
    expect(fake.modes).toEqual(["readwrite"]);

    fake.data.set("reminder", "legacy plain string");
    expect(await readDeviceReminder("b")).toBe("");
    expect(fake.data.has("reminder")).toBe(false);
  });

  it("a save issued while a foreign record is being checked survives the cleanup", async () => {
    await saveDeviceReminder("a", "a's reminder");
    const read = readDeviceReminder("b");
    const save = saveDeviceReminder("b", "b's new reminder");
    await Promise.all([read, save]);
    expect(await read).toBe("");
    expect(fake.data.get("reminder")).toEqual({ owner: "b", text: "b's new reminder" });
  });
});
