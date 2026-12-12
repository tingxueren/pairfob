import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { resetBoardTestDOM } from "../../../../test-support/dom";
import { waitFor } from "../../../../test-support/wait";
import { setScreen } from "../../../app/navigation-store";
import { identityDigest, readBookmark, RETURN_KEY, RETURN_TTL, writeBookmark } from "../../../lib/pane-bookmark";
import type { PairResult, LiveSession } from "../../../lib/protocol/client";
import { attachLiveSession, setCredential } from "../../computers/catalog-store";
import { captureNotificationTarget, clearNotificationTarget, setNetworkOnline, setPhase } from "../../connection/connection-store";
import { bumpLiveView } from "../../connection/generations";
import { applyRuntimeIdentity } from "../../connection/runtime-store";
import { applySnapshot, resetDashboard } from "../../dashboard/catalog-store";
import { selectPane } from "../session-store";
import { noteFreshCatalog, recoveryOwner, retireCatalogProof } from "./owner";
import { bindPaneReturn, returnOffer, takeReturnOffer } from "./pane-return";

const daemonId = "d_aaaaaaaaaaaaaaaaaaaa", deviceId = "dev_00000000", paneId = "p1";
const pair = { daemonId, deviceId, fp: "fingerprint", psk: new Uint8Array(32), daemonPk: new Uint8Array(32),
  relayOrigin: "https://pairfob.com", label: "computer", createdAt: 1 } as PairResult;
const row = { pane_id: paneId, workspace_id: "w", tab_id: "tab", agent: "codex", terminal_id: "t",
  history_available: true, agent_instance_id: "instance", terminal_title: "confidential title", cwd: "/private/project" };
const panes = (overrides = {}) => applySnapshot({ session: "main", panes: [{ ...row, ...overrides }] });
let unbind: (() => void) | undefined;
let live: LiveSession;
let connected = true;
let herd: string | null = null;
let digest: string;
const seed = () => writeBookmark({ daemonId, deviceId, paneId, at: Date.now(), digest });

beforeEach(async () => {
  await resetBoardTestDOM();
  localStorage.clear();
  connected = true;
  herd = null;
  live = { isConnected: () => connected, herdSession: () => herd } as LiveSession;
  setCredential(pair);
  attachLiveSession(live);
  setScreen("home");
  selectPane("");
  setNetworkOnline(true);
  setPhase("live");
  applyRuntimeIdentity({ runtimeKind: "herdr", herdHost: "demo" });
  panes();
  noteFreshCatalog(live);
  digest = await identityDigest(recoveryOwner(paneId)!.identity);
  retireCatalogProof();
});

afterEach(() => {
  unbind?.();
  unbind = undefined;
  retireCatalogProof();
  clearNotificationTarget();
  resetDashboard();
  attachLiveSession(null);
  setCredential(null);
  localStorage.clear();
});

test("a new process offers the matching pane only after a fresh snapshot, and never twice", async () => {
  seed();
  unbind = bindPaneReturn();
  expect(returnOffer()).toBeNull();
  noteFreshCatalog(live);
  await waitFor(() => !!returnOffer(), "offer after the identity check");
  const item = returnOffer()!;
  expect(item.owner.agentConfirmed).toBeTrue();
  expect(takeReturnOffer(item)).toBe(paneId);
  expect(takeReturnOffer(item)).toBeNull();
  expect(readBookmark()).toBeNull();
});

test("the invitation tracks loss of conversation history even on the same terminal", async () => {
  seed();
  unbind = bindPaneReturn();
  noteFreshCatalog(live);
  await waitFor(() => !!returnOffer(), "offer before history changes");
  const prior = returnOffer()!;
  expect(prior.owner.agentConfirmed).toBeTrue();
  panes({ history_available: false });
  expect(returnOffer()?.owner.agentConfirmed).toBeFalse();
  expect(takeReturnOffer(prior)).toBeNull();
  expect(takeReturnOffer(returnOffer()!)).toBe(paneId);
});

