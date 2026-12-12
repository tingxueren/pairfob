import type { ComposeInputMode } from "../../../lib/compose-draft-scope";
import { configuredGeneration, draftEpoch, draftIndex, subscribeDraftChanges } from "../../../lib/draft-storage";
import { draftAddress } from "../../../lib/draft-vault";
import { computersStore, currentHerdSession } from "../../computers/catalog-store";
import { connectionStore } from "../../connection/connection-store";
import { runtimeStore } from "../../connection/runtime-store";
import { dashboardStore } from "../../dashboard/catalog-store";
import { hasStoredMark, subscribeStoredMarks } from "../drafts/state-drafts";
import { sealedScope } from "./draft-queue";
import { activeDraftGeneration, subscribeDraftSettings } from "./draft-settings";
import { subscribeCatalogProof, verifiedOwners } from "./owner";

type Marks = ReadonlyMap<string, readonly ComposeInputMode[]>;
const modes: ComposeInputMode[] = ["agent", "guided", "full"];
const listeners = new Set<() => void>();
const empty: Marks = new Map();
let marks = empty;
let stop: (() => void) | undefined;

export function draftMarks(): Marks { return marks; }

function publish(next: Marks): void {
  if (next.size === marks.size && [...next].every(([id, list]) => list.join() === marks.get(id)?.join())) return;
  marks = next.size ? next : empty;
  for (const listener of listeners) listener();
}

/** One bounded index read per change, shared by the rail, page and search.
 * No decryption. Discard a late answer if its computer, permission, catalog
 * or draft set has changed. Nothing is read from disk without the opt-in. */
function observe(): () => void {
  let key = "";
  let ticket = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let addresses = new Map<string, Promise<string>>();
  let disk = new Map<string, number>();
  let owners = verifiedOwners();
  const paint = () => {
    const next = new Map<string, ComposeInputMode[]>();
    const herdSession = currentHerdSession();
    const now = Date.now();
    for (const owner of owners) {
      const { daemonId, paneId, identity } = owner;
      const matched = modes.filter(mode => hasStoredMark({ daemonId, herdSession, paneId, mode }, identity)
        || (disk.get(identity + mode) ?? 0) > now);
      if (matched.length) next.set(paneId, matched);
    }
    publish(next);
  };

  function refresh(force = false): void {
    const rows = verifiedOwners();
    const daemon = rows[0]?.daemonId ?? "";
    const generation = daemon ? activeDraftGeneration() : "";
    const scope = JSON.stringify([generation, draftEpoch(daemon), rows.map(row => row.identity)]);
    if (scope === key && !force) return;
    const current = ++ticket;
    clearTimeout(expiry);
    if (scope !== key) {
      key = scope;
      owners = rows;
      addresses = new Map();
      disk = new Map();
    }
    paint();
    if (!generation || configuredGeneration() !== generation) return;
    const load = async () => {
      const index = await draftIndex(daemon, generation);
      if (ticket !== current) return;
      const result = new Map<string, number>();
      if (index.size) {
        await Promise.all(rows.flatMap(row => modes.map(async mode => {
          const slot = row.identity + mode;
          let id = addresses.get(slot);
          if (!id) {
            id = draftAddress(sealedScope(row, mode, generation), daemon, generation).then(address => address.id);
            addresses.set(slot, id);
          }
          const until = index.get(await id);
          if (until && until > Date.now()) result.set(slot, until);
        })));
      }
      if (ticket !== current || activeDraftGeneration() !== generation || configuredGeneration() !== generation) return;
      disk = result;
      paint();
      if (result.size) expiry = setTimeout(reload, Math.max(1, Math.min(...result.values()) - Date.now()));
    };
    void load().catch(() => {
      if (ticket !== current) return;
      addresses.clear();
      disk.clear();
      paint();
    });
  }

  const sync = () => refresh();
  const reload = () => refresh(true);
  const visible = () => { if (document.visibilityState !== "hidden") reload(); };
  const releases = [
    subscribeStoredMarks(paint), subscribeDraftChanges(reload), subscribeDraftSettings(sync),
    subscribeCatalogProof(sync), computersStore.subscribe(sync), connectionStore.subscribe(sync),
    dashboardStore.subscribe(sync), runtimeStore.subscribe(sync),
  ];
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("pageshow", visible);
  sync();
  return () => {
    ++ticket;
    clearTimeout(expiry);
    for (const release of releases) release();
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("pageshow", visible);
    marks = empty;
  };
}

export function subscribeDraftMarks(listener: () => void): () => void {
  listeners.add(listener);
  if (!stop) stop = observe();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stop?.();
      stop = undefined;
    }
  };
}
