import { isTurnHead, mergeAgentTraceSegments, submittedText } from "../../../lib/agent-trace-view";
import { type AgentTraceItem, type AgentTracePage } from "../../../lib/operations";
import { applyTrace, chatSnapshot, clearPendingTurn, type ChatRecord } from "./trace-store";
import { retainedTracePrefix, sameTracePosition } from "./trace-continuity";

function fingerprint(items: readonly AgentTraceItem[]): string {
  return JSON.stringify(items);
}

export function applyTracePage(page: AgentTracePage, older: boolean): boolean {
  if (older) {
    if (!page.items.length) {
      const changed = chatSnapshot().agentTraceNext !== page.nextCursor;
      if (changed) applyTrace({ agentTraceNext: page.nextCursor });
      return changed;
    }
    const tailWasWholeView = chatSnapshot().agentTraceItems.length === chatSnapshot().agentTraceTail;
    const merged = mergeAgentTraceSegments(page.items, chatSnapshot().agentTraceItems);
    const patch: Partial<ChatRecord> = {
      agentTraceItems: merged.items,
      agentTraceNext: page.nextCursor,
      agentTraceOlder: chatSnapshot().agentTraceOlder + 1,
    };
    if (tailWasWholeView) patch.agentTraceTail = Math.max(0, chatSnapshot().agentTraceTail - merged.overlap);
    applyTrace(patch);
    absorbPending(chatSnapshot().agentTraceItems);
    return true;
  }
  const sig = fingerprint(page.items);
  const current = chatSnapshot();
  // A terminal page is the complete authoritative history. In particular, a
  // branch/reset must not retain an older prefix loaded for the prior history.
  if (page.nextCursor === null) {
    // Identical history writes nothing: a poll that found the transcript as it
    // already stands must not publish a render of it.
    const changed = fingerprint(current.agentTraceItems) !== sig || current.agentTraceNext !== null;
    if (changed) {
      applyTrace({
        agentTraceItems: [...page.items],
        agentTraceTail: page.items.length,
        agentTraceSig: sig,
        agentTraceNext: null,
      });
    }
    absorbPending(page.items);
    return changed;
  }
  if (sig === current.agentTraceSig) {
    const changed = current.agentTraceItems.length === current.agentTraceTail && current.agentTraceNext !== page.nextCursor;
    if (changed) applyTrace({ agentTraceNext: page.nextCursor });
    absorbPending(page.items);
    return changed;
  }
  const kept = Math.max(0, current.agentTraceItems.length - current.agentTraceTail);
  const prefix = kept > 0 ? retainedTracePrefix(current.agentTraceItems, page.items) : [];
  const merged = mergeAgentTraceSegments(prefix, page.items);
  const patch: Partial<ChatRecord> = {
    agentTraceItems: merged.items,
    agentTraceTail: page.items.length - merged.overlap,
    agentTraceSig: sig,
  };
  if (prefix.length === 0) patch.agentTraceNext = page.nextCursor;
  applyTrace(patch);
  absorbPending(chatSnapshot().agentTraceItems);
  return true;
}

function absorbPending(items: readonly AgentTraceItem[]): void {
  const pending = submittedText(chatSnapshot().agentTracePending);
  if (!pending) return;
  const boundary = pendingBoundary(items);
  if (items.slice(boundary).some((item) => isTurnHead(item) && submittedText(item.text || "") === pending)) {
    const progress = chatSnapshot().promptProgress;
    if (progress) applyTrace({ promptProgress: { ...progress, phase: "recorded" } });
    clearPendingTurn();
  }
}

function pendingBoundary(items: readonly AgentTraceItem[]): number {
  const baseline = chatSnapshot().agentTracePendingBase;
  let index = 0;
  while (index < baseline.length && index < items.length) {
    const before = baseline[index];
    const after = items[index];
    if (!sameTracePosition(before.at == null || after.at == null ? { ...before, at: after.at } : before, after)) break;
    index += 1;
  }
  return index;
}

export function visibleItems(): AgentTraceItem[] {
  const pending = chatSnapshot().agentTracePending.trim();
  if (!pending) return [...chatSnapshot().agentTraceItems];
  const boundary = pendingBoundary(chatSnapshot().agentTraceItems);
  return [
    ...chatSnapshot().agentTraceItems.slice(0, boundary),
    { type: "user", text: pending, pending: true },
    ...chatSnapshot().agentTraceItems.slice(boundary),
  ];
}