test("a bookmarked pane survives page destruction but going back removes the invitation", async () => {
  unbind = bindPaneReturn();
  noteFreshCatalog(live);
  selectPane(paneId);
  setScreen("pane");
  await waitFor(() => !!readBookmark(), "bookmark saved");
  expect(readBookmark()?.digest).toBe(digest);
  expect(localStorage.getItem(RETURN_KEY)).not.toContain("confidential title");
  expect(localStorage.getItem(RETURN_KEY)).not.toContain("/private");
  setScreen("home");
  expect(readBookmark()).toBeNull();
  expect(returnOffer()).toBeNull();
});

test("changing screens before the hash finishes cannot resurrect a destination", async () => {
  const pending = Promise.withResolvers<ArrayBuffer>();
  const hash = spyOn(crypto.subtle, "digest").mockReturnValueOnce(pending.promise);
  try {
    unbind = bindPaneReturn();
    noteFreshCatalog(live);
    selectPane(paneId);
    setScreen("pane");
    expect(hash).toHaveBeenCalledTimes(1);
    setScreen("home");
    pending.resolve(new ArrayBuffer(32));
    await pending.promise;
    await Promise.resolve();
    expect(readBookmark()).toBeNull();
  } finally {
    hash.mockRestore();
  }
});

for (const change of ["device", "daemon", "runtime", "herd", "terminal", "agent", "workspace", "closed", "missing", "ambiguous", "notification"]) {
  test("no return to " + change, async () => {
    seed();
    unbind = bindPaneReturn();
    if (change === "device") setCredential({ ...pair, deviceId: "another" });
    if (change === "daemon") setCredential({ ...pair, daemonId: "another" });
    if (change === "runtime") applySnapshot({ session: "other", panes: [row] });
    if (change === "herd") herd = "other";
    if (change === "terminal") panes({ terminal_id: "other" });
    if (change === "agent") panes({ agent_instance_id: "other" });
    if (change === "workspace") panes({ workspace_id: "other" });
    if (change === "closed") applySnapshot({ panes: [] });
    if (change === "missing") panes({ terminal_id: "" });
    if (change === "ambiguous") applySnapshot({ session: "main", panes: [row, row] });
    if (change === "notification") captureNotificationTarget({ daemonId, paneId: "p2" });
    noteFreshCatalog(live);
    await waitFor(() => !readBookmark() || !!returnOffer(), "decide whether to offer " + change);
    expect(returnOffer()).toBeNull();
    expect(readBookmark()).toBeNull();
  });
}

for (const change of ["offline", "stale view", "gone", "new tab", "replaced", "expiry"]) {
  test("revalidate on tap after " + change, async () => {
    seed();
    unbind = bindPaneReturn();
    noteFreshCatalog(live);
    await waitFor(() => !!returnOffer(), "offer before " + change);
    const item = returnOffer()!;
    expect(item).toBeTruthy();
    if (change === "offline") connected = false;
    if (change === "stale view") bumpLiveView();
    if (change === "gone") applySnapshot({ panes: [] });
    if (change === "new tab") writeBookmark({ ...item.saved, paneId: "new pane" });
    if (change === "replaced") panes({ agent_instance_id: "other" });
    if (change === "expiry") writeBookmark({ ...item.saved, at: Date.now() - RETURN_TTL });
    expect(takeReturnOffer(item)).toBeNull();
    if (change === "new tab") expect(readBookmark()?.paneId).toBe("new pane");
  });
}

test("invalid, future and expired data fail closed", () => {
  localStorage.setItem(RETURN_KEY, "{");
  expect(readBookmark()).toBeNull();
  seed();
  const now = readBookmark()!.at;
  expect(readBookmark(now + RETURN_TTL)).toBeNull();
  seed();
  expect(readBookmark(now - 3000)).toBeNull();
});
