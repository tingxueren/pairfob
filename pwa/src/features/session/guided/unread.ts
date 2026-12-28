import { previewBars, unreadLines } from "../../../lib/term-unread";

/**
 * What the reader has actually seen in the pane on screen. This lives outside
 * `state` because it describes the current viewing session rather than the
 * snapshot: it keys off the pane id and starts over on its own when a different
 * pane is opened.
 */
let pane = "";
let seen: string[] = [];
let pending = 0;
let clipped = false;
let bars: number[] = [];

/** Past this it is simply "a lot" and the exact number stops helping. */
const MAX_REPORTED = 999;

function open(paneId: string): void {
  if (pane === paneId) return;
  pane = paneId;
  clipped = false;
  seen = [];
  pending = 0;
  bars = [];
}

function retainedRowShift(previous: string[], next: string[], fresh: number): number {
  if (!fresh || previous.length !== next.length || next.length - fresh < 2) return 0;
  if (!next[0].trim() || next[0] === previous[0] || previous.indexOf(next[0]) !== fresh) return 0;
  return previous.slice(fresh).every((text, index) => text === next[index]) ? fresh : 0;
}

export function noteSnapshot(paneId: string, next: string[], following: boolean): number {
  open(paneId);
  if (following) {
    clipped = false;
    seen = next;
    pending = 0;
    bars = [];
    return 0;
  }
  const fresh = unreadLines(seen, next);
  if (fresh > 0) {
    pending = Math.min(MAX_REPORTED, pending + fresh);
    bars = previewBars(next, fresh);
  }
  const shift = retainedRowShift(seen, next, fresh);
  seen = next;
  return shift;
}

export function unreadCount(): number {
  return pending;
}

export function markClipped(): void { clipped = true; }
export function historyClipped(): boolean { return clipped; }

export function unreadBars(): number[] {
  return bars;
}

/** The reader caught up: whatever is on screen now counts as seen. */
export function markCaughtUp(paneId: string, next: string[]): void {
  open(paneId);
  clipped = false;
  seen = next;
  pending = 0;
  bars = [];
}
