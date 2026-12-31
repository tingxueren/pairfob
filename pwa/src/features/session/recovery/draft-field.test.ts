import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { resetBoardTestDOM } from "../../../../test-support/dom";
import { expectDifferentNode } from "../../../../test-support/node-identity";
import { setScreen } from "../../../app/navigation-store";
import type { LiveSession, PairResult } from "../../../lib/protocol/client";
import { attachLiveSession, setCredential } from "../../computers/catalog-store";
import { setNetworkOnline, setPhase } from "../../connection/connection-store";
import { applyRuntimeIdentity } from "../../connection/runtime-store";
import { applySnapshot, resetDashboard } from "../../dashboard/catalog-store";
import { composeDraft, finishComposeComposition, resetComposeField, setComposeDraft, setComposeIME, setComposeLive } from "../compose-store";
import { applyComposeDraft, bumpViewIncarnation, captureComposeDraft, capturePromptRequest, releasePromptLock, resetComposeDrafts, settlePromptFailure } from "../drafts/compose-drafts";
import { ProtocolError } from "../../../lib/protocol/errors";
import { selectPane, setAgentChat, setFullTerminal } from "../session-store";
import { noteFreshCatalog, retireCatalogProof } from "./owner";
import type { DraftInvitation } from "./draft-field";
import type { DraftTarget } from "./draft-queue";
import { connectSendAttachments, requestSend, resetSendGate, sendGateSnapshot, sendWithoutBlocked } from "../guided/send-gate";

// Keep the real field, connection, ownership and IME lifetimes. Browser tests
// separately exercise the encrypted IDB transactions with real cloned keys.
let generation = "on";
let edits: string[] = [];
let erased = 0;
let read: () => Promise<string | null>;
mock.module("./draft-settings", () => ({
  activeDraftGeneration: () => generation,
  draftFailure() {},
  subscribeDraftSettings: () => () => {},
}));
mock.module("./draft-queue", () => ({
  rememberDraftVersion: (target: DraftTarget, version: string) => { target.version = version; },
  targetFor: () => ({ generation, address: Promise.resolve({}) }),
  targetEnabled: (target: DraftTarget) => !!generation && target.generation === generation,
  queueDraft: (_: unknown, value: string) => { edits.push(value); },
  flushDraft() {},
}));
mock.module("../../../lib/draft-vault", () => ({
  findSealedDraft: async () => ({ version: "one", expires: Date.now() + 60000 }),
  openSealedDraft: () => read(),
  eraseSealedDraft: async () => { erased++; return true; },
}));

const { watchDraftField } = await import("./draft-field");
const paneId = "sample";
const session = { isConnected: () => true } as LiveSession;
const credential = { daemonId: "computer", deviceId: "device", daemonPk: new Uint8Array(32), psk: new Uint8Array(32) } as PairResult;
const snapshot = (id: string) => applySnapshot({ panes: [{
  pane_id: paneId, workspace_id: "ws", tab_id: "t", agent: "codex", terminal_id: "terminal",
  history_available: true, agent_instance_id: id,
}] });
let input: HTMLTextAreaElement;
let stop: (() => void) | undefined;
let invitation: DraftInvitation | null;
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const current = () => invitation;
function start(mode: "guided" | "agent" | "full" = "guided") {
  setFullTerminal(mode === "full");
  setAgentChat(mode === "agent");
  stop = watchDraftField(mode, input, () => {}, next => { invitation = next; });
}
function type(value: string) {
  input.value = value;
  setComposeDraft(value);
  input.dispatchEvent(new window.Event("input"));
}

beforeEach(async () => {
  await resetBoardTestDOM();
  input = document.createElement("textarea");
  document.body.append(input);
  generation = "on";
  invitation = null;
  edits = [];
  erased = 0;
  read = async () => "saved words";
  setNetworkOnline(true);
  setPhase("live");
  setCredential(credential);
  attachLiveSession(session);
  applyRuntimeIdentity({ herdHost: "", runtimeKind: "herdr" });
  selectPane(paneId);
  setScreen("pane");
  resetComposeField();
  setComposeLive(false);
  snapshot("one");
  noteFreshCatalog(session);
});
afterEach(() => {
  resetSendGate();
  stop?.();
  resetComposeDrafts();
  stop = undefined;
  input.remove();
  retireCatalogProof();
  resetComposeField();
  resetDashboard();
  setCredential(null);
  attachLiveSession(null);
});

for (const mode of ["guided", "full"] as const) {
  for (const waiting of [true, false]) {
    test(`${mode} restore cancels ${waiting ? "an upload wait" : "blocked-file confirmation"}`, async () => {
      let ready = () => {};
      let submitted = 0;
      connectSendAttachments({
        state: () => ({ readyPaths: ["upload.txt"], pending: 0, blocked: 0 }),
        subscribe: listener => { ready = listener; return () => {}; },
        markSent() {}, retryBlocked() {}, dropBlocked() {}, acceptPaste: () => false,
      });
      start(mode);
      await tick();
      requestSend(() => { submitted++; }, { readyPaths: [], pending: Number(waiting), blocked: Number(!waiting) });
      expect(sendGateSnapshot()).toEqual({ waiting, issue: !waiting });
      current()!.insert();
      await tick();
      expect(sendGateSnapshot()).toEqual({ waiting: false, issue: false });
      ready();
      await sendWithoutBlocked();
      expect(submitted).toBe(0);
      expect(composeDraft()).toBe("saved words");
    });
  }
}

