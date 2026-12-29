import type { ConnectionDiagnostic } from "./connection-diagnostics";

type Recovery = {
  recovery_id: number;
  started_at?: string;
  ready_ms?: number;
  first_snapshot_ms?: number;
  first_data_ms?: number;
  data_kind?: string;
  send_ready_ms?: number;
  cancelled_ms?: number;
};

function recoveries(records: ConnectionDiagnostic[]): Recovery[] {
  const results = new Map<number, Recovery>();
  for (const record of records) {
    const { recovery_id, recovery_elapsed_ms, event } = record;
    if (recovery_id === undefined || recovery_elapsed_ms === undefined) continue;
    const result: Recovery = results.get(recovery_id) ?? { recovery_id };
    if (event === "recovery_start") result.started_at = new Date(record.at).toISOString();
    else if (event === "recovery_ready") result.ready_ms = recovery_elapsed_ms;
    else if (event === "recovery_cancelled") result.cancelled_ms = recovery_elapsed_ms;
    else if (event === "recovery_send_ready") result.send_ready_ms = recovery_elapsed_ms;
    else if (event === "recovery_first_data") {
      result.first_data_ms = recovery_elapsed_ms;
      result.data_kind = record.code;
    } else if (event === "rpc_sample" && record.reason === "Snapshot" && record.first_sample && !record.crossed_background) {
      result.first_snapshot_ms ??= recovery_elapsed_ms;
    } else continue;
    results.set(recovery_id, result);
  }
  return [...results.values()];
}

function directAttempts(records: ConnectionDiagnostic[]) {
  const stats = new Map<number, ConnectionDiagnostic>();
  const ice = new Map<number, ConnectionDiagnostic>();
  for (const record of records) {
    if (record.attempt_no === undefined) continue;
    if (record.event === "direct_stats") stats.set(record.attempt_no, record);
    if (record.event === "ice_gathered") ice.set(record.attempt_no, record);
  }
  return records.filter(record => record.event === "direct_ready" || record.event === "direct_failed").map(record => {
    const sample = record.attempt_no ? stats.get(record.attempt_no) : undefined;
    const gather = record.attempt_no ? ice.get(record.attempt_no) : undefined;
    const outcome = record.event === "direct_ready" ? "connected" : record.reason === "cancelled" ? "cancelled" : "failed";
    return {
      at: new Date(record.at).toISOString(), attempt_no: record.attempt_no, retry_no: record.retry_no,
      outcome, reason: record.reason, code: record.code, elapsed_ms: record.elapsed_ms, relay_active: record.relay_active,
      gather: gather?.reason, gather_ms: gather?.elapsed_ms, signal_ms: record.signal_ms, channel_ms: record.channel_ms,
      ice_state: record.ice_state, peer_state: record.peer_state, channel_state: record.channel_state,
      pair_count: sample?.pair_count, succeeded_pairs: sample?.succeeded_pairs,
      requests_sent: sample?.requests_sent, responses_received: sample?.responses_received,
      local: sample?.selected_local, remote: sample?.selected_remote, protocol: sample?.selected_protocol,
      ice_rtt_ms: sample?.ice_rtt_ms, probe_rtt_ms: record.probe_rtt_ms,
    };
  });
}

function disconnects(records: ConnectionDiagnostic[]) {
  const hidden = new Map<string, number>();
  const closed = new Map<string, number>();
  for (const record of records) {
    if (record.event === "transport_closed" && record.route_id && record.ws_code !== undefined) closed.set(record.route_id, record.ws_code);
  }
  return records.flatMap(record => {
    const { event, route_id, at } = record;
    if (route_id && event === "page_hidden" && !hidden.has(route_id)) hidden.set(route_id, at);
    if (route_id && event === "page_visible") hidden.delete(route_id);
    if (event !== "disconnect") return [];
    const since = route_id && record.hidden ? hidden.get(route_id) : undefined;
    return [{ at: new Date(at).toISOString(), transport: record.transport, reason: record.reason, code: record.code,
      ws_code: record.ws_code ?? (route_id ? closed.get(route_id) : undefined), pending_rpcs: record.pending_rpcs, hidden: record.hidden,
      hidden_ms: since !== undefined && since <= at ? at - since : undefined }];
  });
}

function relayDials(records: ConnectionDiagnostic[]) {
  const dials = new Map<number, ConnectionDiagnostic[]>();
  for (const record of records) {
    if (record.connect_id === undefined) continue;
    const dial = dials.get(record.connect_id) ?? [];
    dial.push(record);
    dials.set(record.connect_id, dial);
  }
  return [...dials].map(([connect_id, steps]) => {
    const last = steps.at(-1)!;
    const elapsed = (event: string) => steps.find(item => item.event === event)?.elapsed_ms;
    return { connect_id, at: new Date(last.at).toISOString(), recovery_id: last.recovery_id,
      last_stage: last.event, code: last.code, elapsed_ms: last.elapsed_ms, ws_open_ms: elapsed("ws_open"),
      route_bound_ms: elapsed("route_bound"), verified_ms: elapsed("hello_verified"), established_ms: elapsed("session_established") };
  });
}

const failureEvents = new Set(["rpc_timeout", "rpc_refused", "guided_scroll_failed", "guided_stalled", "guided_failed", "connect_failed", "probe_failed"]);

