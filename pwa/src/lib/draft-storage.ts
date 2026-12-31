/** An origin-local database independent of the paired-computer key store. */
export const DRAFT_PREFERENCE = "pairfob:draft-recovery:v1";
export const DRAFT_REVOCATION = "pairfob:draft-revocation:v1";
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
    request.onupgradeneeded = event => {
      if (finished) { request.transaction?.abort(); return; }
      const opened = request.result;
      const meta = opened.createObjectStore("meta");
      if (event.oldVersion === 0) meta.put(true, "fresh");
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

export function draftPreference(): string | null {
  try {
    const token = localStorage.getItem(DRAFT_PREFERENCE);
    return token === null || /^[a-f0-9]{32}$/.test(token) ? token : "off";
  } catch { return "off"; }
}

export function configuredGeneration(): string {
  const token = draftPreference();
  return token && token !== "off" ? token : "";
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

const changes = new Set<() => void>();

export function subscribeDraftChanges(listener: () => void): () => void {
  changes.add(listener);
  return () => { changes.delete(listener); };
}

export function draftRowsChanged(): void {
  for (const listener of changes) listener();
}

/** Only the two indexes are read. The age index lets the page retire marks
 * at their expiry without reading ciphertext, IVs or plaintext. */
export function draftIndex(daemonId: string, generation: string, now = Date.now()): Promise<Map<string, number>> {
  return draftTransaction("readonly", ({ rows, vault }, done) => {
    const matching = new Map<string, number>();
    if (!currentVault(vault, generation)) return done(matching);
    const keys = rows.index("computer").getAllKeys(daemonId, DRAFT_LIMIT);
    keys.onsuccess = () => {
      if (!keys.result.length) return done(matching);
      const owned = new Set(keys.result);
      const ages = rows.index("age").openKeyCursor(null, "prev");
      ages.onsuccess = () => {
        const item = ages.result;
        if (!item || !owned.size) return done(matching);
        const at = item.key;
        if (owned.delete(item.primaryKey) && typeof item.primaryKey === "string"
          && typeof at === "number" && Number.isSafeInteger(at) && at <= now && now - at < DRAFT_TTL) {
          matching.set(item.primaryKey, at + DRAFT_TTL);
        }
        item.continue();
      };
    };
  });
}

const epochs = new Map<string, number>();

/** Invalidate outstanding writes before deleting the computer's rows. */
export function draftEpoch(daemonId: string): number {
  return epochs.get(daemonId) ?? 0;
}

export async function forgetComputerDrafts(daemonId: string): Promise<void> {
  if (!configuredGeneration()) return;
  epochs.set(daemonId, draftEpoch(daemonId) + 1);
  draftRowsChanged();
  await draftTransaction<void>("readwrite", ({ rows }, done) => {
    const request = rows.index("computer").getAllKeys(daemonId);
    request.onsuccess = () => {
      for (const id of request.result) rows.delete(id);
      done();
    };
  });
  draftRowsChanged();
}
