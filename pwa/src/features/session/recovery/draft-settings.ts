import { configuredGeneration, DRAFT_PREFERENCE } from "../../../lib/draft-storage";
import { checkDraftStorage, disableDraftStorage, enableDraftStorage } from "../../../lib/draft-vault";

export type DraftSettings = {
  generation: string;
  busy: boolean;
  error: "unavailable" | "clear" | null;
};

let status: DraftSettings = { generation: "", busy: false, error: null };
let operation = 0;
const listeners = new Set<() => void>();

export function draftSettings(): DraftSettings { return status; }

export function subscribeDraftSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: DraftSettings): void {
  status = next;
  for (const listener of listeners) listener();
}

export function draftFailure(generation: string): void {
  if (!generation || status.generation !== generation || status.busy || status.error) return;
  publish({ ...status, error: "unavailable" });
}

export function activeDraftGeneration(): string {
  return status.busy || status.error ? "" : status.generation;
}

async function load(): Promise<void> {
  const ticket = ++operation;
  const generation = configuredGeneration();
  publish({ generation, busy: !!generation, error: null });
  if (!generation) return;
  try {
    await checkDraftStorage(generation);
    if (ticket === operation) publish({ generation, busy: false, error: null });
  } catch {
    if (ticket === operation) publish({ generation, busy: false, error: "unavailable" });
  }
}

export async function setDraftRecovery(enabled: boolean): Promise<void> {
  if (status.busy) return;
  const ticket = ++operation;
  const previous = status.generation;
  publish({ ...status, busy: true, error: null });
  try {
    if (!enabled) await disableDraftStorage(previous);
    const generation = enabled ? await enableDraftStorage() : "";
    if (ticket === operation) publish({ generation, busy: false, error: null });
  } catch {
    if (ticket !== operation) return;
    const generation = configuredGeneration();
    publish({ generation: enabled ? generation : previous, busy: false, error: enabled ? "unavailable" : "clear" });
  }
}

export function bindDraftSettings(): () => void {
  const refresh = (event: StorageEvent) => {
    if (!event.key || event.key === DRAFT_PREFERENCE) void load();
  };
  window.addEventListener("storage", refresh);
  void load();
  return () => {
    operation++;
    window.removeEventListener("storage", refresh);
    publish({ generation: "", busy: false, error: null });
  };
}
