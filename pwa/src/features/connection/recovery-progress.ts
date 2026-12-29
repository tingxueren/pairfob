import { recordConnectionDiagnostic } from "../../lib/protocol/connection-diagnostics";
import type { RecoveryClock } from "../../lib/protocol/recovery-diagnostics";
import type { LiveSession } from "../../lib/protocol/session-types";

type RecoveryStep = "recovery_cached_view" | "recovery_first_data" | "recovery_send_ready";
type ReadKind = "AgentTrace" | "PaneRead" | "Snapshot" | "TerminalFrame";
const recorded = new WeakMap<RecoveryClock, Set<RecoveryStep>>();

/**
 * A foreground probe can finish before its screen refreshes. Keep one sample
 * per step and per recovery. A read carries the clock from request time so a
 * late reply cannot be attributed to a later foreground return. The caller
 * supplies the active session at publication, never a pooled lookup.
 */
export function noteRecoveryStep(
  active: LiveSession | null,
  clock: RecoveryClock | undefined,
  event: RecoveryStep,
  code?: ReadKind,
): void {
  if (!active || !clock || active.connectionRecovery?.() !== clock) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  const needsConnection = event !== "recovery_cached_view";
  if (active.isConnected() !== needsConnection) return;
  const seen = recorded.get(clock) ?? new Set<RecoveryStep>();
  if (seen.has(event)) return;
  const { machine_no, recovery_id, recovery_elapsed_ms } = clock();
  if (recovery_id === undefined || recovery_elapsed_ms === undefined) return;
  seen.add(event);
  recorded.set(clock, seen);
  recordConnectionDiagnostic({ event, code, machine_no, recovery_id, recovery_elapsed_ms });
}
