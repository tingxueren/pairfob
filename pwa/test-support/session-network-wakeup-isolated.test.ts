import { afterEach, beforeEach, expect, test } from "bun:test";
import { SessionSocket, socketPair } from "./session-socket-fixture";
import { sessionOverWS } from "../src/lib/protocol/session-ws";
import type { LiveSession } from "../src/lib/protocol/session-types";

let original: typeof WebSocket;
let live: LiveSession | undefined;
beforeEach(() => {
  original = globalThis.WebSocket;
  SessionSocket.instances = []; SessionSocket.hold = "none";
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: SessionSocket });
});
afterEach(() => {
  live?.close(); live = undefined;
  for (const socket of SessionSocket.instances) socket.finishClose();
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: original });
});
async function until(ready: () => boolean) {
  const end = Date.now() + 2000;
  while (!ready() && Date.now() < end) await Bun.sleep(1);
  expect(ready()).toBe(true);
}
async function interrupted() {
  live = await sessionOverWS("wss://pairfob.test/v2/ws", socketPair, { networkMode: "relay" });
  const events: string[] = [];
  live.onEvent(event => { if (event.type === "reconnecting") events.push(event.message ?? ""); });
  SessionSocket.hold = "bound";
  SessionSocket.instances[0]!.finishClose();
  await until(() => SessionSocket.instances[1]?.blocked === "bound");
  return { live, stale: SessionSocket.instances[1]!, events };
}

test("offline then online during a dial immediately starts exactly one fresh authenticated connection", async () => {
  const f = await interrupted();
  await expect(f.live.sendText("w1:p1", "do not replay")).rejects.toMatchObject({ code: "disconnected" });
  f.live.setNetworkAvailable?.(false);
  SessionSocket.hold = "none";
  f.live.setNetworkAvailable?.(true);
  for (let i = 0; i < 5; i++) f.live.reconnectNow("path");
  await until(() => f.live.isConnected());
  expect(SessionSocket.instances).toHaveLength(3);
  expect(f.events).toEqual(["正在重新连接", "正在重新连接"]);
  const count = f.stale.frames.length;
  f.stale.releaseLate(); f.stale.finishClose(); await Bun.sleep(20);
  expect(f.stale.frames).toHaveLength(count);
  expect(f.live.isConnected()).toBe(true);
  expect(SessionSocket.instances).toHaveLength(3);
  // Every dial sends its first reads with the handshake; the mutation reached no socket.
  expect(SessionSocket.instances.flatMap(s => s.operations).every(op => ["Ping", "GetConfig", "Snapshot"].includes(op))).toBe(true);
});

test("new hints do not replace a dial that succeeds", async () => {
  const f = await interrupted();
  for (let i = 0; i < 5; i++) f.live.reconnectNow("path");
  f.stale.releaseLate();
  await until(() => f.live.isConnected());
  await Bun.sleep(20);
  expect(SessionSocket.instances).toHaveLength(2);
  expect(f.events).toEqual(["正在重新连接"]);
});

for (const action of ["offline", "close"] as const) {
  test(`a retained wakeup cannot reconnect after ${action}`, async () => {
    const f = await interrupted();
    f.live.reconnectNow("path");
    if (action === "offline") f.live.setNetworkAvailable?.(false); else f.live.close();
    await Bun.sleep(20);
    expect(SessionSocket.instances).toHaveLength(2);
    expect(f.live.isConnected()).toBe(false);
  });
}

test("an ordinary failed dial still backs off without a newer wakeup", async () => {
  const f = await interrupted();
  f.stale.finishClose();
  await until(() => f.events.length === 2);
  expect(f.events[1]).toContain("秒后重连");
  expect(SessionSocket.instances).toHaveLength(2);
});

test("credential revocation wins over a retained wakeup", async () => {
  const f = await interrupted();
  const terminal: string[] = [];
  f.live.onEvent(event => { if (event.type === "terminal") terminal.push(event.code ?? ""); });
  f.live.reconnectNow("path");
  f.stale.reject("revoked");
  await until(() => terminal.length > 0);
  await Bun.sleep(20);
  expect(terminal).toEqual(["revoked"]);
  expect(SessionSocket.instances).toHaveLength(2);
  expect(f.live.isConnected()).toBe(false);
});

for (const action of ["offline", "close"] as const) {
  test(`a reconnect notification that reenters ${action} cannot start a queued dial`, async () => {
    live = await sessionOverWS("wss://pairfob.test/v2/ws", socketPair, { networkMode: "relay" });
    live.onEvent(event => {
      if (event.type === "reconnecting") {
        if (action === "offline") live!.setNetworkAvailable?.(false); else live!.close();
      }
    });
    SessionSocket.instances[0]!.finishClose();
    await Bun.sleep(20);
    expect(SessionSocket.instances).toHaveLength(1);
    expect(live.isConnected()).toBe(false);
  });
}

