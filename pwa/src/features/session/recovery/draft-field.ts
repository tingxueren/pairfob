import { navigationStore } from "../../../app/navigation-store";
import type { ComposeInputMode } from "../../../lib/compose-draft-scope";
import { eraseSealedDraft, findSealedDraft, openSealedDraft, type DraftReceipt } from "../../../lib/draft-vault";
import { computersStore, liveSession } from "../../computers/catalog-store";
import { connectionStore } from "../../connection/connection-store";
import { runtimeStore } from "../../connection/runtime-store";
import { dashboardStore } from "../../dashboard/catalog-store";
import { composeBlock } from "../compose-connection";
import { composeDraft, composeIME, composeLive, composeStore, setComposeDraft } from "../compose-store";
import { currentComposeDraftScope, currentComposeInputMode, currentViewIncarnation } from "../drafts/compose-drafts";
import { nextDraftRevision, writeStoredDraft } from "../drafts/state-drafts";
import { resetSendGate } from "../guided/send-gate";
import { openPaneId, sessionStore } from "../session-store";
import { flushDraft, queueDraft, rememberDraftVersion, targetEnabled, targetFor, type DraftTarget } from "./draft-queue";
import { activeDraftGeneration, draftFailure, subscribeDraftSettings } from "./draft-settings";
import { displayedOwner, recoveryOwner, stillDisplays, subscribeCatalogProof, type RecoveryOwner } from "./owner";

export type DraftInvitation = {
  text?: string;
  error?: "changed" | "unreadable";
  confirmed: boolean;
  review(): void;
  insert(): void;
  discard(): void;
  close(): void;
};

type Binding = {
  target: DraftTarget;
  owner: RecoveryOwner;
  incarnation: number;
  live: ReturnType<typeof liveSession>;
};

/** Bind only a batch composer. Never replay input events or submit the form:
 * the field itself owns resizing, IME and whether input reaches the PTY. */
