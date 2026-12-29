import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { SessionSocket, socketPair, type HoldStage } from "../../../test-support/session-socket-fixture";
import { parseJSON, Typ } from "./envelope";
import { HelloBudget } from "./reconnect-policy";
import { RelayDial, type DialStyle } from "./relay-dial";
import { FrameSocket } from "./frame-socket";
import { createSessionCrypto, legacySessionCrypto, type SessionCrypto } from "./session-crypto";
import { connectSession } from "./session-connect";
import { sessionOverWS } from "./session-ws";
import { RecoveryDiagnostics } from "./recovery-diagnostics";
import { connectionDiagnostics } from "./connection-diagnostics";

const URL_WS = "wss://pairfob.test/v2/ws";
const READS = [{ op: "GetConfig", params: {} }, { op: "Snapshot", params: { session: null } }];
let original: typeof WebSocket;
const open: Array<{ close(): void }> = [];

beforeEach(() => {
  original = globalThis.WebSocket;
  SessionSocket.instances = []; SessionSocket.hold = "none"; SessionSocket.script = {}; SessionSocket.log = [];
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: SessionSocket });
});
afterEach(() => {
  for (const transport of open.splice(0)) transport.close();
  for (const socket of SessionSocket.instances) socket.finishClose();
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: original });
});

async function blockedAt(stage: HoldStage): Promise<SessionSocket> {
  const end = Date.now() + 1000;
  while (SessionSocket.instances.at(-1)?.blocked !== stage && Date.now() < end) await Bun.sleep(1);
  const socket = SessionSocket.instances.at(-1)!;
  expect(socket.blocked).toBe(stage);
  return socket;
}
const dial = (style?: DialStyle, budget?: HelloBudget) =>
  connectSession(URL_WS, socketPair, () => undefined, undefined, undefined, undefined, { reads: READS, style, budget })
    .then((connection) => { open.push(connection.transport); return connection; });

test("the first flight, route and first read are scoped before queued replies arrive; fast polling is not logged", async () => {
  const recovery = new RecoveryDiagnostics(socketPair.daemonId);
  recovery.start();
  const { recovery_id, machine_no } = recovery.current();
  const connection = await connectSession(URL_WS, socketPair, () => undefined, undefined, undefined, recovery.current, { reads: READS });
  open.push(connection.transport);
  await Promise.all(connection.reads.map(read => read.answer));
  await connection.transport.rpc("Snapshot", {});
  const rows = connectionDiagnostics().filter(row => row.recovery_id === recovery_id);
  expect(rows.every(row => row.machine_no === machine_no)).toBe(true);
  const route = rows.find(row => row.event === "session_open")?.route_id;
  expect(route).toHaveLength(32);
  expect(rows.find(row => row.event === "session_ready")?.route_id).toBe(route);
  const snapshots = rows.filter(row => row.event === "rpc_sample" && row.reason === "Snapshot");
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]).toMatchObject({ route_id: route, first_sample: true, crossed_background: false });
  recovery.cancel();
  expect(connection.transport.diagnosticContext()).toMatchObject({ machine_no, route_id: route });
});

