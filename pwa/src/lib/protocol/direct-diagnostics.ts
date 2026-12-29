import { diagnosticMachine, recordConnectionDiagnostic, type ConnectionDiagnostic } from "./connection-diagnostics";
import { pageHidden } from "./page-activity";

export type DirectCandidateSummary = {
  host: number;
  srflx: number;
  relay: number;
};

type Stage = "offer_wait_ms" | "signal_ms" | "channel_ms" | "handshake_ms" | "commit_probe_ms";
type Evidence = Partial<Omit<ConnectionDiagnostic, "at" | "event">>;
let sequence = Date.now();

function counters(report: RTCStatsReport): Evidence {
  const pairs: RTCIceCandidatePairStats[] = [];
  let selectedId: string | undefined;
  report.forEach(entry => {
    if (entry.type === "transport" && entry.selectedCandidatePairId) selectedId = entry.selectedCandidatePairId;
    if (entry.type === "candidate-pair") pairs.push(entry);
  });
  const result: Evidence = { pair_count: pairs.length, succeeded_pairs: pairs.filter(pair => pair.state === "succeeded").length };
  for (const pair of pairs) {
    if (typeof pair.requestsSent === "number") result.requests_sent = (result.requests_sent ?? 0) + pair.requestsSent;
    if (typeof pair.requestsReceived === "number") result.requests_received = (result.requests_received ?? 0) + pair.requestsReceived;
    if (typeof pair.responsesReceived === "number") result.responses_received = (result.responses_received ?? 0) + pair.responsesReceived;
    if (pair.id !== selectedId || !selectedId) continue;
    const local = report.get(pair.localCandidateId);
    result.selected_local = local?.candidateType;
    result.selected_remote = report.get(pair.remoteCandidateId)?.candidateType;
    result.selected_protocol = local?.protocol;
    if (typeof pair.currentRoundTripTime === "number") result.ice_rtt_ms = pair.currentRoundTripTime * 1000;
  }
  return result;
}

export class DirectDiagnostics {
  readonly scope: Evidence;
  private readonly details: Evidence = {};
  private started = 0;
  private changed = 0;
  private stage: Stage = "offer_wait_ms";

  constructor(daemonId: string) {
    this.scope = { machine_no: diagnosticMachine(daemonId), attempt_no: ++sequence, transport: "p2p" };
  }

  begin(relay: Evidence, retry: number): void {
    this.started = this.changed = performance.now();
    Object.assign(this.scope, { relay_route_id: relay.route_id, recovery_id: relay.recovery_id, retry_no: retry });
    recordConnectionDiagnostic({ event: "direct_start", ...this.scope, hidden: pageHidden() });
  }

  advance(stage: Stage): void {
    const now = performance.now();
    this.details[this.stage] = now - this.changed;
    this.changed = now;
    this.stage = stage;
  }

  offered(local: DirectCandidateSummary): void {
    Object.assign(this.details, { local_host: local.host, local_srflx: local.srflx, local_relay: local.relay });
    this.advance("signal_ms");
  }

  answered(route: string, remote: DirectCandidateSummary): void {
    this.scope.route_id = route;
    Object.assign(this.details, { remote_host: remote.host, remote_srflx: remote.srflx, remote_relay: remote.relay });
    this.advance("channel_ms");
  }

  inspect(peer: RTCPeerConnection, channel: RTCDataChannel): void {
    try {
      this.details.ice_state = peer.iceConnectionState;
      this.details.peer_state = peer.connectionState;
      this.details.channel_state = channel.readyState;
      const scope = { ...this.scope };
      void peer.getStats().then(report => {
        recordConnectionDiagnostic({ event: "direct_stats", ...scope, ...counters(report) });
      }).catch(() => undefined);
    } catch { return; }
  }

  finish(event: "direct_ready" | "direct_failed", result: Evidence): void {
    const now = performance.now();
    this.details[this.stage] = now - this.changed;
    recordConnectionDiagnostic({ event, ...this.scope, ...this.details, ...result, hidden: pageHidden(), elapsed_ms: now - this.started });
  }
}
