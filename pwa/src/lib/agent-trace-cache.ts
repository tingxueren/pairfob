import type { AgentTraceDetail, AgentTraceItem } from "./operations";

export type AgentTraceViewport = {
  /** Stable rendered-message content key, never a DOM node. */
  anchor: string;
  /** Duplicate occurrence from the leading and trailing edges. */
  ordinal?: number;
  ordinalFromEnd?: number;
  /** Which edge stays stable for the update being applied. */
  edge?: "start" | "end";
  /** Anchor top relative to the scrollport top. */
  offset: number;
  /** Fallback for old markup or an anchor no longer present. */
  scrollTop: number;
  follow: boolean;
  unread: boolean;
};

export type AgentTraceCacheEntry = {
  items: AgentTraceItem[];
  nextCursor: string | null;
  note: string;
  truncated: boolean;
  signature: string;
  tail: number;
  /** Full daemon/session/pane/occupant identity. Missing only on legacy callers. */
  ownerKey?: string;
  viewport?: AgentTraceViewport;
};

const MAX_CACHED_PANES = 6;
const MAX_DETAILS_PER_PANE = 32;
const entries = new Map<string, AgentTraceCacheEntry>();
// Only a compact locator travels with a pooled computer. A DOM anchor can
// include a prompt excerpt, so never carry the raw string across a switch.
export type ReadingPlace = Pick<AgentTraceViewport, "offset" | "ordinal" | "unread"> & {
  ownerKey: string;
  anchorId: number;
};
const returning = new Map<string, ReadingPlace>();

/** FNV-1a for matching a turn within an already authenticated pane. */
export function readingAnchorId(anchor: string): number {
  let value = 2166136261;
  for (let i = 0; i < anchor.length; i++) value = Math.imul(value ^ anchor.charCodeAt(i), 16777619);
  return value >>> 0;
}

export function readingPlaces(): ReadingPlace[] {
  const places = new Map(returning);
  for (const { ownerKey, viewport } of entries.values()) {
    if (!ownerKey || !viewport) continue;
    // While the reader decides whether to search older pages, the visible
    // tail is a fallback. A second computer switch must not overwrite the mark.
    if (viewport.follow && returning.has(ownerKey)) continue;
    places.delete(ownerKey);
    if (!viewport.follow && viewport.anchor && !viewport.ordinal && !viewport.ordinalFromEnd) {
      const { anchor, offset, ordinal, unread } = viewport;
      places.set(ownerKey, { ownerKey, anchorId: readingAnchorId(anchor), offset, ordinal, unread });
    }
  }
  return [...places.values()].slice(-MAX_CACHED_PANES);
}

export function adoptReadingPlaces(places: readonly ReadingPlace[]): void {
  returning.clear();
  for (const place of places) returning.set(place.ownerKey, place);
}

export function pendingReadingPlace(ownerKey: string): Readonly<ReadingPlace> | undefined {
  return returning.get(ownerKey);
}

export function takeReadingPlace(ownerKey: string): ReadingPlace | undefined {
  const place = returning.get(ownerKey);
  returning.delete(ownerKey);
  return place;
}
const details = new Map<string, Map<string, AgentTraceDetailState>>();
let detailRevision = 0;

export type AgentTraceDetailState = {
  status: "idle" | "loading" | "ready" | "error";
  detail?: AgentTraceDetail;
  message?: string;
};

/**
 * What a reader gets back, detached from the cache. The stored page is frozen
 * published data, so only the array and the viewport are copied here; cloning
 * every item would run per scroll event and per poll for nothing.
 */
function copy(entry: AgentTraceCacheEntry): AgentTraceCacheEntry {
  return {
    ...entry,
    items: entry.items.slice(),
    ...(entry.viewport ? { viewport: { ...entry.viewport } } : {}),
  };
}

/** Short-lived screen cache only; daemon changes clear it before another computer can reuse a pane id. */
export function cacheAgentTrace(paneId: string, entry: AgentTraceCacheEntry): void {
  if (!paneId) return;
  const previous = entries.get(paneId);
  const sameOwner = previous && entry.ownerKey === previous.ownerKey;
  const next = entry.viewport || !sameOwner || !previous?.viewport
    ? entry
    : { ...entry, viewport: previous.viewport };
  entries.delete(paneId);
  entries.set(paneId, { ...next, items: next.items.slice(), viewport: next.viewport ? { ...next.viewport } : undefined });
  while (entries.size > MAX_CACHED_PANES) {
    const oldest = entries.keys().next().value;
    if (typeof oldest !== "string") break;
    entries.delete(oldest);
    if (details.delete(oldest)) detailRevision += 1;
  }
}

export function cachedAgentTrace(paneId: string, ownerKey?: string): AgentTraceCacheEntry | null {
  const entry = entries.get(paneId);
  if (!entry || (ownerKey && entry.ownerKey && entry.ownerKey !== ownerKey)) return null;
  entries.delete(paneId);
  entries.set(paneId, entry);
  return copy(entry);
}

export function cacheAgentTraceViewport(paneId: string, ownerKey: string, viewport: AgentTraceViewport): void {
  const entry = entries.get(paneId);
  if (!entry || (entry.ownerKey && entry.ownerKey !== ownerKey)) return;
  // A scroll event updates the reading place per frame. The page and its items
  // keep their identity; only the small viewport record is replaced.
  entry.ownerKey = entry.ownerKey ?? ownerKey;
  entry.viewport = { ...viewport };
  entries.delete(paneId);
  entries.set(paneId, entry);
}

/** Update who is reading (follow, unread) without re-measuring a stream that may no longer be laid out. */
export function cacheAgentTracePosture(paneId: string, ownerKey: string, posture: { follow: boolean; unread: boolean }): void {
  const entry = entries.get(paneId);
  if (!entry?.viewport || (entry.ownerKey && entry.ownerKey !== ownerKey)) return;
  entry.viewport = { ...entry.viewport, follow: posture.follow, unread: posture.unread };
}

/** Keep the transcript but not the reading place: the next visit starts at the latest turn. */
export function forgetAgentTraceViewport(paneId: string): void {
  const entry = entries.get(paneId);
  if (entry?.ownerKey) returning.delete(entry.ownerKey);
  if (entry) delete entry.viewport;
}

export function forgetAgentTrace(paneId: string): void {
  forgetAgentTraceViewport(paneId);
  entries.delete(paneId);
  if (details.delete(paneId)) detailRevision += 1;
}

export function clearAgentTraceCache(): void {
  returning.clear();
  entries.clear();
  if (details.size) detailRevision += 1;
  details.clear();
}

export function agentTraceDetailRevision(): number {
  return detailRevision;
}

export function agentTraceDetailState(paneId: string, detailRef: string): AgentTraceDetailState {
  return details.get(paneId)?.get(detailRef) ?? { status: "idle" };
}

export function setAgentTraceDetailState(paneId: string, detailRef: string, value: AgentTraceDetailState): void {
  let pane = details.get(paneId);
  if (!pane) {
    pane = new Map();
    details.set(paneId, pane);
  }
  pane.delete(detailRef);
  pane.set(detailRef, value);
  while (pane.size > MAX_DETAILS_PER_PANE) {
    const oldest = pane.keys().next().value;
    if (typeof oldest !== "string") break;
    pane.delete(oldest);
  }
  detailRevision += 1;
}