function machineSummary(machine_no: number | null, records: ConnectionDiagnostic[]) {
  const attempts = directAttempts(records);
  const connected = attempts.filter(item => item.outcome === "connected").length;
  const failed = attempts.filter(item => item.outcome === "failed");
  const lost = disconnects(records);
  const recovery = recoveries(records);
  const config = records.filter(record => record.event === "runtime_config").at(-1);
  const errors = records.filter(record => failureEvents.has(record.event));
  const slow = records.filter(record => record.event === "rpc_sample" && !record.crossed_background && !record.hidden && (record.elapsed_ms ?? 0) >= 1000)
    .sort((left, right) => right.elapsed_ms! - left.elapsed_ms!);
  const findings: string[] = [];
  if (attempts.length) {
    const stillRelay = failed.filter(item => item.relay_active).length;
    findings.push(machine_no === null ? "有未归属的直连记录，旧版本可能未记录成功事件。" :
      `P2P 成功 ${connected} 次，失败 ${failed.length} 次，取消 ${attempts.length - connected - failed.length} 次。`);
    if (stillRelay) findings.push(`${stillRelay} 次直连失败时仍持有 Relay 连接，不等于整个会话断开。`);
    const timeouts = failed.filter(item => item.reason === "channel_timeout");
    if (timeouts.length) findings.push(`${timeouts.length} 次收到对端答复后等待数据通道超时；不能据此判定防火墙或运营商故障。`);
    const unanswered = timeouts.filter(item => (item.requests_sent ?? 0) > 0 && item.responses_received === 0);
    if (unanswered.length) findings.push(`${unanswered.length} 次超时时浏览器报告已发出 ICE 检查、尚未收到响应。`);
  }
  if (lost.length) findings.push(`传输路径断开 ${lost.length} 次，其中 ${lost.filter(item => item.hidden).length} 次页面处于后台。`);
  const delayed = recovery.filter(item => item.ready_ms !== undefined && item.first_data_ms !== undefined && item.first_data_ms - item.ready_ms >= 1000);
  if (delayed.length) findings.push(`${delayed.length} 次连接就绪后至少 1 秒才发布首份数据。`);
  if (slow.length) findings.push(`前台慢请求样本 ${slow.length} 条，最长 ${slow[0]!.reason} ${slow[0]!.elapsed_ms} ms（从进入传输层开始，不含等待切路）。`);
  const blocked = errors.filter(item => item.event === "guided_stalled" && item.text_acked && item.enter_attempted === false);
  if (blocked.length) findings.push(`${blocked.length} 次文字已确认但未自动按 Enter，请先核对终端，不要重复发送。`);
  for (const op of new Set(errors.filter(item => item.event === "rpc_refused" && item.code === "unsupported").map(item => item.reason))) {
    findings.push(`${op} 返回 unsupported，需核对该操作的能力支持。`);
  }
  return {
    machine_no, findings, last_daemon_build: config?.daemon_build, last_runtime: config?.reason, last_client_scroll: config?.client_scroll,
    last_network_mode: records.filter(item => item.event === "network_mode").at(-1)?.reason,
    attempts, relay_dials: relayDials(records), disconnects: lost, recoveries: recovery,
    slowest_requests: slow.slice(0, 10).map(item => ({ at: new Date(item.at).toISOString(), op: item.reason,
      sent_transport: item.relay_route_id ? "relay" : item.transport, carried: !!item.relay_route_id,
      transport: item.transport, elapsed_ms: item.elapsed_ms, pending_rpcs: item.pending_rpcs })),
    recent_errors: errors.slice(-10).map(item => ({ at: new Date(item.at).toISOString(), event: item.event,
      sent_transport: item.sent_transport, transport: item.transport,
      phase: item.phase, reason: item.reason, code: item.code, image_check: item.image_check, elapsed_ms: item.elapsed_ms,
      text_acked: item.text_acked, enter_attempted: item.enter_attempted, echo_ms: item.echo_ms, echo_read_errors: item.echo_read_errors })),
    slow_display_samples: records.filter(item => item.event === "guided_patch_slow" || item.event === "terminal_write_slow").length,
    guarded_sent: records.filter(item => item.event === "guided_sent").length,
    local_scroll_samples: records.filter(item => item.event === "guided_local_scroll").length,
  };
}

export function connectionSummary(records: ConnectionDiagnostic[], selected?: number) {
  const groups = new Map<number | null, ConnectionDiagnostic[]>();
  for (const record of records) {
    const key = record.machine_no ?? null;
    const group = groups.get(key) ?? [];
    group.push(record);
    groups.set(key, group);
  }
  const unassigned = groups.get(null);
  groups.delete(null);
  return {
    scope: "仅汇总保留的事件样本；时间为 UTC，电脑编号仅在当前页面有效，未归属事件不按时间推断。",
    utc_offset_minutes: -new Date().getTimezoneOffset(),
    first_at: records.length ? new Date(records[0]!.at).toISOString() : null,
    last_at: records.length ? new Date(records.at(-1)!.at).toISOString() : null,
    selected_machine_no: selected,
    machines: [...groups].map(([machine, group]) => machineSummary(machine, group)),
    unassigned: unassigned ? machineSummary(null, unassigned) : undefined,
  };
}
