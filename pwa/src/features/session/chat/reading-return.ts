import { pendingReadingPlace, takeReadingPlace, type ReadingPlace } from "../../../lib/agent-trace-cache";
import { liveSession } from "../../computers/catalog-store";
import { currentViewIncarnation } from "../drafts/compose-drafts";
import { paneOwnerKey } from "../pane-owner";
import { isAgentChat, openPaneId } from "../session-store";
import { applyTrace, chatSnapshot, currentTraceOwnerVersion, type ChatRecord } from "./trace-store";
import { restoreReadingPlace } from "./viewport";

type Search = NonNullable<ChatRecord["readingReturn"]>;

/** A deliberate scroll, prompt or choice of the latest turn retires this invitation. */
export function dismissReadingReturn(): void {
  const offer = chatSnapshot().readingReturn;
  if (!offer) return;
  takeReadingPlace(offer.ownerKey);
  applyTrace({ readingReturn: null });
}

function restore(stream: HTMLElement, place: Readonly<ReadingPlace>): boolean {
  if (!restoreReadingPlace(stream, place)) return false;
  takeReadingPlace(place.ownerKey);
  applyTrace({ readingReturn: null, agentTraceFollow: false, agentTraceUnread: place.unread });
  return true;
}

/** Only the first paint may move automatically. Later polls and prepends
 * leave a missed position alone until the reader explicitly looks for it. */
export function restoreReturnedPage(stream: HTMLElement, ownerKey: string): boolean {
  const chat = chatSnapshot();
  if (chat.readingReturn || chat.agentTraceLoadState !== "ready" || !chat.agentTraceItems.length) return false;
  const place = pendingReadingPlace(ownerKey);
  if (!place) return false;
  if (restore(stream, place)) return true;
  if (chat.agentTraceNext) applyTrace({ readingReturn: { ownerKey, phase: "offer" } });
  else takeReadingPlace(ownerKey);
  return false;
}

/** Search the visible turns and at most one older page per tap. Older reads
 * still belong to the ordinary trace lane. Never issue our own session RPC. */
export async function findReadingPlace(
  stream: HTMLElement,
  readEarlier: (current: () => boolean) => Promise<void>,
): Promise<boolean> {
  const { readingReturn: offer } = chatSnapshot();
  const session = liveSession();
  const ownerKey = paneOwnerKey(openPaneId());
  const place = pendingReadingPlace(ownerKey);
  if (!offer || offer.ownerKey !== ownerKey || offer.phase === "loading" || offer.phase === "missing"
    || !place || !session || !isAgentChat() || !stream.isConnected) return false;
  if (restore(stream, place)) return true;
  const incarnation = currentViewIncarnation();
  const version = currentTraceOwnerVersion();
  const active = () => chatSnapshot().readingReturn?.phase === "loading"
    && chatSnapshot().readingReturn?.ownerKey === ownerKey && pendingReadingPlace(ownerKey) === place;
  const current = () => active() && liveSession() === session && stream.isConnected && isAgentChat()
    && paneOwnerKey(openPaneId()) === ownerKey && currentViewIncarnation() === incarnation
    && currentTraceOwnerVersion() === version;
  const set = (phase: Search["phase"]) => applyTrace({ readingReturn: { ownerKey, phase } });
  set("loading");
  try {
    if (!current()) return false;
    const cursor = chatSnapshot().agentTraceNext;
    if (cursor && session.isConnected()) await readEarlier(current);
    if (!current()) return false;
    const chat = chatSnapshot();
    if (chat.agentTraceNext && (!session.isConnected() || chat.agentTraceLoadState === "error")) set("retry");
    else if (restore(stream, place)) return true;
    else if (!chat.agentTraceNext || chat.agentTraceNext === cursor) {
      takeReadingPlace(ownerKey);
      set("missing");
    } else set("more");
    return false;
  } finally {
    // Leaving a view or retiring a read must not leave its button spinning.
    if (active()) set("offer");
  }
}
