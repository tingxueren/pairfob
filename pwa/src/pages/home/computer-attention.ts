import { currentScreen, navigationStore } from "../../app/navigation-store";
import { showStatus } from "../../app/notices-store";
import { computerDisplayName } from "../../lib/computer-catalog";
import { t } from "../../lib/i18n";
import { clearBoardReturn } from "../../features/board/layout-store";
import { switchComputer } from "../../features/computers/actions";
import {
  attentionForComputer, summaryForComputer,
  type AttentionSource, type AttentionTarget, type ComputerAttention, type ComputerSummary,
} from "../../features/dashboard/model/computer-attention";
import { computers, credential, currentDaemonId, currentHerdSession } from "../../features/computers/catalog-store";
import { networkOnline, notificationTarget, pairingFragment, phase } from "../../features/connection/connection-store";
import { heldDashboard, openPaneWithOwner, refreshSnapshot } from "../../features/connection/controller";
import { runtimeStore } from "../../features/connection/runtime-store";
import { dashboardStore, refreshBusy, refreshBusyStore } from "../../features/dashboard/catalog-store";
import { catalogRevision, verifiedCatalogAt } from "../../features/session/recovery/owner";
import { listPolicy } from "../../features/settings/preferences-store";

/** A passive projection. The parked rows come from the same held session
 * that switching would use. An unseen or evicted computer is unknown. */
export function readComputers<T extends ComputerSummary>(
  project: (source: AttentionSource, policy: ReturnType<typeof listPolicy>) => T,
): T[] {
  const pairs = computers();
  const active = credential();
  if (!active || pairs.length < 2) return [];
  const policy = listPolicy();
  const now = Date.now();
  const rows = pairs.map(pair => {
    const current = pair.daemonId === active.daemonId;
    const same = pair.deviceId === active.deviceId && pair.fp === active.fp;
    const retained = current ? null : heldDashboard(pair);
    const source = current ? dashboardStore.get() : retained?.dashboard;
    const stamp = current ? (same ? verifiedCatalogAt() : 0) : retained?.verifiedAt ?? 0;
    const verifiedAt = source?.snapshotLoaded && stamp > 0 && stamp <= now ? stamp : 0;
    const runtime = current ? runtimeStore.get() : retained?.identity;
    return project({
      current,
      daemonId: pair.daemonId,
      name: computerDisplayName(pair, runtime?.herdHost),
      credentialKey: JSON.stringify([pair.deviceId, pair.fp]),
      sessionKey: JSON.stringify([current ? currentHerdSession() : retained?.herdSession, runtime?.runtimeKind]),
      verifiedAt,
      agents: verifiedAt && source ? source.agents : [],
    }, policy);
  });
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const row of rows) {
    if (names.has(row.name)) repeated.add(row.name);
    names.add(row.name);
  }
  const sorted = rows.map(row => row.daemonId).sort();
  for (const row of rows) {
    if (repeated.has(row.name)) row.name += " #" + (sorted.indexOf(row.daemonId) + 1);
  }
  return rows.sort((a, b) => Number(b.current) - Number(a.current));
}

export function readComputerSummaries(): ComputerSummary[] {
  return readComputers(summaryForComputer);
}

export function readComputerAttention(): ComputerAttention[] {
  return readComputers(attentionForComputer);
}

let latest = 0;

function canFollow(): boolean {
  return phase() === "live" && networkOnline() && !notificationTarget() && !pairingFragment()
    && document.visibilityState !== "hidden" && !document.querySelector("dialog[open]");
}

/** One user intent. The normal switch refreshes the runtime; a cached
 * picture never opens a pane or acknowledges a completion on its own. */
export async function followComputerAttention(expected: ComputerAttention, target?: AttentionTarget, opened?: () => void): Promise<void> {
  await followComputerResult(expected, target, readComputerAttention, opened);
}

export async function followComputerResult(
  expected: Pick<ComputerSummary, "daemonId" | "current" | "credentialKey" | "sessionKey">,
  target: Pick<AttentionTarget, "paneId" | "proof"> | undefined,
  read: () => Array<Pick<ComputerAttention, "daemonId" | "current" | "credentialKey" | "sessionKey" | "verifiedAt"> & {
    targets: Array<Pick<AttentionTarget, "paneId" | "proof">>;
  }>,
  opened?: () => void,
): Promise<void> {
  const request = ++latest;
  if (!networkOnline()) {
    showStatus(t("inbox.offline"));
    return;
  }
  if (!canFollow()) return;
  const before = read().find(row => row.daemonId === expected.daemonId);
  if (!before || before.credentialKey !== expected.credentialKey || before.current !== expected.current
    || (target && (before.sessionKey !== expected.sessionKey || !before.targets.some(row =>
      row.paneId === target.paneId && row.proof === target.proof)))) {
    showStatus(t("inbox.changed"));
    return;
  }
  if (!expected.current || (target && opened)) {
    // Navigation, intervening input and backgrounding all relinquish the
    // pending jump, even if the user lands on this machine again later.
    const cancel = () => { if (latest === request) ++latest; };
    const destination = expected.current ? currentScreen() : "home";
    const revision = catalogRevision();
    const release = navigationStore.subscribe(() => {
      if (currentScreen() !== destination) cancel();
    });
    const events = ["pointerdown", "keydown", "wheel", "visibilitychange", "pagehide"];
    for (const event of events) window.addEventListener(event, cancel, true);
    try {
      if (expected.current) {
        while (refreshBusy() && latest === request) {
          await new Promise<void>(resolve => {
            const stop = refreshBusyStore.subscribe(() => {
              if (refreshBusy()) return;
              stop();
              resolve();
            });
          });
        }
        if (latest !== request || !canFollow() || currentDaemonId() !== expected.daemonId) return;
        await refreshSnapshot();
      }
      else await switchComputer(expected.daemonId);
    } finally {
      release();
      for (const event of events) window.removeEventListener(event, cancel, true);
    }
    if (latest !== request || currentScreen() !== destination) return;
    if (target && revision === catalogRevision()) {
      showStatus(t("inbox.checking"));
      return;
    }
  }
  if (!target || !canFollow() || currentDaemonId() !== expected.daemonId) return;
  const targetCurrent = () => {
    const fresh = read().find(row => row.current);
    return latest === request && canFollow() && !!fresh?.verifiedAt && fresh.daemonId === expected.daemonId
      && fresh.credentialKey === expected.credentialKey && fresh.sessionKey === expected.sessionKey && !!target.proof
      && fresh.targets.some(row => row.paneId === target.paneId && row.proof === target.proof);
  };
  if (!targetCurrent()) {
    showStatus(t(read().find(row => row.current)?.verifiedAt ? "inbox.changed" : "inbox.checking"));
    return;
  }
  clearBoardReturn();
  const navigation = await openPaneWithOwner(target.paneId, null, { targetCurrent });
  if (navigation?.isCurrent() && latest === request && currentDaemonId() === expected.daemonId) opened?.();
}
