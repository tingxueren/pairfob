import { isTurnHead } from "../../../lib/agent-trace-view";
import { isTraceMarker, type AgentTraceItem } from "../../../lib/operations";

export function sameTracePosition(before: AgentTraceItem, after: AgentTraceItem): boolean {
  if (before.type !== after.type || before.at !== after.at) return false;
  if (before.type === "tool" && after.type === "tool") {
    return before.name === after.name && before.input === after.input && before.text === after.text
      && before.detailRef === after.detailRef;
  }
  const left = before.text || "";
  const right = after.text || "";
  return left === right || ((before.type === "assistant" || before.type === "thinking") && !!left && right.startsWith(left));
}

export function retainedTracePrefix(before: readonly AgentTraceItem[], after: readonly AgentTraceItem[]): AgentTraceItem[] {
  let found = -1;
  // A page that starts inside a turn repeats its owning prompt as context.
  // It can precede retained steps, so it is not always the next trace position.
  const offsets = after[0] && isTurnHead(after[0]) ? [0, 1] : [0];
  for (const pageStart of offsets) {
    for (let start = 0; start < before.length; start += 1) {
      const length = before.length - start;
      if (length > after.length - pageStart) continue;
      let context = false;
      if (pageStart) {
        let head = start - 1;
        while (head >= 0 && !isTurnHead(before[head])) head -= 1;
        context = head >= 0 && sameTracePosition(before[head], after[0]);
        if (!context) continue;
      }
      let heads = 0;
      let meaningful = false;
      let matched = true;
      for (let offset = 0; offset < length; offset += 1) {
        const previous = before[start + offset];
        const next = after[pageStart + offset];
        if (!sameTracePosition(previous, next)) { matched = false; break; }
        if (isTurnHead(previous)) heads += 1;
        else if (!isTraceMarker(previous.type) && (previous.text?.trim()
          || previous.type === "tool" && (previous.name || previous.input || previous.detailRef))) meaningful = true;
      }
      if (!matched || !((length + Number(context) >= 2 && meaningful) || heads >= 2)) continue;
      if (!context && start > 0 && before.slice(0, start).some((item, index) =>
        sameTracePosition(item, after[pageStart]) && before.slice(index, index + length)
          .every((candidate, offset) => sameTracePosition(candidate, after[pageStart + offset])))) return [];
      if (found !== -1 && found !== start) return [];
      found = start;
    }
    if (found !== -1) return found > 0 ? [...before.slice(0, found)] : [];
  }
  return [];
}
