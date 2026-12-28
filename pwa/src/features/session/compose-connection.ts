import { computersStore, liveSession } from "../computers/catalog-store";
import { connectionStore, networkOnline } from "../connection/connection-store";
import { connectionPhaseOf } from "../../lib/connection-phase";
import { subscribeCatalogProof, targetPending } from "./recovery/owner";

export type ComposeBlock = "offline" | "verifying" | "connecting";

/** A draft is local. Only an established transport can take a send, Enter or stop. */
export function composeBlock(): ComposeBlock | null {
  if (!networkOnline()) return "offline";
  const session = liveSession();
  if (!session) return "offline";
  const phase = connectionPhaseOf(session);
  if (phase === "connected" && session.isConnected()) return targetPending(session) ? "verifying" : null;
  return phase === "disconnected" ? "offline" : phase === "connecting" ? "connecting" : "verifying";
}

/** A probe can change the live socket's phase without publishing to either store. */
export function subscribeComposeConnection(changed: () => void): () => void {
  let owner = liveSession();
  let previous = composeBlock();
  const publish = () => {
    const next = composeBlock();
    if (next === previous) return;
    previous = next;
    changed();
  };
  const bind = () => owner?.onEvent?.(event => {
    if (event.type === "checking" || event.type === "connected" || event.type === "disconnected" ||
        event.type === "reconnecting" || event.type === "terminal") publish();
  });
  let release = bind();
  const detach = computersStore.subscribe(() => {
    if (owner === liveSession()) return;
    release?.();
    owner = liveSession();
    previous = composeBlock();
    release = bind();
    changed();
  });
  const stop = connectionStore.subscribe(publish);
  const proof = subscribeCatalogProof(publish);
  return () => { proof(); stop(); detach(); release?.(); };
}
