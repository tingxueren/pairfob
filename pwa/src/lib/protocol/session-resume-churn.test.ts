import { afterEach, expect, spyOn, test } from "bun:test";
import { DirectSessionDriver, type DirectSessionHost } from "./session-direct";
import type { SessionTransport } from "./session-transport";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

function fixture() {
  let wall = 100_000;
  const clock = spyOn(Date, "now").mockImplementation(() => wall);
  cleanups.push(() => clock.mockRestore());
  const probes: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
  const events: string[] = [];
  const relay = {
    kind: "relay", diagnose() {}, directChannel: () => null,
    rpc: () => new Promise((resolve, reject) => probes.push({ resolve, reject })),
    suspend() { events.push("suspended"); },
  } as unknown as SessionTransport;
  let current = relay;
  const host = {
    stopped: false, networkAvailable: true, networkMode: "auto", options: { p2p: false },
    getTransport: () => current, emit: (event: { type: string }) => events.push(event.type),
    prepareRelay() {}, cancelPreparedRelay() {}, standbyRelay: () => false,
  } as DirectSessionHost;
  const driver = new DirectSessionDriver(host);
  cleanups.push(() => driver.dispose());
  return { driver, host, relay, probes, events, advance(ms: number) { wall += ms; },
    replace() { current = { ...relay } as SessionTransport; return current; } };
}

test("a delayed pageshow after the successful visibility probe does not verify the same path again", async () => {
  const f = fixture();
  f.driver.setPageHidden(true); f.advance(500); f.driver.setPageHidden(false);
  expect(f.driver.probe(f.relay, "probe")).toBe(true);
  f.probes[0]!.resolve({}); await settle();
  f.advance(100);
  expect(f.driver.probe(f.relay, "probe")).toBe(false);
  expect(f.probes).toHaveLength(1);
  expect(f.events).toEqual(["checking", "connected"]);
});

test("every actual background return still requires a fresh response even within the coalescing window", async () => {
  const f = fixture();
  f.driver.probe(f.relay, "probe"); f.probes[0]!.resolve({}); await settle();
  f.driver.setPageHidden(true); f.advance(10); f.driver.setPageHidden(false);
  expect(f.driver.probe(f.relay, "probe")).toBe(true);
  expect(f.events.at(-1)).toBe("checking");
  f.probes[1]!.resolve({}); await settle();
  expect(f.events.at(-1)).toBe("connected");
});

test("a recent foreground success cannot suppress a network change, read failure, new transport or later probe", async () => {
  for (const action of ["path", "read", "replacement", "later"] as const) {
    const f = fixture();
    f.driver.probe(f.relay, "probe"); f.probes[0]!.resolve({}); await settle();
    const transport = action === "replacement" ? f.replace() : f.relay;
    if (action === "later") f.advance(1_001);
    expect(f.driver.probe(transport, action === "read" || action === "path" ? action : "probe")).toBe(true);
    expect(f.probes).toHaveLength(2);
    f.probes[1]!.resolve({}); await settle();
  }
});

function failingDirectFixture() {
  const rtc = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
  Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: class {} });
  cleanups.push(() => {
    if (rtc) Object.defineProperty(globalThis, "RTCPeerConnection", rtc);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  });
  const f = fixture();
  f.host.options.p2p = true;
  const timers = new Map<number, { run: () => void; ms: number }>();
  let serial = 0, attempts = 0;
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms: number) => {
    timers.set(++serial, { run, ms }); return serial;
  }) as typeof setTimeout);
  const clear = spyOn(globalThis, "clearTimeout").mockImplementation(((id: number) => timers.delete(id)) as typeof clearTimeout);
  cleanups.push(() => { timer.mockRestore(); clear.mockRestore(); });
  const internals = f.driver as unknown as { startDirectUpgrade: () => Promise<void> };
  internals.startDirectUpgrade = async () => { attempts++; throw new Error("ICE unavailable"); };
  return { ...f, timers, attempts: () => attempts };
}

test("failed P2P attempts keep their remaining cooldown when a healthy relay returns from background", async () => {
  const f = failingDirectFixture();
  f.driver.onRelayReady(f.relay); await settle();
  expect(f.attempts()).toBe(1);
  const delay = [...f.timers.values()][0]!.ms;
  f.driver.setPageHidden(true); expect(f.timers.size).toBe(0);
  f.advance(1_000); f.driver.setPageHidden(false);
  f.driver.probe(f.relay, "probe"); f.probes[0]!.resolve({}); await settle();
  expect(f.attempts()).toBe(1);
  expect([...f.timers.values()].map(timer => timer.ms)).toEqual([delay - 1_000]);
  const [id, timer] = [...f.timers.entries()][0]!;
  f.timers.delete(id); f.advance(delay - 1_000); timer.run(); await settle();
  expect(f.attempts()).toBe(2);
});

test("replacing the relay cannot erase the P2P failure cooldown", async () => {
  const f = failingDirectFixture();
  f.driver.onRelayReady(f.relay); await settle();
  const delay = [...f.timers.values()][0]!.ms;
  f.advance(500); f.driver.onRelayReady(f.replace()); await settle();
  expect(f.attempts()).toBe(1);
  expect([...f.timers.values()].map(timer => timer.ms)).toEqual([delay - 500]);
});

test("an explicit P2P request bypasses the cooldown", async () => {
  const f = failingDirectFixture();
  f.driver.onRelayReady(f.relay); await settle();
  await expect(f.driver.switchTransport("p2p")).rejects.toThrow("ICE unavailable");
  expect(f.attempts()).toBe(2);
});

test("a P2P failure settling while hidden is still backed off on the next return", async () => {
  const f = failingDirectFixture();
  f.driver.onRelayReady(f.relay);
  f.driver.setPageHidden(true); await settle();
  expect(f.timers.size).toBe(0);
  f.advance(1_000); f.driver.setPageHidden(false);
  f.driver.probe(f.relay, "probe"); f.probes[0]!.resolve({}); await settle();
  expect(f.attempts()).toBe(1);
  expect(f.timers.size).toBe(1);
});

test("an elapsed cooldown or actual network change allows a new direct attempt", async () => {
  for (const action of ["elapsed", "network"] as const) {
    const f = failingDirectFixture();
    f.driver.onRelayReady(f.relay); await settle();
    const delay = [...f.timers.values()][0]!.ms;
    f.driver.setPageHidden(true);
    f.advance(action === "elapsed" ? delay + 1 : 100);
    f.driver.setPageHidden(false);
    if (action === "network") f.driver.resetBackoff();
    f.driver.probe(f.relay, action === "network" ? "path" : "probe");
    f.probes[0]!.resolve({}); await settle();
    expect(f.attempts()).toBe(2);
  }
});
