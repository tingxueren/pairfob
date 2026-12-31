import { fitOperationPrompt, OPERATION_INPUT_LIMITS } from "./operations";
import { identityDigest } from "./pane-bookmark";
import {
  configuredGeneration, currentVault, DRAFT_PREFERENCE, DRAFT_REVOCATION, DRAFT_TTL, draftPreference, draftRowsChanged, draftTransaction, pruneDrafts,
  type SealedDraft, type Vault,
} from "./draft-storage";

export type DraftAddress = { id: string; daemonId: string; generation: string };
const bytes = new TextEncoder();
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
const version = (iv: Uint8Array) => Array.from(iv, value => value.toString(16).padStart(2, "0")).join("");

export async function draftAddress(identity: string, daemonId: string, generation: string): Promise<DraftAddress> {
  return { id: await identityDigest(JSON.stringify(["pairfob-local-drafts-v1", generation, identity])), daemonId, generation };
}

function params({ id, daemonId, generation }: DraftAddress, at: number, iv: Uint8Array<ArrayBuffer>): AesGcmParams {
  return { name: "AES-GCM", iv, tagLength: 128,
    additionalData: bytes.encode(JSON.stringify([1, generation, daemonId, id, at])) };
}

async function unlock(generation: string, prune = false): Promise<CryptoKey> {
  return draftTransaction<CryptoKey>(prune ? "readwrite" : "readonly", ({ rows, vault }, done) => {
    if (!currentVault(vault, generation)) throw new Error("Local draft key unavailable");
    if (prune) pruneDrafts(rows);
    done(vault.key);
  });
}

export async function checkDraftStorage(generation: string): Promise<void> {
  await checkKey(await unlock(generation, true));
}

async function checkKey(key: CryptoKey): Promise<void> {
  const config = { name: "AES-GCM", iv: random(12) };
  const sealed = await crypto.subtle.encrypt(config, key, bytes.encode("check"));
  const opened = await crypto.subtle.decrypt(config, key, sealed);
  if (new TextDecoder().decode(opened) !== "check") throw new Error("Local draft check failed");
}

export async function enableDraftStorage(automatic = false): Promise<string> {
  const revocation = localStorage.getItem(DRAFT_REVOCATION);
  const previous = draftPreference();
  const generation = version(random(16));
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const candidate = await draftTransaction<Vault | null>("readwrite", ({ meta, vault }, done) => {
    if (currentVault(vault, configuredGeneration())) return done(vault);
    const probeKey = () => {
      const probe = `probe:${generation}`;
      meta.put({ generation, key } satisfies Vault, probe);
      const read = meta.get(probe);
      read.onsuccess = () => done(read.result);
      meta.delete(probe);
    };
    if (!automatic) return probeKey();
    const fresh = meta.get("fresh");
    fresh.onsuccess = () => {
      if (draftPreference() !== null) return done(null);
      if (fresh.result === true && !vault) return probeKey();
      localStorage.setItem(DRAFT_PREFERENCE, "off");
      done(null);
    };
  });
  if (candidate === null) return "";
  await checkKey(candidate.key);
  const selected = await draftTransaction<string>("readwrite", ({ meta, rows, vault }, done) => {
    if (revocation !== localStorage.getItem(DRAFT_REVOCATION)) return done("");
    if (currentVault(vault, configuredGeneration())) return done(vault.generation);
    const preference = draftPreference();
    if (automatic && preference !== null) return done("");
    if (preference !== previous || candidate.generation !== generation) throw new Error("Draft preference changed");
    rows.clear();
    meta.delete("fresh");
    meta.put(candidate, "key");
    meta.transaction.addEventListener("abort", () => {
      if (configuredGeneration() !== generation) return;
      if (previous === null) localStorage.removeItem(DRAFT_PREFERENCE);
      else localStorage.setItem(DRAFT_PREFERENCE, previous);
    });
    localStorage.setItem(DRAFT_PREFERENCE, generation);
    done(generation);
  });
  if (selected && selected !== candidate.generation) await checkDraftStorage(selected);
  return selected;
}

