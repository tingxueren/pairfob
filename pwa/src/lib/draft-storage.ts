/** An origin-local database independent of the paired-computer key store. */
export const DRAFT_PREFERENCE = "pairfob:draft-recovery:v1";
export const DRAFT_DB = "pairfob-local-drafts-v1";
export const DRAFT_TTL = 24 * 60 * 60 * 1000;
export const DRAFT_LIMIT = 32;

export type Vault = { generation: string; key: CryptoKey };
export type SealedDraft = {
  id: string;
  daemonId: string;
  at: number;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
};

type Stores = { meta: IDBObjectStore; rows: IDBObjectStore; vault?: Vault };

/** Never hold an IDB transaction open across a Web Crypto await. The body
 * runs inside the key request and resolves only after the transaction commits.
 * A suspended WebKit storage process must not strand the settings switch. */
export function draftTransaction<T>(
  mode: IDBTransactionMode,
  body: (stores: Stores, done: (result: T) => void) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const request = indexedDB.open(DRAFT_DB, 1);
    let db: IDBDatabase | undefined;
    let tx: IDBTransaction | undefined;
    let finished = false;
    let result: T;
    let answered = false;
    const close = () => {
      finished = true;
      clearTimeout(timeout);
      db?.close();
    };
    const fail = () => {
      if (finished) return;
      try { tx?.abort(); } catch { /* already complete */ }
      close();
      reject(new Error("Local draft storage unavailable"));
    };
    const timeout = setTimeout(fail, 4000);
    request.onblocked = request.onerror = fail;
    request.onupgradeneeded = () => {
      if (finished) { request.transaction?.abort(); return; }
      const opened = request.result;
      opened.createObjectStore("meta");
      const rows = opened.createObjectStore("drafts", { keyPath: "id" });
      rows.createIndex("age", "at");
      rows.createIndex("computer", "daemonId");
    };
    request.onsuccess = () => {
      db = request.result;
      if (finished) { db.close(); return; }
      db.onversionchange = () => db?.close();
      try {
        tx = db.transaction(["meta", "drafts"], mode);
        tx.onerror = tx.onabort = fail;
        tx.oncomplete = () => {
          if (finished) return;
          if (!answered) return fail();
          close();
          resolve(result);
        };
        const meta = tx.objectStore("meta");
        const rows = tx.objectStore("drafts");
        const read = meta.get("key");
        read.onsuccess = () => {
          try {
            body({ meta, rows, vault: read.result }, value => { result = value; answered = true; });
          } catch { fail(); }
        };
      } catch { fail(); }
    };
  });
}

export function configuredGeneration(): string {
  try {
    const token = localStorage.getItem(DRAFT_PREFERENCE);
    return token && /^[a-f0-9]{32}$/.test(token) ? token : "";
  } catch { return ""; }
}

export function currentVault(vault: Vault | undefined, generation: string): vault is Vault {
  return !!generation && generation === configuredGeneration() && vault?.generation === generation
    && vault.key?.type === "secret" && !vault.key.extractable && vault.key.algorithm.name === "AES-GCM"
    && (vault.key.algorithm as AesKeyAlgorithm).length === 256;
}

/** Index keys alone suffice to expire and cap entries. Never fetch all texts. */
export function pruneDrafts(rows: IDBObjectStore, now = Date.now()): void {
  const cursor = rows.index("age").openKeyCursor(null, "prev");
  let kept = 0;
  cursor.onsuccess = () => {
    const entry = cursor.result;
    if (!entry) return;
    const at = entry.key;
    if (typeof at !== "number" || at > now || at <= now - DRAFT_TTL || ++kept > DRAFT_LIMIT) {
      rows.delete(entry.primaryKey);
    }
    entry.continue();
  };
}

const epochs = new Map<string, number>();

/** Invalidate outstanding writes before deleting the computer's rows. */
export function draftEpoch(daemonId: string): number {
  return epochs.get(daemonId) ?? 0;
}

export async function forgetComputerDrafts(daemonId: string): Promise<void> {
  if (!configuredGeneration()) return;
  epochs.set(daemonId, draftEpoch(daemonId) + 1);
  await draftTransaction<void>("readwrite", ({ rows }, done) => {
    const request = rows.index("computer").getAllKeys(daemonId);
    request.onsuccess = () => {
      for (const id of request.result) rows.delete(id);
      done();
    };
  });
}
