import { afterEach, beforeEach } from "bun:test";
import { attachLiveSession, liveSession } from "../src/features/computers/catalog-store";
import type { LiveSession, SessionEvent } from "../src/lib/protocol/session-types";
import type { ConnectionPhase } from "../src/lib/connection-phase";

/** Compose-only fixtures supply their own send adapters and no network. */
export function withConnectedCompose() {
  let previous: LiveSession | null = null;
  let phase: ConnectionPhase = "connected";
  const listeners = new Set<(event: SessionEvent) => void>();
  beforeEach(() => {
    previous = liveSession();
    phase = "connected";
    attachLiveSession({
      isConnected: () => phase === "connected",
      isChecking: () => phase === "verifying" || phase === "connecting",
      connectionPhase: () => phase,
      onEvent(listener: (event: SessionEvent) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as LiveSession);
  });
  afterEach(() => {
    attachLiveSession(previous);
    listeners.clear();
  });
  return (next: ConnectionPhase) => {
    phase = next;
    const type = next === "verifying" ? "checking" : next === "connecting" ? "reconnecting" : next;
    for (const listener of [...listeners]) listener({ type });
  };
}