export async function disableDraftStorage(generation: string): Promise<void> {
  if (configuredGeneration() === generation) {
    try { localStorage.setItem(DRAFT_REVOCATION, version(random(16))); } catch { /* Still try to opt out. */ }
    try { localStorage.setItem(DRAFT_PREFERENCE, "off"); } catch { /* Still remove the key. */ }
  }
  await draftTransaction<void>("readwrite", ({ meta, rows, vault }, done) => {
    if (!vault || vault.generation === generation || !configuredGeneration()) {
      meta.clear();
      rows.clear();
    }
    done();
  });
  if (localStorage.getItem(DRAFT_PREFERENCE) !== "off") throw new Error("Could not clear draft preference");
}

export async function saveSealedDraft(address: DraftAddress, text: string, current: () => boolean,
  expected?: string | null): Promise<string | null> {
  if (!current() || !text || fitOperationPrompt(text).truncated) return null;
  const { id, daemonId, generation } = address;
  const baseline = expected === undefined ? (await findSealedDraft(address))?.version ?? null : expected;
  const key = await unlock(generation);
  if (!current()) return null;
  const iv = random(12);
  const at = Date.now();
  const ciphertext = await crypto.subtle.encrypt(params(address, at, iv), key, bytes.encode(text));
  if (!current()) return null;
  const receipt = await draftTransaction<string | null>("readwrite", ({ rows, vault }, done) => {
    if (!current() || !currentVault(vault, generation)) return done(null);
    const read = rows.get(id);
    read.onsuccess = () => {
      const row = read.result as SealedDraft | undefined;
      if (!current() || !currentVault(vault, generation) || (row ? version(row.iv) : null) !== baseline) return done(null);
      rows.put({ id, daemonId, at, iv, ciphertext } satisfies SealedDraft);
      pruneDrafts(rows, Math.max(at, Date.now()));
      done(version(iv));
    };
  });
  if (receipt) draftRowsChanged();
  return receipt;
}

export type DraftReceipt = { version: string; expires: number };

/** A prompt remains sealed until the reader asks for it. A changed version
 * between displaying, inspecting and applying the draft invalidates the offer. */
async function readRow(address: DraftAddress): Promise<{ row: SealedDraft; key: CryptoKey } | null> {
  const { generation, daemonId, id } = address;
  return draftTransaction("readwrite", ({ rows, vault }, done) => {
    if (!currentVault(vault, generation)) return done(null);
    const read = rows.get(id);
    read.onsuccess = () => {
      const row = read.result as SealedDraft | undefined;
      if (!row) return done(null);
      const now = Date.now();
      if (row.daemonId !== daemonId || !Number.isSafeInteger(row.at) || row.at > now || now - row.at >= DRAFT_TTL
        || !(row.iv instanceof Uint8Array) || row.iv.byteLength !== 12
        || !(row.ciphertext instanceof ArrayBuffer) || row.ciphertext.byteLength > OPERATION_INPUT_LIMITS.prompt + 16) {
        rows.delete(id);
        return done(null);
      }
      done({ row, key: vault.key });
    };
  });
}

export async function findSealedDraft(address: DraftAddress): Promise<DraftReceipt | null> {
  const stored = await readRow(address);
  return stored ? { version: version(stored.row.iv), expires: stored.row.at + DRAFT_TTL } : null;
}

export async function openSealedDraft(address: DraftAddress, receipt: DraftReceipt): Promise<string | null> {
  const stored = await readRow(address);
  if (!stored || version(stored.row.iv) !== receipt.version) return null;
  const { row, key } = stored;
  const plain = await crypto.subtle.decrypt(params(address, row.at, row.iv), key, row.ciphertext);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(plain);
  if (receipt.expires <= Date.now() || configuredGeneration() !== address.generation || fitOperationPrompt(text).truncated) return null;
  return text || null;
}

export async function eraseSealedDraft(address: DraftAddress, expected: string): Promise<boolean> {
  const { id, generation } = address;
  const erased = await draftTransaction<boolean>("readwrite", ({ rows, vault }, done) => {
    if (!currentVault(vault, generation)) return done(false);
    const read = rows.get(id);
    read.onsuccess = () => {
      const row = read.result as SealedDraft | undefined;
      if (!row || !expected || version(row.iv) !== expected) return done(false);
      rows.delete(id);
      done(true);
    };
  });
  if (erased) draftRowsChanged();
  return erased;
}
