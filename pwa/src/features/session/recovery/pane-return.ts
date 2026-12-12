import { currentScreen, navigationStore } from "../../../app/navigation-store";
import {
  dropBookmark, identityDigest, readBookmark, RETURN_KEY, RETURN_TTL, sameBookmark, writeBookmark, type PaneBookmark,
} from "../../../lib/pane-bookmark";
import { computersStore, currentDaemonId, currentDeviceId } from "../../computers/catalog-store";
import { connectionStore, notificationTarget, pairingFragment, phase } from "../../connection/connection-store";
import { runtimeStore } from "../../connection/runtime-store";
import { dashboardStore } from "../../dashboard/catalog-store";
import { openPaneId, sessionStore } from "../session-store";
import { catalogVerified, recoveryOwner, subscribeCatalogProof, type RecoveryOwner } from "./owner";

type ReturnOffer = {
  owner: RecoveryOwner;
  saved: PaneBookmark;
  dismiss(): void;
};
let offer: ReturnOffer | null = null;
const listeners = new Set<() => void>();

export function subscribeReturnOffer(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function returnOffer(): ReturnOffer | null {
  return offer;
}

function publish(next: ReturnOffer | null): void {
  if (next === offer) return;
  offer = next;
  for (const listener of listeners) listener();
}

export function takeReturnOffer(item: ReturnOffer): string | null {
  if (offer !== item || currentScreen() !== "home" || notificationTarget() || pairingFragment()) return null;
  const current = recoveryOwner(item.owner.paneId);
  if (current?.identity !== item.owner.identity || current.agentConfirmed !== item.owner.agentConfirmed
    || !sameBookmark(item.saved, readBookmark())) {
    item.dismiss();
    return null;
  }
  item.dismiss();
  return current.paneId;
}

/** Consider only the bookmark that existed when this app mounted. An open
 * app switching computers or temporarily reconnecting is not a cold start. */
export function bindPaneReturn(): () => void {
  let saved = readBookmark();
  let written: PaneBookmark | null = null;
  let recording = "";
  let checking = "";
  let serial = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wasPane = false;

  const dismiss = () => {
    if (saved) dropBookmark(saved.daemonId, saved);
    saved = null;
    checking = "";
    clearTimeout(timer);
    publish(null);
  };
  const record = (owner: RecoveryOwner) => {
    if (recording === owner.identity) return;
    recording = owner.identity;
    const turn = ++serial;
    void identityDigest(owner.identity).then(digest => {
      if (serial !== turn || currentScreen() !== "pane" || recoveryOwner(openPaneId())?.identity !== owner.identity) return;
      const { daemonId, deviceId, paneId } = owner;
      written = { daemonId, deviceId, paneId, at: Date.now(), digest };
      writeBookmark(written);
    }).catch(() => { if (turn === serial) recording = ""; });
  };
  const update = () => {
    const screen = currentScreen();
    if (saved && (notificationTarget() || pairingFragment())) dismiss();
    if (screen === "pane" && phase() === "live") {
      wasPane = true;
      if (saved) dismiss();
      const owner = recoveryOwner(openPaneId());
      if (owner) record(owner);
      else if (recording) {
        serial++;
        recording = "";
      }
      return;
    }
    if (wasPane) {
      wasPane = false;
      serial++;
      recording = "";
      if (written && phase() === "live") dropBookmark(written.daemonId, written);
      written = null;
    }
    if (!saved) return;
    if (screen !== "home" || !catalogVerified()) {
      checking = "";
      publish(null);
      return;
    }
    const pending = saved;
    const owner = recoveryOwner(pending.paneId);
    if (currentDaemonId() !== pending.daemonId || currentDeviceId() !== pending.deviceId || !owner) {
      dismiss();
      return;
    }
    if (checking === owner.identity) {
      if (offer && offer.owner.agentConfirmed !== owner.agentConfirmed) publish({ ...offer, owner });
      return;
    }
    checking = owner.identity;
    publish(null);
    void identityDigest(owner.identity).then(digest => {
      if (pending !== saved || checking !== owner.identity) return;
      if (digest !== pending.digest || !sameBookmark(pending, readBookmark())) return dismiss();
      const current = recoveryOwner(pending.paneId);
      if (current?.identity !== owner.identity || currentScreen() !== "home") return;
      publish({ owner: current, saved: pending, dismiss });
    }).catch(() => { if (saved === pending) dismiss(); });
  };

  const storageChanged = (event: StorageEvent) => {
    if (saved && (!event.key || event.key === RETURN_KEY) && !sameBookmark(saved, readBookmark())) dismiss();
  };
  // Renew a long reading session before suspension without overwriting a
  // newer bookmark from another window. Initial capture needs no hide event.
  const hiding = () => {
    if (currentScreen() !== "pane" || !written || !sameBookmark(written, readBookmark())) return;
    if (recording && recoveryOwner(openPaneId())?.identity === recording) {
      written = { ...written, at: Date.now() };
      writeBookmark(written);
    }
  };
  // A terminal publishes output frequently. Only changes of pane are relevant.
  let lastPane = openPaneId();
  const releases = [
    navigationStore.subscribe(update), computersStore.subscribe(update), connectionStore.subscribe(update),
    runtimeStore.subscribe(update), dashboardStore.subscribe(update), subscribeCatalogProof(update),
    sessionStore.subscribe(() => {
      if (openPaneId() === lastPane) return;
      lastPane = openPaneId();
      update();
    }),
  ];
  if (saved) timer = setTimeout(dismiss, Math.max(0, saved.at + RETURN_TTL - Date.now()));
  window.addEventListener("storage", storageChanged);
  window.addEventListener("pagehide", hiding);
  update();
  return () => {
    serial++;
    saved = null;
    clearTimeout(timer);
    window.removeEventListener("storage", storageChanged);
    window.removeEventListener("pagehide", hiding);
    for (const release of releases) release();
    publish(null);
  };
}