export function watchDraftField(
  mode: ComposeInputMode,
  field: HTMLTextAreaElement,
  resize: (field: HTMLTextAreaElement) => void,
  paint: (invitation: DraftInvitation | null) => void,
): () => void {
  let binding: Binding | null = null;
  let waitingForProof = false;
  let previous = composeDraft();
  let lastLive = composeLive();
  let ticket = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const batchMode = () => mode === "agent" || !composeLive();
  const hide = () => {
    ticket++;
    clearTimeout(expiry);
    if (!disposed) paint(null);
  };
  const current = (item: Binding) =>
    !disposed && binding === item && item.live === liveSession() && field.isConnected
    && item.incarnation === currentViewIncarnation() && currentComposeInputMode() === mode
    && openPaneId() === item.owner.paneId && batchMode() && targetEnabled(item.target);
  const empty = (item: Binding) => current(item) && !composeBlock() && !composeIME()
    && !field.value && !composeDraft() && !field.disabled && !field.readOnly
    && recoveryOwner(openPaneId())?.identity === item.owner.identity;

  const invite = (item: Binding, receipt: DraftReceipt, serial: number) => {
    const valid = () => serial === ticket && empty(item) && receipt.expires > Date.now();
    if (!valid()) return;
    let pending = false;
    const action = async (kind: "review" | "insert" | "discard") => {
      if (pending || !valid()) return;
      pending = true;
      try {
        const address = await item.target.address;
        if (!valid()) return;
        if (kind === "discard") {
          const erased = await eraseSealedDraft(address, receipt.version);
          if (erased && item.target.version === receipt.version) rememberDraftVersion(item.target);
          if (valid()) erased ? hide() : paint({ ...controls, error: "changed" });
          return;
        }
        const text = await openSealedDraft(address, receipt);
        if (!valid()) return;
        if (!text) return paint({ ...controls, error: "changed" });
        if (kind === "review") {
          paint({ ...controls, text });
          return;
        }
        // Check the same receipt again after review. A replacement never
        // overwrites typed text, raises the keyboard, sends or pastes live.
        resetSendGate();
        if (!valid()) return;
        rememberDraftVersion(item.target, receipt.version);
        hide();
        setComposeDraft(text);
        if (!current(item) || composeDraft() !== text || composeIME()) return;
        field.value = text;
        resize(field);
      } catch {
        if (valid()) paint({ ...controls, error: "unreadable" });
      } finally {
        pending = false;
      }
    };
    const controls: DraftInvitation = {
      confirmed: item.owner.agentConfirmed,
      review: () => { void action("review"); },
      insert: () => { void action("insert"); },
      discard: () => { void action("discard"); },
      close: hide,
    };
    expiry = setTimeout(hide, receipt.expires - Date.now());
    paint(controls);
  };

  const look = async (item: Binding) => {
    const serial = ++ticket;
    try {
      const address = await item.target.address;
      if (serial !== ticket || !empty(item)) return;
      const receipt = await findSealedDraft(address);
      if (receipt) invite(item, receipt, serial);
    } catch {
      if (serial === ticket && current(item)) draftFailure(item.target.generation);
    }
  };

  const flush = () => { if (binding) flushDraft(binding.target); };
  const incarnation = currentViewIncarnation();
  const session = liveSession();
  let occupant = displayedOwner(openPaneId());
  const checkOccupant = () => {
    if (incarnation !== currentViewIncarnation() || session !== liveSession() || !field.isConnected) return;
    const scope = currentComposeDraftScope();
    if (!scope || scope.mode !== mode || scope.paneId !== pane) return;
    const next = displayedOwner(pane);
    const prior = occupant;
    if (!next || prior?.identity === next.identity) return;
    occupant = next;
    if (!prior || !batchMode() || prior.daemonId !== scope.daemonId || (!composeDraft() && !composeIME())) return;
    flush();
    binding = null;
    hide();
    const text = composeDraft();
    if (text) writeStoredDraft(scope, { text, revision: nextDraftRevision(), error: "" }, prior.identity);
    field.blur();
    field.value = "";
    setComposeDraft("");
    resize(field);
  };
  const sync = () => {
    const generation = activeDraftGeneration();
    const owner = generation && batchMode() && currentComposeInputMode() === mode
      ? recoveryOwner(openPaneId()) : null;
    if (binding && current(binding)) {
      // A temporary loss of proof can never reveal a saved draft. It need
      // not lose new local typing or undo an intentional clear, either.
      if (!owner && stillDisplays(binding.owner)) {
        if (!waitingForProof) hide();
        waitingForProof = true;
        return;
      }
      if (owner && binding.owner.identity === owner.identity && binding.owner.agentConfirmed === owner.agentConfirmed) {
        if (waitingForProof && !composeDraft()) void look(binding);
        waitingForProof = false;
        return;
      }
    }
    if (!binding && !owner) return;
    flush();
    hide();
    waitingForProof = false;
    previous = composeDraft();
    binding = owner ? {
      target: targetFor(owner, mode, generation), owner,
      live: liveSession(), incarnation: currentViewIncarnation(),
    } : null;
    if (binding && !previous) void look(binding);
  };

  // Only confirmed user edits enter the encrypted store. Boot hydration,
  // attachments, intermediate IME candidates and the live echo never do.
  const edit = (event: Event) => {
    if (!binding || !current(binding) || !stillDisplays(binding.owner) || composeIME() || (event as InputEvent).isComposing
      || field.value !== composeDraft() || field.disabled || field.readOnly) return;
    hide();
    queueDraft(binding.target, field.value);
  };
  const composeChanged = () => {
    if (composeLive() !== lastLive) {
      lastLive = composeLive();
      sync();
    }
    const text = composeDraft();
    if (binding && current(binding)) {
      if (text || composeIME()) hide();
      // Includes a send with an unknown outcome. Never recover an attempted
      // prompt automatically, even if its result arrived after navigation.
      if (!text && previous && !composeIME()) queueDraft(binding.target, "");
    }
    previous = text;
  };
  const hidden = () => {
    if (document.visibilityState === "hidden") {
      flush();
      if (binding && !composeDraft()) hide();
    } else if (binding && empty(binding)) {
      void look(binding);
    }
  };
  let pane = openPaneId();
  const releases = [
    subscribeDraftSettings(sync), subscribeCatalogProof(sync), connectionStore.subscribe(sync),
    dashboardStore.subscribe(() => { checkOccupant(); sync(); }), runtimeStore.subscribe(sync), computersStore.subscribe(sync),
    navigationStore.subscribe(sync), composeStore.subscribe(composeChanged),
    sessionStore.subscribe(() => {
      if (openPaneId() === pane && (!binding || binding.incarnation === currentViewIncarnation())) return;
      pane = openPaneId();
      sync();
    }),
  ];
  field.addEventListener("input", edit);
  field.addEventListener("compositionend", edit);
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", hidden);
  sync();
  return () => {
    disposed = true;
    hide();
    flush();
    for (const release of releases) release();
    field.removeEventListener("input", edit);
    field.removeEventListener("compositionend", edit);
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", hidden);
  };
}
