import { beforeEach, expect, test } from "bun:test";
import { connectionDiagnostics } from "../../lib/protocol/connection-diagnostics";
import { RecoveryDiagnostics } from "../../lib/protocol/recovery-diagnostics";
import type { LiveSession } from "../../lib/protocol/session-types";
import { noteRecoveryStep } from "./recovery-progress";

let session: LiveSession;
let recovery: RecoveryDiagnostics;
let connected = false;
beforeEach(() => {
  recovery = new RecoveryDiagnostics();
  connected = false;
  session = { isConnected: () => connected, connectionRecovery: recovery.context } as LiveSession;
});
const samples = (id?: number) => connectionDiagnostics().filter(row => row.recovery_id === id);

test("one clock distinguishes a retained view, a verified path, applied data and a sendable field", () => {
  recovery.start();
  const clock = recovery.context()!;
  const id = clock().recovery_id;
  for (let i = 0; i < 3; i++) {
    noteRecoveryStep(session, clock, "recovery_cached_view");
    noteRecoveryStep(session, clock, "recovery_first_data", "AgentTrace");
    noteRecoveryStep(session, clock, "recovery_send_ready");
  }
  expect(samples(id).map(x => x.event)).toEqual(["recovery_start", "recovery_cached_view"]);
  connected = true;
  recovery.ready();
  noteRecoveryStep(session, clock, "recovery_send_ready");
  noteRecoveryStep(session, clock, "recovery_first_data", "PaneRead");
  noteRecoveryStep(session, clock, "recovery_first_data", "Snapshot");
  noteRecoveryStep(session, clock, "recovery_send_ready");
  const rows = samples(id);
  expect(rows.map(x => x.event)).toEqual([
    "recovery_start", "recovery_cached_view", "recovery_ready", "recovery_send_ready", "recovery_first_data",
  ]);
  expect(rows.at(-1)?.code).toBe("PaneRead");
  for (const row of rows) expect(row.recovery_elapsed_ms).toBeGreaterThanOrEqual(0);
});

test("late or cancelled reads and other pooled owners cannot report progress", () => {
  recovery.start();
  const old = recovery.context()!;
  recovery.cancel();
  connected = true;
  noteRecoveryStep(session, old, "recovery_first_data", "AgentTrace");
  recovery.start();
  const current = recovery.context()!;
  recovery.ready();
  noteRecoveryStep(session, old, "recovery_first_data", "AgentTrace");
  noteRecoveryStep(session, current, "recovery_cached_view");
  const other = { ...session, connectionRecovery: () => () => ({ recovery_id: 50, recovery_elapsed_ms: 0 }) };
  noteRecoveryStep(other, current, "recovery_first_data", "Snapshot");
  noteRecoveryStep(null, current, "recovery_first_data", "Snapshot");
  expect(samples(old().recovery_id).map(x => x.event)).toEqual(["recovery_start", "recovery_cancelled"]);
  expect(samples(current().recovery_id).map(x => x.event)).toEqual(["recovery_start", "recovery_ready"]);
  noteRecoveryStep(session, current, "recovery_first_data", "TerminalFrame");
  expect(samples(current().recovery_id).at(-1)?.code).toBe("TerminalFrame");
});

test("no raw fields or identifiers escape from an observation", () => {
  const id = Date.now() + 10000;
  const clock = () => ({ recovery_id: id, recovery_elapsed_ms: 123.4,
    route_id: "a".repeat(32), hidden: true, text: "private", path: "/secret", code: "Ping" });
  connected = true;
  session.connectionRecovery = () => clock;
  noteRecoveryStep(session, clock, "recovery_first_data", "AgentTrace");
  const [row] = samples(id);
  expect(Object.keys(row).sort()).toEqual(["at", "code", "event", "recovery_elapsed_ms", "recovery_id"]);
  expect(row.recovery_elapsed_ms).toBe(123);
  expect(row.code).toBe("AgentTrace");
});