async function withVisibility(run: (show: (hidden: boolean) => void) => Promise<void>): Promise<void> {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  try {
    await run(hidden => {
      page.visibilityState = hidden ? "hidden" : "visible";
      page.dispatchEvent(new Event("visibilitychange"));
    });
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
}

test("foreground probe and first reads are visible before the transport visibility listener runs", async () => {
  await withVisibility(async show => {
    const session = await sessionOverWS(URL_WS, socketPair);
    open.push(session);
    show(true);
    show(false);
    await Bun.sleep(1);
    const recovery = session.connectionRecovery!()!().recovery_id;
    const samples = connectionDiagnostics().filter(row => row.event === "rpc_sample" && row.recovery_id === recovery);
    expect(samples.map(row => row.reason)).toEqual(["Ping", "GetConfig", "Snapshot"]);
    expect(samples.every(row => row.first_sample && !row.crossed_background)).toBe(true);
    const requests = SessionSocket.instances.at(-1)!.operations.length;
    show(false);
    expect(SessionSocket.instances.at(-1)!.operations.length).toBe(requests);
    expect(session.connectionRecovery!()!().recovery_id).toBe(recovery);
  });
});

test("an unselected initial dial resumes its recovery after a hidden first flight", async () => {
  await withVisibility(async show => {
    SessionSocket.hold = "established";
    const pending = sessionOverWS(URL_WS, socketPair, { isSelected: () => false });
    const socket = await blockedAt("established");
    show(true);
    show(false);
    socket.releaseLate();
    const session = await pending;
    open.push(session);
    const recovery = session.connectionRecovery!()!().recovery_id;
    expect(connectionDiagnostics().filter(row => row.recovery_id === recovery && row.event === "recovery_ready")).toHaveLength(1);
  });
});

test("read-triggered probes and overlapping network changes share one fresh recovery", async () => {
  const session = await sessionOverWS(URL_WS, socketPair);
  open.push(session);
  const initial = session.connectionRecovery!()!().recovery_id;
  expect(session.verifyPath!()).toBe(true);
  session.reconnectNow("path");
  await Bun.sleep(1);
  const recovery = session.connectionRecovery!()!().recovery_id;
  expect(recovery).not.toBe(initial);
  expect(connectionDiagnostics().filter(row => row.recovery_id === recovery && row.event === "recovery_ready")).toHaveLength(1);
});

test("offline preferences and an unsupported manual P2P choice remain scoped to the machine", async () => {
  const session = await sessionOverWS(URL_WS, socketPair, { p2p: false });
  open.push(session);
  const machine_no = session.diagnosticContext!().machine_no;
  session.setNetworkAvailable(false);
  await session.switchTransport("relay");
  expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "network_mode", reason: "relay", machine_no });
  await expect(session.switchTransport("p2p")).rejects.toMatchObject({ diagnostic: "unsupported" });
  expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "direct_failed", reason: "unsupported", machine_no });
});

test("delivery evidence observes only sent mutations without replay or changing the RPC", async () => {
  SessionSocket.script = { slowOps: ["SendText"] };
  const session = await sessionOverWS(URL_WS, socketPair);
  open.push(session);
  const socket = SessionSocket.instances.at(-1)!;
  const sent: string[] = [];
  const attempt = session.sendText("pane", "fixture", route => { sent.push(route.transport); throw Error("observer"); });
  await Bun.sleep(1);
  expect(sent).toEqual(["relay"]);
  const requests = socket.requests.filter(request => request.op === "SendText");
  expect(requests).toHaveLength(1);
  expect(Object.keys(requests[0]!.params).sort()).toEqual(["operation_id", "pane_id", "submit", "text"]);
  session.setNetworkAvailable(false);
  await expect(attempt).rejects.toMatchObject({ code: "unknown_outcome" });
});

test("late socket close retains the recovery of the retired relay", async () => {
  const recovery = new RecoveryDiagnostics(socketPair.daemonId);
  recovery.start();
  const original = recovery.current().recovery_id;
  const { transport } = await connectSession(URL_WS, socketPair, () => undefined, undefined, undefined, recovery.current);
  transport.close();
  recovery.ready();
  recovery.start();
  expect(recovery.current().recovery_id).not.toBe(original);
  SessionSocket.instances.at(-1)!.finishClose();
  expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "transport_closed", recovery_id: original });
});

test("synchronous foreground failure is not a hidden disconnect", async () => {
  await withVisibility(async show => {
    const session = await sessionOverWS(URL_WS, socketPair);
    open.push(session);
    show(true);
    SessionSocket.instances.at(-1)!.readyState = 3;
    const before = connectionDiagnostics().length;
    show(false);
    expect(connectionDiagnostics().slice(before).find(row => row.event === "disconnect")?.hidden).toBe(false);
    expect(session.diagnosticContext?.().transport).toBeUndefined();
    session.close();
  });
});

test("a hidden interval before the handshake completes disqualifies the first flight from foreground timing", async () => {
  await withVisibility(async show => {
    const offset = connectionDiagnostics().length;
    SessionSocket.hold = "established";
    const pending = dial();
    const socket = await blockedAt("established");
    show(true);
    show(false);
    socket.releaseLate();
    const connection = await pending;
    await Promise.all(connection.reads.map(read => read.answer));
    expect(connectionDiagnostics().slice(offset).filter(row => row.event === "rpc_sample")).toHaveLength(0);
    await connection.transport.rpc("Snapshot", {});
    expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "rpc_sample", first_sample: true, reason: "Snapshot" });
  });
});