test("a dial surviving hidden and visible is attributed to the new foreground recovery", async () => {
  const { Window } = await import("happy-dom");
  const { connectionDiagnostics } = await import("../src/lib/protocol/connection-diagnostics");
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const realm = new Window();
  let visibility = "visible";
  Object.defineProperty(realm.document, "visibilityState", { get: () => visibility });
  Object.defineProperty(globalThis, "document", { configurable: true, value: realm.document });
  try {
    const f = await interrupted();
    const oldID = f.live.connectionRecovery!()!().recovery_id;
    const connectID = connectionDiagnostics().filter(r => r.event === "connect_start").at(-1)!.connect_id;
    visibility = "hidden";
    realm.document.dispatchEvent(new realm.Event("visibilitychange"));
    visibility = "visible";
    realm.document.dispatchEvent(new realm.Event("visibilitychange"));
    const newID = f.live.connectionRecovery!()!().recovery_id;
    expect(newID).not.toBe(oldID);
    f.stale.releaseLate();
    await until(() => f.live.isConnected());
    expect(SessionSocket.instances).toHaveLength(2);
    const ready = connectionDiagnostics().filter(r => r.event === "session_ready" && r.connect_id === connectID).at(-1)!;
    expect(ready.recovery_id).toBe(newID);
    expect(connectionDiagnostics().filter(r => r.event === "recovery_ready").at(-1)!.recovery_id).toBe(newID);
  } finally {
    live?.close();
    if (descriptor) Object.defineProperty(globalThis, "document", descriptor);
    else Reflect.deleteProperty(globalThis, "document");
  }
}, 15000);

test("four pooled transports verify only the selected computer, then each one on demand", async () => {
  const { Window } = await import("happy-dom");
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const realm = new Window();
  let visibility = "visible";
  Object.defineProperty(realm.document, "visibilityState", { get: () => visibility });
  Object.defineProperty(globalThis, "document", { configurable: true, value: realm.document });
  const sessions: LiveSession[] = [];
  let selected = 0;
  const show = (state: string) => {
    visibility = state;
    realm.document.dispatchEvent(new realm.Event("visibilitychange"));
  };
  try {
    for (let i = 0; i < 4; i++) {
      selected = i;
      sessions.push(await sessionOverWS("wss://pairfob.test/v2/ws", socketPair, {
        networkMode: "relay", isSelected: session => session === sessions[selected],
      }));
    }
    const sockets = SessionSocket.instances.slice();
    await until(() => sockets.every(s => s.operations.includes("Snapshot")));
    const baseline = sockets.map(s => s.operations.length);
    const reads = () => sockets.map((s, i) => s.operations.slice(baseline[i]));
    const probes = () => reads().map(ops => ops.filter(op => op === "Ping").length);
    show("hidden");
    expect(sessions.every(s => !s.isConnected())).toBe(true);
    show("visible");
    // Online and pageshow can arrive alongside visibilitychange.
    for (const session of sessions) session.reconnectNow("probe");
    await until(() => sessions[selected].isConnected());
    expect(probes()).toEqual([0, 0, 0, 1]);
    expect(reads().slice(0, 3)).toEqual([[], [], []]);
    await expect(sessions[0].sendText("w1:p1", "never queue")).rejects.toMatchObject({ code: "disconnected" });
    selected = 0;
    sessions[0].reconnectNow("probe");
    await until(() => sessions[0].isConnected());
    expect(probes()).toEqual([1, 0, 0, 1]);
    expect(SessionSocket.instances).toHaveLength(4);
    expect(reads().flat().every(op => ["Ping", "GetConfig", "Snapshot"].includes(op))).toBe(true);
    // A lost dormant socket waits for selection before spending a handshake.
    sockets[1].finishClose();
    await Bun.sleep(25);
    expect(SessionSocket.instances).toHaveLength(4);
    selected = 1;
    sessions[1].reconnectNow("probe");
    await until(() => sessions[1].isConnected());
    expect(SessionSocket.instances).toHaveLength(5);
    expect(SessionSocket.instances.flatMap(s => s.operations)).not.toContain("SendText");
  } finally {
    for (const session of sessions) session.close();
    if (descriptor) Object.defineProperty(globalThis, "document", descriptor);
    else Reflect.deleteProperty(globalThis, "document");
  }
}, 15000);

test("a real offline and online transition dials an inactive computer only once selected", async () => {
  let selected = false;
  live = await sessionOverWS("wss://pairfob.test/v2/ws", socketPair, { networkMode: "relay", isSelected: () => selected });
  live.setNetworkAvailable(false);
  live.setNetworkAvailable(true);
  live.reconnectNow("path");
  await Bun.sleep(20);
  expect(live.isConnected()).toBe(false);
  expect(SessionSocket.instances).toHaveLength(1);
  selected = true;
  live.reconnectNow("probe");
  await until(() => live!.isConnected());
  expect(SessionSocket.instances).toHaveLength(2);
});
