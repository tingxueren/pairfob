import { isTurnHead, mergeAgentTraceSegments, submittedText } from "../../../lib/agent-trace-view";
import { isTraceMarker, type AgentTraceItem, type AgentTracePage } from "../../../lib/operations";
import { applyTrace, chatSnapshot, clearPendingTurn, type ChatRecord } from "./trace-store";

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
  const priorTail = current.agentTraceItems.slice(kept);
  const prefix = kept > 0 && traceSegmentsOverlap(priorTail, page.items)
    ? current.agentTraceItems.slice(0, kept)
    : [];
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

/** Tool outputs and live text may grow in place without moving the event itself. */
function sameTracePosition(before: AgentTraceItem, after: AgentTraceItem): boolean {
  if (before.type !== after.type) return false;
  if (before.type === "tool" && after.type === "tool") {
    return before.name === after.name && before.input === after.input && before.text === after.text;
  }
  const left = before.text || "";
  const right = after.text || "";
  return left === right || ((before.type === "assistant" || before.type === "thinking") && right.startsWith(left));
}

function traceSegmentsOverlap(before: readonly AgentTraceItem[], after: readonly AgentTraceItem[]): boolean {
  for (let left = 0; left < before.length; left += 1) {
    for (let right = 0; right < after.length; right += 1) {
      let count = 0;
      let agentEvent = false;
      let marker = false;
      while (
        left + count < before.length && right + count < after.length &&
        sameTracePosition(before[left + count], after[right + count])
      ) {
        const item = before[left + count];
        agentEvent ||= !isTurnHead(item) && !isTraceMarker(item.type);
        marker ||= isTraceMarker(item.type);
        count += 1;
      }
      // Repeated prompts and textless markers ("/compact" then a compaction)
      // recur after a branch/reset. A matching agent event, or two adjacent
      // prompts, prove continuity strongly enough to keep the loaded prefix.
      if (agentEvent || (count >= 2 && !marker)) return true;
    }
  }
  return false;
}

function pendingBoundary(items: readonly AgentTraceItem[]): number {
  const baseline = chatSnapshot().agentTracePendingBase;
  let index = 0;
  while (index < baseline.length && index < items.length && sameTracePosition(baseline[index], items[index])) {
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