test("an old snapshot cannot claim the next recovery's first response", async () => {
  SessionSocket.script = { slowOps: ["Snapshot"] };
  const recovery = new RecoveryDiagnostics(socketPair.daemonId);
  recovery.start();
  const connection = await connectSession(URL_WS, socketPair, () => undefined, undefined, undefined, recovery.current, { reads: READS });
  open.push(connection.transport);
  recovery.ready();
  recovery.start();
  const current = recovery.current().recovery_id;
  const fresh = connection.transport.rpc("Snapshot", {});
  const socket = SessionSocket.instances.at(-1)!;
  const samples = () => connectionDiagnostics().filter(row => row.event === "rpc_sample" && row.recovery_id === current && row.reason === "Snapshot");
  socket.answer(connection.reads[1]!.id, {});
  await connection.reads[1]!.answer;
  expect(samples()).toHaveLength(0);
  socket.answer(socket.requests.at(-1)!.id, {});
  await fresh;
  expect(samples()).toEqual([expect.objectContaining({ first_sample: true })]);
});

test("the first flight carries HELLO, ATTACH and DeviceHello1 before the relay has answered", async () => {
  SessionSocket.hold = "bound";
  const pending = dial();
  const socket = await blockedAt("bound");
  expect(socket.frames.map((frame) => frame.typ)).toEqual([Typ.HELLO_CLIENT, Typ.SESSION_ATTACH, Typ.FWD]);
  const hello = socket.frames[2]!;
  expect(parseJSON(hello).op).toBe("DeviceHello1");
  // The relay stamps the bound route; the phone does not know it yet.
  expect([...hello.routeId]).toEqual(new Array(16).fill(0));
  socket.releaseLate();
  expect((await pending).transport.kind).toBe("relay");
});

test("the second flight carries DeviceHello3 and the first reads before SESSION_ESTABLISHED", async () => {
  SessionSocket.hold = "established";
  const pending = dial();
  const socket = await blockedAt("established");
  expect(socket.operations).toEqual(["Ping", "GetConfig", "Snapshot"]);
  socket.releaseLate();
  const { reads } = await pending;
  expect(reads.map((read) => read.op)).toEqual(["GetConfig", "Snapshot"]);
  expect(await reads[0]!.answer).toMatchObject({ op: "GetConfig" });
  expect(await reads[1]!.answer).toMatchObject({ op: "Snapshot" });
  // One round trip each way after the socket opened: nothing was asked twice.
  expect(socket.operations).toEqual(["Ping", "GetConfig", "Snapshot"]);
});

test("a dial is not ready until an encrypted answer arrives, even with SESSION_ESTABLISHED in hand", async () => {
  SessionSocket.hold = "ping";
  let ready = false;
  const pending = dial().then((connection) => { ready = true; return connection; });
  const socket = await blockedAt("ping");
  await Bun.sleep(10);
  expect(ready).toBe(false);
  socket.releaseLate();
  await pending;
  expect(ready).toBe(true);
});

test("a relay that refuses DeviceHello1 ahead of the bind costs one dial, not every later one", async () => {
  const style = { helloAhead: true, readsAhead: true };
  SessionSocket.script = { bindLate: "refuse" };
  expect(await dial(style).catch((error) => error.code)).toBe("unbound");
  expect(style).toEqual({ helloAhead: false, readsAhead: true });
  await dial(style);
  const socket = SessionSocket.instances[1]!;
  const hello = socket.frames.find((frame) => frame.typ === Typ.FWD)!;
  expect(parseJSON(hello).op).toBe("DeviceHello1");
  expect([...hello.routeId]).toEqual(new Array(16).fill(2));
  expect(socket.operations).toEqual(["Ping", "GetConfig", "Snapshot"]);
});

