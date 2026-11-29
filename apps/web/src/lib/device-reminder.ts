/**
 * The personal reminder lives on this device only (ADR-006): IndexedDB, never in a request.
 *
 * The record is bound to the identity that wrote it (account id, a guest's included). A read by
 * any other identity — another account signing in on the same browser, a session that expired and
 * came back as someone else — deletes the record and returns nothing, so one person's reminder is
 * never shown to the next, whichever way the identity changed. Sign-out also deletes it.
 */
const DB_NAME = "masaha-device-tools";
const STORE = "personal-reminder";
const KEY = "reminder";

interface StoredReminder {
  owner: string;
  text: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const request = work(transaction.objectStore(STORE));
        transaction.oncomplete = () => {
          db.close();
          resolve(request ? request.result : undefined);
        };
        transaction.onerror = () => {
          db.close();
          reject(transaction.error);
        };
      }),
  );
}

const isStored = (value: unknown): value is StoredReminder =>
  !!value &&
  typeof value === "object" &&
  typeof (value as StoredReminder).owner === "string" &&
  typeof (value as StoredReminder).text === "string";

/**
 * The reminder `owner` wrote on this device, or "". Anything else found (another owner, an older
 * unbound format) is deleted IN THE SAME readwrite transaction as the read, so the ownership check
 * and the deletion are atomic: a save that lands after this read is never removed by it.
 */
export async function readDeviceReminder(owner: string): Promise<string> {
  if (typeof indexedDB === "undefined" || !owner) return "";
  const db = await openDb();
  return new Promise<string>((resolve, reject) => {
    let text = "";
    const transaction = db.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    const request = store.get(KEY);
    request.onsuccess = () => {
      const value: unknown = request.result;
      if (isStored(value) && value.owner === owner) text = value.text;
      else if (value !== undefined) store.delete(KEY);
    };
    transaction.oncomplete = () => {
      db.close();
      resolve(text);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export async function saveDeviceReminder(owner: string, text: string): Promise<void> {
  if (!owner) throw new Error("no owner for the device reminder");
  await run("readwrite", (store) => {
    store.put({ owner, text } satisfies StoredReminder, KEY);
  });
}

export async function clearDeviceReminder(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await run("readwrite", (store) => {
    store.delete(KEY);
  });
}
