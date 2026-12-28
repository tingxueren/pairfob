import { composeDraftKey, type ComposeDraftScope } from "../../../lib/compose-draft-scope";

/** Bounded in-memory compose drafts. Prompt text never goes to localStorage. */
const MAX_DRAFTS = 32;

export type StoredComposeDraft = {
  text: string;
  error: string;
  revision: number;
};

const emptyDraft = (): StoredComposeDraft => ({ text: "", error: "", revision: 0 });

const drafts = new Map<string, StoredComposeDraft>();
const marks = new Map<string, string>();
const listeners = new Set<() => void>();
type Receipt = { id: number; text: string };
let receiptSerial = 0;
const uncertain = new Map<number, Receipt & { identity: string }>();

export function reviewPrompt(identity: string): Receipt | null {
  for (const receipt of uncertain.values()) if (receipt.identity === identity) return receipt;
  return null;
}

export function dismissPrompt(id: number): void {
  if (uncertain.delete(id)) for (const listener of listeners) listener();
}

export function keepPromptForReview(identity: string, text: string): void {
  if (!identity || !text) return;
  const id = ++receiptSerial;
  uncertain.set(id, { id, identity, text });
  if (uncertain.size > MAX_DRAFTS) uncertain.delete(uncertain.keys().next().value!);
  for (const listener of listeners) listener();
}

export function storedOwnerChanged(scope: ComposeDraftScope, identity?: string): boolean {
  const previous = marks.get(composeDraftKey(scope));
  return !!previous && previous !== identity;
}

export function hasStoredMark(scope: ComposeDraftScope, identity: string): boolean {
  return marks.get(composeDraftKey(scope)) === identity;
}

export function subscribeStoredMarks(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function mark(key: string, identity?: string): void {
  if (marks.get(key) === identity) return;
  if (identity) marks.set(key, identity);
  else marks.delete(key);
  for (const listener of listeners) listener();
}
let viewIncarnation = 0;
let lockSerial = 0;
/** Global attempt token. Must not rewind on LRU eviction or store clear. */
let revisionSerial = 0;
let heldLock = 0;
let busyOwner = 0;

/**
 * Drafts parked by a retired live field (guided compose IME transfer). While a
 * scope is parked, an ordinary capture with an empty visible draft must not
 * overwrite the parked text: the empty field belongs to the replacement
 * incarnation that never held it. Applying the draft makes it visible again
 * and retires the mark, so a later deliberate clear still sticks.
 *
 * A mark retires with its stored entry: LRU eviction, empty-entry deletion
 * and a full store clear all drop it, so the set stays bounded by MAX_DRAFTS
 * and a recreated scope never inherits stale protection.
 */
const parkedScopes = new Set<string>();

export function parkStoredDraft(scope: ComposeDraftScope): void {
  parkedScopes.add(composeDraftKey(scope));
}

export function storedDraftIsParked(scope: ComposeDraftScope): boolean {
  return parkedScopes.has(composeDraftKey(scope));
}

export function clearParkedDraft(scope: ComposeDraftScope): void {
  parkedScopes.delete(composeDraftKey(scope));
}

function touch(key: string, entry: StoredComposeDraft): void {
  drafts.delete(key);
  drafts.set(key, entry);
  while (drafts.size > MAX_DRAFTS) {
    const oldest = drafts.keys().next().value;
    if (typeof oldest !== "string") break;
    drafts.delete(oldest);
    mark(oldest);
    parkedScopes.delete(oldest);
  }
}

export function currentViewIncarnation(): number {
  return viewIncarnation;
}

/** Pane, mode, and session identity for async UI. Does not drop an in-flight lock. */
export function bumpViewIncarnation(): number {
  viewIncarnation += 1;
  return viewIncarnation;
}

export function nextPromptLockId(): number {
  lockSerial += 1;
  return lockSerial;
}

export function holdPromptLock(id: number): void {
  heldLock = id;
  busyOwner = id;
}

export function unstickPromptBusy(): boolean {
  if (!heldLock || busyOwner !== heldLock) return false;
  busyOwner = 0;
  return true;
}

export function releasePromptLock(id: number): { owned: boolean; clearedBusy: boolean } {
  if (heldLock !== id) return { owned: false, clearedBusy: false };
  heldLock = 0;
  const clearedBusy = busyOwner === id;
  if (clearedBusy) busyOwner = 0;
  return { owned: true, clearedBusy };
}

export function promptLockHeld(id: number): boolean {
  return heldLock === id;
}

export function dropPromptLocks(): void {
  heldLock = 0;
  busyOwner = 0;
}

export function readStoredDraft(scope: ComposeDraftScope): StoredComposeDraft {
  const entry = drafts.get(composeDraftKey(scope));
  return entry ? { ...entry } : emptyDraft();
}

export function writeStoredDraft(scope: ComposeDraftScope, patch: Partial<StoredComposeDraft>, owner?: string): StoredComposeDraft {
  const key = composeDraftKey(scope);
  const old = readStoredDraft(scope);
  const next = { ...old, ...patch };
  // A later capture of an unchanged string must never rebind someone else's draft.
  if (next.text !== old.text) mark(key, owner);
  else if (!next.text) mark(key, next.error ? owner ?? marks.get(key) : undefined);
  if (!next.text && !next.error && next.revision <= 0) {
    drafts.delete(key);
    parkedScopes.delete(key);
    return emptyDraft();
  }
  touch(key, next);
  return { ...next };
}

export function nextDraftRevision(): number {
  revisionSerial += 1;
  return revisionSerial;
}

export function bumpDraftRevision(scope: ComposeDraftScope): number {
  const revision = nextDraftRevision();
  writeStoredDraft(scope, { revision });
  return revision;
}

export function clearDraftStore(): void {
  uncertain.clear();
  drafts.clear();
  marks.clear();
  for (const listener of listeners) listener();
  parkedScopes.clear();
  heldLock = 0;
  busyOwner = 0;
}

export function draftStoreSize(): number {
  return drafts.size;
}
