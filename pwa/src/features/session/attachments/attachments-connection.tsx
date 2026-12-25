/**
 * Connection recovery for attachments on either relay or P2P. Explicit
 * recovery probes the existing session without changing the network preference.
 * The tray reacts to readiness; paused uploads still need an explicit resume.
 */
import { useSyncExternalStore } from "react";
import { connectionStore } from "../../connection/connection-store";
import { computersStore, liveSession } from "../../computers/catalog-store";
import { capabilitiesStore } from "../../operations/capabilities-store";
import { attachmentConnectionReady, scopeMatches } from "./attachments-context";
import type { AttachmentScope } from "./attach-model";

export function subscribeAttachmentConnection(listener: () => void): () => void {
  let currentSession = liveSession();
  let unsubSession = currentSession?.onEvent?.(listener);
  const rebindSession = () => {
    const nextSession = liveSession();
    if (nextSession === currentSession) return;
    unsubSession?.();
    currentSession = nextSession;
    unsubSession = currentSession?.onEvent?.(listener);
  };
  const subscriptions = [
    connectionStore.subscribe(listener),
    computersStore.subscribe(() => {
      rebindSession();
      listener();
    }),
    capabilitiesStore.subscribe(listener),
  ];
  return () => {
    unsubSession?.();
    unsubSession = undefined;
    currentSession = null;
    subscriptions.forEach(unsubscribe => unsubscribe?.());
  };
}

export function useAttachmentConnectionReady(): boolean {
  return useSyncExternalStore(subscribeAttachmentConnection, attachmentConnectionReady);
}

/** Outcome of the last explicit attempt; "idle" until the reader asks. */
export type ConnectAttempt = "idle" | "connecting" | "failed";

let attempt: ConnectAttempt = "idle";
let pending: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

function setAttempt(next: ConnectAttempt): void {
  if (attempt === next) return;
  attempt = next;
  for (const listener of listeners) listener();
}

export function connectAttempt(): ConnectAttempt {
  return attempt;
}

export function subscribeConnectAttempt(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Ask for a verified connection on behalf of `scope`. Concurrent taps share
 * one attempt. The read-only ping waits for connection recovery.
 */
export function connectAttachment(scope: AttachmentScope): Promise<boolean> {
  if (attachmentConnectionReady()) return Promise.resolve(true);
  if (pending) return pending;
  if (!scopeMatches(scope) || connectionStore.get().transportSwitching) return Promise.resolve(false);
  const session = liveSession();
  if (!session) return Promise.resolve(false);
  setAttempt("connecting");
  pending = (async () => {
    try {
      session.reconnectNow("probe");
      await session.ping(Date.now());
    } catch {
      // Keep the files and report recovery failure in the tray.
    }
    const ok = attachmentConnectionReady() && liveSession() === session && scopeMatches(scope);
    setAttempt(ok ? "idle" : "failed");
    return ok;
  })().finally(() => { pending = null; });
  return pending;
}

/** Test/teardown helper. */
export function resetAttachmentConnectAttempt(): void {
  pending = null;
  setAttempt("idle");
}
