import { expect, mock, spyOn, test } from "bun:test";
import { resetBoardTestDOM } from "../../test-support/dom";
import * as storage from "./draft-storage";

async function race(fail: boolean) {
  await resetBoardTestDOM();
  localStorage.removeItem(storage.DRAFT_PREFERENCE);
  if (!fail) localStorage.setItem(storage.DRAFT_PREFERENCE, "off");
  const entries = new Map<string, storage.Vault>();
  let fresh = true;
  const records = new Map<string, storage.SealedDraft>();
  const first = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let pending = true;
  const meta = {
    transaction: new EventTarget(),
    clear: () => { fresh = false; entries.clear(); },
    put: (value: storage.Vault, id: string) => entries.set(id, value),
    delete: (id: string) => { if (id === "fresh") fresh = false; entries.delete(id); },
    get(id: string) {
      if (id === "fresh") {
        const request = { result: fresh, onsuccess: () => {} };
        queueMicrotask(() => request.onsuccess());
        return request;
      }
      const read = { result: entries.get(id), onsuccess: () => {} };
      const pause = pending;
      pending = false;
      queueMicrotask(async () => {
        if (pause) {
          first.resolve();
          await resume.promise;
          if (fail) read.result = undefined;
        }
        read.onsuccess();
      });
      return read;
    },
  };
  const rows = {
    clear: () => records.clear(),
    delete: (id: string) => records.delete(id),
    get(id: string) {
      const read = { result: records.get(id), onsuccess: () => {} };
      queueMicrotask(() => read.onsuccess());
      return read;
    },
    put: (row: storage.SealedDraft) => records.set(row.id, row),
    index: () => ({ openKeyCursor() {
      const order = [...records.values()].sort((left, right) => right.at - left.at);
      const cursor = {
        onsuccess: () => {},
        get result(): { key: number; primaryKey: string; continue(): void } | undefined {
          const row = order.shift();
          if (row) return { key: row.at, primaryKey: row.id, continue: () => cursor.onsuccess() };
        },
      };
      queueMicrotask(() => cursor.onsuccess());
      return cursor;
    } }),
  };
  const transaction: typeof storage.draftTransaction = (_mode, body) => new Promise(resolve => body({
    meta: meta as unknown as IDBObjectStore, rows: rows as unknown as IDBObjectStore, vault: entries.get("key"),
  }, resolve));
  mock.module("./draft-storage", () => ({ ...storage, draftTransaction: transaction }));
  const vault = await import("./draft-vault");
  const late = vault.enableDraftStorage(fail);
  await first.promise;
  expect(storage.draftPreference()).toBe(fail ? null : "off");
  const generation = await vault.enableDraftStorage(fail);
  expect(generation).toBeTruthy();
  return { generation, vault, resume, late, entries, records };
}

test("a failed key probe never advertises a generation or erases a concurrent winner", async () => {
  const { generation, vault, resume, late, entries, records } = await race(true);
  const address = await vault.draftAddress("pane", "computer", generation);
  expect(await vault.saveSealedDraft(address, "kept", () => true)).toBeTruthy();
  resume.resolve();
  await expect(late).rejects.toThrow();
  expect(storage.configuredGeneration()).toBe(generation);
  expect(entries.get("key")?.generation).toBe(generation);
  expect(records.size).toBe(1);
});

test("a stale explicit enable cannot undo a full off-on-off cycle in another tab", async () => {
  const { generation, vault, resume, late, entries } = await race(false);
  await vault.disableDraftStorage(generation);
  resume.resolve();
  expect(await late).toBe("");
  expect(storage.draftPreference()).toBe("off");
  expect(entries.size).toBe(0);
  expect(await vault.enableDraftStorage()).toBeTruthy();
});

test("an empty legacy database without a preference stays off until explicit opt-in", async () => {
  const { generation, vault, resume, late, entries } = await race(false);
  resume.resolve();
  await late;
  await vault.disableDraftStorage(generation);
  localStorage.removeItem(storage.DRAFT_PREFERENCE);
  expect(await vault.enableDraftStorage(true)).toBe("");
  expect(storage.draftPreference()).toBe("off");
  expect(entries.size).toBe(0);
  expect(await vault.enableDraftStorage()).toBeTruthy();
});

test("concurrent encryption checks even the absent version and prunes at commit time", async () => {
  const { generation, vault, resume, late } = await race(false);
  resume.resolve();
  await late;
  const first = await vault.draftAddress("A", "computer", generation);
  const second = await vault.draftAddress("B", "computer", generation);
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  const gate = spyOn(crypto.subtle, "encrypt");
  try {
    for (const concurrent of [first, second]) {
      const paused = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      gate.mockImplementationOnce(async (...args) => {
        paused.resolve();
        await release.promise;
        return encrypt(...args);
      });
      const delayed = vault.saveSealedDraft(first, "late", () => true);
      await paused.promise;
      clock.mockReturnValue(Date.now() + 100);
      const winner = await vault.saveSealedDraft(concurrent, "newer", () => true);
      release.resolve();
      expect(!!await delayed).toBe(concurrent === second);
      expect((await vault.findSealedDraft(concurrent))?.version).toBe(winner);
    }
  } finally { gate.mockRestore(); clock.mockRestore(); }
});
