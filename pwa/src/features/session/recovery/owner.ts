import type { LiveSession } from "../../../lib/protocol/session-types";
import { runtimeLiveness } from "../../../lib/runtime-liveness";
import { currentDaemonId, currentDeviceId, currentHerdSession, liveSession } from "../../computers/catalog-store";
import { networkOnline, phase } from "../../connection/connection-store";
import { liveView } from "../../connection/generations";
import { runtimeStore } from "../../connection/runtime-store";
import { dashboardStore } from "../../dashboard/catalog-store";

/** Retained cards are useful to draw, but never authorise a return or a draft. */
let fresh: { session: LiveSession; view: number; herd: string | null } | null = null;
const observers = new Set<() => void>();

export function subscribeCatalogProof(listener: () => void): () => void {
  observers.add(listener);
  return () => { observers.delete(listener); };
}

export function noteFreshCatalog(session: LiveSession): void {
  if (liveSession() !== session) return;
  fresh = { session, view: liveView(), herd: currentHerdSession() };
  for (const listener of observers) listener();
}

export function retireCatalogProof(): void {
  if (!fresh) return;
  fresh = null;
  for (const listener of observers) listener();
}

export function catalogVerified(): boolean {
  const session = liveSession();
  return !!session && fresh?.session === session && fresh.view === liveView() && fresh.herd === currentHerdSession()
    && phase() === "live" && dashboardStore.get().snapshotLoaded && !runtimeStore.get().identityPending
    && runtimeLiveness({ connected: session.isConnected(), networkOnline: networkOnline(),
      runtimeKind: runtimeStore.get().runtimeKind }) === "live";
}

export type RecoveryOwner = {
  daemonId: string;
  deviceId: string;
  paneId: string;
  identity: string;
  agentConfirmed: boolean;
};

/**
 * Core has no named runtime session. Some backends can identify a terminal
 * without binding its foreground agent. Such a match must be reviewed as a
 * terminal, never described as a verified conversation.
 */
export function recoveryOwner(paneId: string): RecoveryOwner | null {
  const deviceId = currentDeviceId();
  const daemonId = currentDaemonId();
  if (!paneId || !deviceId || !daemonId || !catalogVerified()) return null;
  const rows = dashboardStore.get().agents.filter(card => card.paneId === paneId);
  const row = rows[0];
  if (rows.length !== 1 || !row?.terminalId?.trim() || row.launchPending || !row.workspaceId) return null;
  const identity = JSON.stringify([
    daemonId, deviceId, runtimeStore.get().runtimeKind, currentHerdSession(), row.runtimeSession ?? null,
    paneId, row.workspaceId, row.tabId ?? null, row.terminalId, row.agent, row.agentInstanceId ?? null,
  ]);
  return { daemonId, deviceId, paneId, identity,
    agentConfirmed: Boolean(row.agent && row.agentInstanceId && row.historyAvailable) };
}
