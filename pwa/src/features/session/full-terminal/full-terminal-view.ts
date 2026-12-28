import { agentTitle } from "../../../lib/dashboard";
import { t, type LocalizedText } from "../../../lib/i18n";
import { canInterruptAgent } from "../../connection/runtime-status";
import { selectedAgent } from "../../dashboard/catalog-store";
import { composeLive } from "../compose-store";
import { isFullTerminal, openPaneId } from "../session-store";
import { fullTerminalOwnerKey } from "./full-terminal-engine";
import { sameFullTerminalView } from "./model";
import type { FullTerminalStage, FullTerminalStatus } from "./full-terminal-state";

export type FullTerminalViewSnapshot = {
  owner: string;
  paneId: string;
  title: string;
  working: boolean;
  stage: FullTerminalStage;
  /** Last applied screen belongs to this renderer/owner, even during reconnect. */
  hasFrame?: boolean;
  detail: LocalizedText;
  retry: boolean;
  busy: boolean;
  composeLive: boolean;
  keyboardOpen: boolean;
};

const emptySnapshot: FullTerminalViewSnapshot = {
  owner: "",
  paneId: "",
  title: "",
  working: false,
  stage: "loading",
  detail: "",
  retry: false,
  busy: false,
  composeLive: false,
  keyboardOpen: false,
};

let snapshot: FullTerminalViewSnapshot = emptySnapshot;
let viewRevision = 0;
const viewListeners = new Set<() => void>();

export function fullTerminalViewRevision(): number {
  return viewRevision;
}

export function getFullTerminalView(): FullTerminalViewSnapshot {
  return snapshot;
}

/** A verified path alone cannot accept input until the bridge open has settled. */
export function terminalInputBlock(): "connecting" | "offline" | null {
  if (snapshot.stage === "error") return "offline";
  return snapshot.stage === "live" && !snapshot.busy ? null : "connecting";
}

export function subscribeFullTerminalView(listener: () => void): () => void {
  viewListeners.add(listener);
  return () => {
    viewListeners.delete(listener);
  };
}

/** Publish chrome/status/mode. Unchanged live frames are dropped. */
export function publishFullTerminalView(next: FullTerminalViewSnapshot): void {
  if (sameFullTerminalView(snapshot, next)) return;
  snapshot = next;
  viewRevision += 1;
  for (const listener of viewListeners) listener();
}

export function resetFullTerminalView(): void {
  publishFullTerminalView(emptySnapshot);
}

export function terminalStatusView(status: FullTerminalStatus, opening: boolean, bridgeId: string, keyboardOpen: boolean) {
  return buildFullTerminalView({
    stage: status.stage, hasFrame: status.hasFrame, detail: status.detail, retry: status.retry,
    opening, bridgeId, keyboardOpen,
  });
}

export function buildFullTerminalView(state: {
  stage: FullTerminalStage;
  hasFrame?: boolean;
  detail: LocalizedText;
  retry: boolean;
  opening: boolean;
  bridgeId: string;
  keyboardOpen: boolean;
}): FullTerminalViewSnapshot {
  const selected = selectedAgent();
  return {
    owner: fullTerminalOwnerKey(),
    paneId: openPaneId(),
    title: selected ? agentTitle(selected) : t("title.terminal"),
    working: canInterruptAgent(selected?.status ?? ""),
    stage: state.stage,
    hasFrame: state.hasFrame,
    detail: state.detail,
    retry: Boolean(isFullTerminal() && state.retry && !state.opening && !state.bridgeId),
    busy: state.opening,
    composeLive: composeLive(),
    keyboardOpen: state.keyboardOpen,
  };
}
