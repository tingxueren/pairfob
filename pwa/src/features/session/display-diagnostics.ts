import { recordConnectionDiagnostic } from "../../lib/protocol/connection-diagnostics";
import { liveSession } from "../computers/catalog-store";

const sampled = new WeakMap<object, Map<string, number>>();

export function noteDisplayDelay(event: "guided_patch_slow" | "terminal_write_slow", duration: number,
  inputDelay?: number, scrollDelay?: number): void {
  if (duration < 50 && (inputDelay ?? 0) < 500 && (scrollDelay ?? 0) < 500) return;
  const session = liveSession();
  if (!session || globalThis.document?.hidden) return;
  const now = performance.now();
  const last = sampled.get(session) ?? new Map<string, number>();
  if (now - (last.get(event) ?? -Infinity) < 15_000) return;
  const context = session.diagnosticContext?.();
  const foreground = context?.recovery_elapsed_ms ?? Infinity;
  if (Math.max(duration, inputDelay ?? 0, scrollDelay ?? 0) > foreground) return;
  last.set(event, now);
  sampled.set(session, last);
  recordConnectionDiagnostic({ ...context, event, elapsed_ms: duration, input_to_write_ms: inputDelay, scroll_to_write_ms: scrollDelay });
}
