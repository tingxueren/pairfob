import { expect, spyOn, test } from "bun:test";
import { connectionDiagnostics, diagnosticMachine } from "./connection-diagnostics";
import { connectionSummary } from "./connection-summary";
import { DirectDiagnostics } from "./direct-diagnostics";
import { DirectSessionDriver, type DirectSessionHost } from "./session-direct";

const localRoute = "bc".repeat(16);
const remoteRoute = "ef".repeat(16);

test("a prewarmed channel timeout retains both routes and browser evidence before close, without leaking SDP", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
  const realTimeout = globalThis.setTimeout;
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number) =>
    realTimeout(callback, ms === 8000 ? 10 : ms)) as typeof setTimeout);
  const calls: string[] = [];
  const sdp = "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:1 1 UDP 1 192.0.2.1 5000 typ srflx\r\n";
  class Peer extends EventTarget {
    iceGatheringState = "complete";
    iceConnectionState = "checking";
    connectionState = "connecting";
    localDescription = { sdp };
    createDataChannel() { return Object.assign(new EventTarget(), { readyState: "connecting", close() {} }); }
    async createOffer() { return { sdp }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    async getStats() {
      calls.push("stats");
      return new Map([["private-pair", { type: "candidate-pair", state: "in-progress", requestsSent: 5, responsesReceived: 0 }]]);
    }
    close() { calls.push("closed"); }
  }
  Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: Peer });
  const daemonId = "private-daemon";
  const relay = {
    kind: "relay", active: true,
    diagnosticContext: () => ({ machine_no: diagnosticMachine(daemonId), route_id: localRoute, recovery_id: 12 }),
    diagnose: (event: string) => calls.push(event),
    rpc: async (op: string, params: { attempt_id: string }) => {
      calls.push(op);
      return { attempt_id: params.attempt_id, route_id: remoteRoute, sdp: sdp.replace("srflx", "host") };
    },
  };
  const driver = new DirectSessionDriver({
    pair: { daemonId }, relayWS: "wss://private.example/v2/ws", stopped: false, networkAvailable: true, networkMode: "p2p",
    options: { p2p: true }, getTransport: () => relay, observe() {},
  } as unknown as DirectSessionHost);
  try {
    driver.prepareForRelay();
    await Bun.sleep(1);
    await expect(driver.switchTransport("p2p")).rejects.toMatchObject({ diagnostic: "channel_timeout" });
    expect(calls).toEqual(["TransportOffer", "stats", "closed", "direct_retry"]);
    const rows = connectionDiagnostics().filter(item => item.machine_no === diagnosticMachine(daemonId));
    const failure = rows.find(item => item.event === "direct_failed")!;
    expect(failure).toMatchObject({ relay_route_id: localRoute, route_id: remoteRoute, retry_no: 0, recovery_id: 12,
      reason: "channel_timeout", relay_active: true, local_srflx: 1, remote_host: 1, peer_state: "connecting", ice_state: "checking" });
    expect(failure.channel_ms).toBeGreaterThan(0);
    expect(rows.find(item => item.event === "ice_gathered")?.attempt_no).toBe(failure.attempt_no);
    const summary = connectionSummary(rows).machines[0]!;
    expect(summary.attempts[0]).toMatchObject({ requests_sent: 5, responses_received: 0, gather: "complete" });
    expect(summary.findings.join()).toContain("尚未收到响应");
    expect(JSON.stringify([summary, rows])).not.toMatch(/private|192\.0\.2|candidate:|p2p_[a-zA-Z0-9_-]{24}/);
  } finally {
    driver.dispose();
    timer.mockRestore();
    if (original) Object.defineProperty(globalThis, "RTCPeerConnection", original);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  }
});

test("late stats only annotate their own attempt and expose selected candidate types, never addresses", async () => {
  const first = new DirectDiagnostics("private-first");
  const second = new DirectDiagnostics("private-second");
  const third = new DirectDiagnostics("private-third");
  const report = new Map<string, unknown>([
    ["transport", { type: "transport", selectedCandidatePairId: "selected" }],
    ["selected", { id: "selected", type: "candidate-pair", state: "succeeded", localCandidateId: "local", remoteCandidateId: "remote", currentRoundTripTime: 0.032 }],
    ["local", { candidateType: "srflx", protocol: "udp", address: "private-address" }],
    ["remote", { candidateType: "host", address: "private-host" }],
  ]);
  for (const trace of [first, second, third]) trace.begin({}, 0);
  first.inspect({ getStats: async () => report } as unknown as RTCPeerConnection, {} as RTCDataChannel);
  first.finish("direct_ready", { probe_rtt_ms: 70 });
  second.inspect({ getStats: () => { throw Error("private"); } } as unknown as RTCPeerConnection, {} as RTCDataChannel);
  second.finish("direct_failed", { reason: "channel_timeout" });
  third.inspect({ getStats: async () => { throw Error("private"); } } as unknown as RTCPeerConnection, {} as RTCDataChannel);
  third.finish("direct_ready", {});
  await Bun.sleep(0);
  const selected = diagnosticMachine("private-second");
  const machines = [first, second, third].map(trace => trace.scope.machine_no);
  const summary = connectionSummary(connectionDiagnostics().filter(item => machines.includes(item.machine_no)), selected);
  expect(summary.selected_machine_no).toBe(second.scope.machine_no);
  expect(new Set(machines).size).toBe(3);
  expect(summary.machines[0]?.attempts[0]).toMatchObject({ local: "srflx", remote: "host", protocol: "udp", ice_rtt_ms: 32, probe_rtt_ms: 70 });
  expect(summary.machines[1]?.attempts[0]?.outcome).toBe("failed");
  expect(summary.machines[1]?.attempts[0]?.pair_count).toBeUndefined();
  expect(summary.machines[2]?.attempts[0]?.outcome).toBe("connected");
  expect(JSON.stringify(summary)).not.toMatch(/private|尚未收到响应/);
});
