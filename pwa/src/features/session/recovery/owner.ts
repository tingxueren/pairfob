import type { DashboardAgentCard } from "../../../lib/dashboard";
import type { LiveSession } from "../../../lib/protocol/session-types";
import { resetRuntimeConfigReads } from "../../../lib/protocol/runtime-config-read";
import { runtimeLiveness } from "../../../lib/runtime-liveness";
import { currentDaemonId, currentDeviceId, currentHerdSession, liveSession } from "../../computers/catalog-store";
import { networkOnline, phase } from "../../connection/connection-store";
import { liveView } from "../../connection/generations";
import { runtimeStore } from "../../connection/runtime-store";
import { dashboardStore } from "../../dashboard/catalog-store";

/** Retained cards are useful to draw, but never authorise a return or a draft. */
let fresh: {
  at: number;
  session: LiveSession;
  view: number;
  herd: string | null;
  device: string | null;
  daemon: string | null;
} | null = null;
const observers = new Set<() => void>();
let revision = 0;

export function catalogRevision(): number { return revision; }

const recovery = new WeakMap<LiveSession, { configReady: boolean }>();

export function requireFreshTarget(session: LiveSession): void {
  resetRuntimeConfigReads();
  recovery.set(session, { configReady: false });
  fresh = null;
  for (const listener of observers) listener();
}

export function targetPending(session: LiveSession): boolean {
  return recovery.has(session);
}

export function acceptTargetConfig(session: LiveSession): () => void {
  const attempt = recovery.get(session);
  return () => {
    if (attempt && recovery.get(session) === attempt) recovery.set(session, { configReady: true });
  };
}

export function catalogReadCurrent(session: LiveSession): () => boolean {
  const attempt = recovery.get(session);
  return () => attempt === recovery.get(session);
}

export function subscribeCatalogProof(listener: () => void): () => void {
  observers.add(listener);
  return () => { observers.delete(listener); };
}

export function noteFreshCatalog(session: LiveSession): void {
  if (liveSession() !== session) return;
  const attempt = recovery.get(session);
  if (attempt && (!attempt.configReady || !session.isConnected() || !networkOnline() || session.isChecking?.())) return;
  recovery.delete(session);
  revision++;
  fresh = { at: Date.now(), session, view: liveView(), herd: currentHerdSession(), device: currentDeviceId(), daemon: currentDaemonId() };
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
    && fresh.device === currentDeviceId() && fresh.daemon === currentDaemonId() && !session.isChecking?.()
    && phase() === "live" && dashboardStore.get().snapshotLoaded && !runtimeStore.get().identityPending
    && runtimeLiveness({ connected: session.isConnected(), networkOnline: networkOnline(),
      runtimeKind: runtimeStore.get().runtimeKind }) === "live";
}

/** Time of the authenticated snapshot, never the time a cached list was painted. */
export function verifiedCatalogAt(): number {
  return catalogVerified() ? fresh?.at ?? 0 : 0;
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
  return catalogVerified() ? displayedOwner(paneId) : null;
}

/** Only compare an existing binding while offline. This never authorises a
 * new binding, a lookup or a return to a pane. */
export function stillDisplays(owner: RecoveryOwner): boolean {
  return displayedOwner(owner.paneId)?.identity === owner.identity;
}

export function displayedOwner(paneId: string): RecoveryOwner | null {
  const rows = dashboardStore.get().agents.filter(card => card.paneId === paneId);
  return rows.length === 1 ? rowOwner(rows[0]) : null;
}

/** The dashboard needs the same proof as a single field, in one scan. */
export function verifiedOwners(): RecoveryOwner[] {
  if (!catalogVerified()) return [];
  const unique = new Map<string, RecoveryOwner | null>();
  for (const row of dashboardStore.get().agents) {
    unique.set(row.paneId, unique.has(row.paneId) ? null : rowOwner(row));
  }
  return [...unique.values()].filter((owner): owner is RecoveryOwner => owner !== null);
}

function rowOwner(row: DashboardAgentCard): RecoveryOwner | null {
  const deviceId = currentDeviceId();
  const daemonId = currentDaemonId();
  const paneId = row.paneId;
  if (!paneId || !deviceId || !daemonId || !row.terminalId?.trim() || row.launchPending || !row.workspaceId) return null;
  const identity = JSON.stringify([
    daemonId, deviceId, runtimeStore.get().runtimeKind, currentHerdSession(), row.runtimeSession ?? null,
    paneId, row.workspaceId, row.tabId ?? null, row.terminalId, row.agent, row.agentInstanceId ?? null,
  ]);
  return { daemonId, deviceId, paneId, identity,
    agentConfirmed: Boolean(row.agent && row.agentInstanceId && row.historyAvailable) };
}
