import { expect, test } from "bun:test";
import { connectionSummary } from "./connection-summary";
import { sanitizeConnectionDiagnostic } from "./connection-diagnostics";

test("separate background disconnects, network readiness, first snapshot, UI publication and guarded delivery", () => {
  const at = Date.now();
  const route_id = "ab".repeat(16);
  const first = { machine_no: 4, route_id, at };
  const second = { machine_no: 5, route_id, at };
  const clock = { ...first, recovery_id: 1 };
  const summary = connectionSummary([
    { ...first, event: "runtime_config", daemon_build: "1.4.25", reason: "herdr", client_scroll: true },
    { ...first, event: "page_hidden" },
    { ...second, event: "page_visible" },
    { ...first, event: "disconnect", hidden: true, pending_rpcs: 3, at: at + 23000 },
    { ...first, event: "transport_closed", ws_code: 1006 },
    { ...second, event: "transport_closed", ws_code: 1000 },
    { ...clock, event: "ws_open", connect_id: 1, elapsed_ms: 800 },
    { ...clock, event: "ws_open", connect_id: 2, elapsed_ms: 300 },
    { ...clock, event: "session_ready", connect_id: 1, elapsed_ms: 4000 },
    { ...clock, event: "recovery_ready", recovery_elapsed_ms: 4200 },
    { ...second, event: "recovery_ready", recovery_id: 1, recovery_elapsed_ms: 300 },
    { ...clock, event: "rpc_sample", reason: "Snapshot", crossed_background: true, elapsed_ms: 29000, recovery_elapsed_ms: 4310, first_sample: true },
    { ...clock, event: "rpc_sample", reason: "Snapshot", elapsed_ms: 2310, recovery_elapsed_ms: 6520, first_sample: true },
    { ...clock, event: "recovery_first_data", code: "Snapshot", recovery_elapsed_ms: 6810 },
    { ...first, event: "guided_stalled", text_acked: true, enter_attempted: false },
    { ...second, event: "rpc_refused", code: "unsupported", reason: "TerminalScroll" },
    { at, event: "direct_failed", reason: "channel_timeout" },
  ], 5);
  expect(summary.machines).toHaveLength(2);
  const machine = summary.machines[0]!;
  expect(machine.last_daemon_build).toBe("1.4.25");
  expect(machine.disconnects[0]).toMatchObject({ hidden_ms: 23000, pending_rpcs: 3, ws_code: 1006 });
  expect(machine.relay_dials[0]).toMatchObject({ ws_open_ms: 800, last_stage: "session_ready", elapsed_ms: 4000 });
  expect(machine.recoveries[0]).toMatchObject({ ready_ms: 4200, first_snapshot_ms: 6520, first_data_ms: 6810 });
  expect(machine.slowest_requests).toHaveLength(1);
  expect(machine.findings.join()).toMatch(/首份数据.*未自动按 Enter/);
  expect(summary.machines[1]!.findings.join()).toContain("TerminalScroll");
  expect(summary.unassigned?.attempts).toHaveLength(1);
  expect(summary.unassigned?.findings.join()).not.toContain("成功 0");
  expect(connectionSummary([]).machines).toEqual([]);
});

test("persisted evidence rejects addresses, identifiers, malformed builds and nonfinite counters", () => {
  const at = Date.now();
  const row = sanitizeConnectionDiagnostic({ at, event: "direct_stats", machine_no: "private", attempt_no: -1,
    selected_local: "private", relay_route_id: "private", requests_sent: Infinity, daemon_build: "1.2.3-private",
    ice_rtt_ms: -1, address: "private", selected_protocol: "udp", effective_type: "4g", remote_host: 2 }, at);
  expect(row).toEqual({ at, event: "direct_stats", selected_local: "other", selected_protocol: "udp", effective_type: "4g", remote_host: 2 });
});