test("a computer that ignores reads sent ahead costs one dial, not every later one", async () => {
  const style = { helloAhead: true, readsAhead: true };
  SessionSocket.script = { dropAhead: true };
  const realTimeout = globalThis.setTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) =>
    realTimeout(fn, ms === 8_000 ? 20 : ms)) as typeof setTimeout);
  try {
    expect(await dial(style).catch((error) => error.code)).toBe("timeout");
    expect(style).toEqual({ helloAhead: true, readsAhead: false });
    const { reads } = await dial(style);
    expect(reads).toEqual([]);
    // The readiness Ping left only after SESSION_ESTABLISHED had come back.
    expect(SessionSocket.instances[1]!.operations).toEqual(["Ping"]);
  } finally { timers.mockRestore(); }
});

test("a DeviceHello1 lost behind a late bind costs one dial, not every later one", async () => {
  const style = { helloAhead: true, readsAhead: true };
  // The relay forwards it before the computer knows the route; nothing answers.
  SessionSocket.script = { bindLate: "drop" };
  const realTimeout = globalThis.setTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) =>
    realTimeout(fn, ms === 8_000 ? 20 : ms)) as typeof setTimeout);
  try {
    expect(await dial(style).catch((error) => error.code)).toBe("timeout");
    expect(style).toEqual({ helloAhead: false, readsAhead: true });
    await dial(style);
    expect(SessionSocket.log.filter((entry) => entry.startsWith("2:"))).toEqual(["2:DeviceHello1", "2:DeviceHello3", "2:Ping", "2:GetConfig", "2:Snapshot"]);
  } finally { timers.mockRestore(); }
});

test("an answer that overtakes SESSION_ESTABLISHED fails closed and costs one dial", async () => {
  const style = { helloAhead: true, readsAhead: true };
  SessionSocket.script = { establishLate: true };
  expect(await dial(style).catch((error) => error.code)).toBe("bad_message");
  expect(style).toEqual({ helloAhead: true, readsAhead: false });
  const { reads } = await dial(style);
  expect(reads).toEqual([]);
  expect(SessionSocket.instances[1]!.operations).toEqual(["Ping"]);
});

test("a timeout before the route was bound says nothing about the order", async () => {
  const style = { helloAhead: true, readsAhead: true };
  SessionSocket.hold = "bound";
  const realTimeout = globalThis.setTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) =>
    realTimeout(fn, ms === 8_000 ? 20 : ms)) as typeof setTimeout);
  try {
    expect(await dial(style).catch((error) => error.code)).toBe("timeout");
    expect(style).toEqual({ helloAhead: true, readsAhead: true });
  } finally { timers.mockRestore(); }
});

test("a refused handshake reports the computer's code and keeps the fast order", async () => {
  const style = { helloAhead: true, readsAhead: true };
  SessionSocket.script = { refuseHello: "rate_limited" };
  expect(await dial(style).catch((error) => error.code)).toBe("rate_limited");
  expect(style).toEqual({ helloAhead: true, readsAhead: true });
  expect(SessionSocket.instances[0]!.closeCalls).toBeGreaterThan(0);
});

test("reads are sealed only after the computer has proved itself", async () => {
  const stranger = { ...socketPair, psk: new Uint8Array(32).fill(1) };
  const code = await connectSession(URL_WS, stranger, () => undefined, undefined, undefined, undefined, { reads: READS })
    .then(() => "connected", (error) => error.code);
  expect(code).toBe("bad_proof");
  // DeviceHello3 and the reads never left.
  expect(SessionSocket.log).toEqual(["1:DeviceHello1", "1:close"]);
});

test("a computer whose signature fails never receives DeviceHello3 or the reads", async () => {
  SessionSocket.script = { forgeSignature: true };
  expect(await dial().catch((error) => error.code)).toBe("bad_signature");
  expect(SessionSocket.log).toEqual(["1:DeviceHello1", "1:close"]);
});

test("every dial spends exactly one DeviceHello1 from the session's budget", async () => {
  const budget = new HelloBudget();
  const spent = spyOn(budget, "spend");
  await dial(undefined, budget);
  expect(spent).toHaveBeenCalledTimes(1);
  expect(SessionSocket.log.filter((entry) => entry.endsWith(":DeviceHello1"))).toHaveLength(1);
});

const context = () => ({ relayWS: URL_WS, pair: socketPair, style: { helloAhead: true, readsAhead: true }, budget: new HelloBudget() });