test("switching views during IME keeps committed text with its new editor", () => {
  start("agent");
  snapshot("old");
  type("old draft");
  captureComposeDraft();
  snapshot("new");
  type("new draft");
  setComposeIME(true);
  captureComposeDraft();
  setComposeIME(false);
  setComposeDraft("");
  applyComposeDraft();
  expect(composeDraft()).toBe("new draft");
  snapshot("old");
  applyComposeDraft();
  expect(composeDraft()).toBe("");
});

test("nothing saved while disabled, in live input or inside a composition", async () => {
  generation = "";
  start();
  type("disabled");
  stop!();
  generation = "on";
  setComposeLive(true);
  start();
  type("live echo");
  setComposeLive(false);
  setComposeIME(true);
  type("candidate");
  expect(edits).toEqual([]);
  input.value = "中文";
  finishComposeComposition("中文");
  input.dispatchEvent(new window.Event("compositionend"));
  expect(edits).toEqual(["中文"]);
  expect(current()).toBeNull();
});

test("only a committed user edit is captured and an attempted prompt with unknown outcome stays cleared", async () => {
  start("agent");
  setComposeDraft("transferred field");
  expect(edits).toEqual([]);
  type("my prompt");
  const attempt = capturePromptRequest(session, paneId, composeDraft())!;
  setComposeDraft("");
  input.value = "";
  settlePromptFailure(attempt, new ProtocolError("unknown_outcome", "uncertain"));
  releasePromptLock(attempt.lockId);
  expect(edits).toEqual(["my prompt", ""]);
  expect(composeDraft()).toBe("");
  expect(current()).toBeNull();
});

test("only the already bound field can save and clear during a temporary disconnect", async () => {
  start();
  await tick();
  expect(current()).toBeTruthy();
  setNetworkOnline(false);
  retireCatalogProof();
  expect(current()).toBeNull();
  type("offline edit");
  type("");
  expect(edits).toContain("offline edit");
  expect(edits.at(-1)).toBe("");
  setNetworkOnline(true);
  await tick();
  expect(current()).toBeNull();
  setNetworkOnline(false);
  snapshot("replacement");
  type("unverified");
  expect(edits).not.toContain("unverified");
});

test("existing input beats a saved draft, even on initial mount", async () => {
  setComposeDraft("newer text");
  start();
  await tick();
  expect(current()).toBeNull();
  expect(composeDraft()).toBe("newer text");
});

test("a preview is local; only explicit insertion fills the field, without an input event", async () => {
  start();
  await tick();
  current()!.review();
  await tick();
  expect(current()?.text).toBe("saved words");
  expect(input.value).toBe("");
  current()!.insert();
  await tick();
  expect(input.value).toBe("saved words");
  expect(composeDraft()).toBe("saved words");
  expectDifferentNode(document.activeElement, input);
  expect(edits).toEqual([]);
});

for (const mode of ["guided", "agent", "full"] as const) {
  test(`a replacement cannot inherit a ${mode} draft even without persistent recovery`, () => {
    generation = "";
    start(mode);
    type("private draft");
    snapshot("two");
    expect(input.value).toBe("");
    applyComposeDraft();
    expect(composeDraft()).toBe("");
    snapshot("one");
    applyComposeDraft();
    expect(composeDraft()).toBe("private draft");
  });
}

test("discard removes just the reviewed record and leaves the field empty", async () => {
  start("full");
  await tick();
  current()!.review();
  await tick();
  current()!.discard();
  await tick();
  expect(erased).toBe(1);
  expect(input.value).toBe("");
  expect(current()).toBeNull();
});

for (const reason of ["type", "ime", "live", "navigate", "disable", "switch", "retire", "agent", "disconnect", "dismiss", "unmount"]) {
  test("late decryption is ignored after " + reason, async () => {
    start();
    await tick();
    current()!.review();
    await tick();
    let finish!: (value: string) => void;
    read = () => new Promise(resolve => { finish = resolve; });
    const preview = current()!;
    preview.insert();
    await tick();
    if (reason === "type") type("new edit");
    if (reason === "ime") setComposeIME(true);
    if (reason === "live") setComposeLive(true);
    if (reason === "navigate") setScreen("home");
    if (reason === "disable") generation = "";
    if (reason === "switch") setCredential({ ...credential, daemonId: "other" });
    if (reason === "retire") bumpViewIncarnation();
    if (reason === "agent") snapshot("two");
    if (reason === "disconnect") setNetworkOnline(false);
    if (reason === "dismiss") preview.close();
    if (reason === "unmount") { stop!(); stop = undefined; }
    finish("old text");
    await tick();
    expect(input.value).toBe(reason === "type" ? "new edit" : "");
    expect(composeDraft()).not.toBe("old text");
  });
}