test("concurrent start and establish share pending key generation and one first flight", async () => {
  const socket = new SessionSocket();
  let resolve!: (crypto: SessionCrypto) => void;
  const ready = new Promise<SessionCrypto>((done) => { resolve = done; });
  const relay = new RelayDial(new FrameSocket(socket as unknown as WebSocket), () => undefined, ready);
  const ctx = context(), spent = spyOn(ctx.budget, "spend");
  const started = relay.start(ctx);
  const connected = relay.establish(ctx, () => undefined, READS);
  expect(socket.frames).toHaveLength(0);
  resolve(await createSessionCrypto());
  await started;
  const connection = await connected;
  open.push(connection.transport);
  await Promise.all(connection.reads.map((read) => read.answer));
  expect(SessionSocket.instances).toHaveLength(1);
  expect(socket.frames.map((frame) => frame.typ)).toEqual([
    Typ.HELLO_CLIENT, Typ.SESSION_ATTACH, Typ.FWD, Typ.FWD, Typ.FWD, Typ.FWD, Typ.FWD, Typ.PING,
  ]);
  expect(socket.operations).toEqual(["Ping", "GetConfig", "Snapshot"]);
  expect(spent).toHaveBeenCalledTimes(1);
});

test("cancelling during key generation retires the result without sending authentication", async () => {
  const socket = new SessionSocket();
  let resolve!: (crypto: SessionCrypto) => void;
  const ready = new Promise<SessionCrypto>((done) => { resolve = done; });
  const relay = new RelayDial(new FrameSocket(socket as unknown as WebSocket), () => undefined, ready);
  const ctx = context(), spent = spyOn(ctx.budget, "spend");
  const started = relay.start(ctx).catch((error) => error.code);
  relay.close();
  expect(await Promise.race([started, Bun.sleep(100).then(() => "still_waiting")])).toBe("disconnected");
  const crypto = await createSessionCrypto();
  resolve(crypto);
  expect(await started).toBe("disconnected");
  expect(socket.frames).toHaveLength(0);
  expect(spent).not.toHaveBeenCalled();
  await expect(crypto.sharedSecret(new Uint8Array(32).fill(3))).rejects.toThrow("retired");
});

test("a verification provider error waits for and wipes the parallel DH result", async () => {
  const socket = new SessionSocket();
  const crypto = legacySessionCrypto();
  const failure = new Error("verification provider error");
  const shared = new Uint8Array(32).fill(8);
  let resolve!: (bytes: Uint8Array) => void;
  let deriving = false;
  crypto.verify = async () => { throw failure; };
  crypto.sharedSecret = () => { deriving = true; return new Promise((done) => { resolve = done; }); };
  const disposed = spyOn(crypto, "dispose");
  const relay = new RelayDial(new FrameSocket(socket as unknown as WebSocket), () => undefined, Promise.resolve(crypto));
  open.push(relay);
  let settled = false;
  const started = relay.start(context()).catch((error) => { settled = true; return error; });
  const end = Date.now() + 1000;
  while (!deriving && Date.now() < end) await Bun.sleep(1);
  expect(deriving).toBe(true);
  expect(settled).toBe(false);
  resolve(shared);
  expect(await started).toBe(failure);
  expect(shared).toEqual(new Uint8Array(32));
  expect(disposed).toHaveBeenCalled();
  expect(SessionSocket.log).toEqual(["1:DeviceHello1"]);
});


test("closing during native verification rejects promptly and ignores its late result", async () => {
  const socket = new SessionSocket();
  const crypto = legacySessionCrypto();
  let resolve!: (valid: boolean) => void;
  let verifying = false;
  crypto.verify = () => { verifying = true; return new Promise((done) => { resolve = done; }); };
  const relay = new RelayDial(new FrameSocket(socket as unknown as WebSocket), () => undefined, Promise.resolve(crypto));
  const pending = relay.establish(context(), () => undefined, READS).catch((error) => error.code);
  const end = Date.now() + 1000;
  while (!verifying && Date.now() < end) await Bun.sleep(1);
  expect(verifying).toBe(true);
  relay.close();
  expect(await Promise.race([pending, Bun.sleep(100).then(() => "still_waiting")])).toBe("disconnected");
  resolve(true);
  await Bun.sleep(1);
  expect(SessionSocket.log).toEqual(["1:DeviceHello1", "1:close"]);
  expect(socket.operations).toEqual([]);
});
