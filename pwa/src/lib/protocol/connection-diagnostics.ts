/** Browser-local, bounded connection evidence. No messages, URLs, SDP or RPC payloads. */
export type ConnectionDetails = {
  reason?: string;
  ice_state?: string;
  peer_state?: string;
  channel_state?: string;
  buffered_bytes?: number;
  ws_code?: number;
  ws_clean?: boolean;
};
export type ConnectionDiagnostic = ConnectionDetails & {
  at: number;
  event: string;
  machine_no?: number;
  daemon_build?: string;
  attempt_no?: number;
  retry_no?: number;
  retry_ms?: number;
  relay_route_id?: string;
  sent_route_id?: string;
  sent_transport?: string;
  relay_active?: boolean;
  effective_type?: string;
  network_rtt_ms?: number;
  online?: boolean;
  offer_wait_ms?: number;
  signal_ms?: number;
  channel_ms?: number;
  handshake_ms?: number;
  commit_probe_ms?: number;
  probe_rtt_ms?: number;
  local_host?: number;
  local_srflx?: number;
  local_relay?: number;
  remote_host?: number;
  remote_srflx?: number;
  remote_relay?: number;
  pair_count?: number;
  succeeded_pairs?: number;
  requests_sent?: number;
  requests_received?: number;
  responses_received?: number;
  selected_local?: string;
  selected_remote?: string;
  selected_protocol?: string;
  ice_rtt_ms?: number;
  first_sample?: boolean;
  crossed_background?: boolean;
  input_to_write_ms?: number;
  scroll_to_write_ms?: number;
  route_id?: string;
  pwa_asset?: string;
  transport?: string;
  code?: string;
  hidden?: boolean;
  pending_rpcs?: number;
  pong_wait_ms?: number;
  connect_id?: number;
  elapsed_ms?: number;
  recovery_id?: number;
  recovery_elapsed_ms?: number;
  phase?: string;
  previous_phase?: string;
  stored_count?: number;
  usable_count?: number;
  invalid_count?: number;
  other_origin_count?: number;
  notification_id?: number;
  submit_at?: number;
  baseline_ms?: number;
  send_text_ms?: number;
  echo_ms?: number;
  enter_ms?: number;
  first_change_ms?: number;
  max_read_ms?: number;
  last_read_code?: string;
  image_check?: string;
  text_acked?: boolean;
  enter_attempted?: boolean;
  screen_truncated?: boolean;
  attachment_count?: number;
  echo_reads?: number;
  echo_read_errors?: number;
  screen_changed?: boolean;
  image_marker_added?: boolean;
  client_scroll?: boolean;
};
/** One row per hour, event and code. The detail ring rolls over; a day does not. */
export type DiagnosticCount = { hour: number; event: string; code?: string; count: number };
const KEY = "pairfob.connection-diagnostics.v1";
const LIMIT = 600;
const TTL = 24 * 60 * 60 * 1000;
const BUCKET_MS = 60 * 60 * 1000;
const TOKENS = new Set((
  "rpc_refused TerminalInput TerminalResize TerminalClose PromptAgent AgentInspect AgentTraceModelSummary AgentQuota AgentQuotaV2 AgentQuotaStream " +
  "RenamePane RenameTab RenameWorkspace ClosePane CloseTab CloseWorkspace CreateConversation CreateTab SplitPane ListSessions ResizePane SwapPane ZoomPane " +
  "WorkspaceUploadBegin WorkspaceUploadWrite WorkspaceUploadStatus WorkspaceUploadCommit WorkspaceUploadCancel " +
  "WorkspaceUploadBeginV2 WorkspaceUploadWriteV2 WorkspaceUploadStatusV2 WorkspaceUploadCommitV2 WorkspaceUploadCancelV2 " +
  "DaemonUpdateStatus DaemonUpdate PushSubscribe RevokeDevice ListDevices ListWorktrees DirIndex CreateWorktree OpenWorktree " +
  "WorkspaceOpen WorkspaceResolve WorkspaceSearch WorkspaceList WorkspaceListAtRoot WorkspaceRead WorkspaceReadAtRoot " +
  "WorkspaceMediaOpen WorkspaceMediaOpenAtRoot WorkspaceMediaRead WorkspaceMediaClose WorkspaceRename WorkspaceDelete " +
  "WorkspaceDownloadOpen WorkspaceDownloadOpenAtRoot WorkspaceDownloadRead WorkspaceDownloadClose GitStatus GitDiff GitBranches " +
  "ListMachines LinkMachine LinkMachineStatus LinkMachineCancel DesktopOpen DesktopInput DesktopPing DesktopClose DesktopRestart " +
  "DesktopClipboardRead DesktopClipboardWrite DesktopSources DesktopSelectSource DesktopSetQuality " +
  "guided_start guided_text_acked guided_waiting guided_local_scroll boundary arrow up down " +
  "image_pending image_body_ineligible image_count_mismatch image_old_prompt image_body_mismatch " +
  "image_sequence_mismatch image_extra_rows image_candidate image_matched " +
  "guided_sent guided_stalled guided_cancelled guided_failed guided_scroll_failed TerminalOpen TerminalScroll " +
  "baseline SendText verify_echo SendKeys inactive invalid_screen unchanged_screen unverified_echo read_failed matched pane_not_found " +
  "notify_sw_active notify_sw_shown notify_sw_click notify_sw_clients notify_sw_selected notify_sw_message notify_sw_ack " +
  "notify_sw_focus notify_sw_navigate notify_sw_client_error notify_sw_open notify_sw_error captured sent missing " +
  "notify_local_post notify_local_cancel notify_received notify_deferred notify_dispatch notify_resolve notify_open_result notify_error notify_settled " +
  "worker_message hashchange native_message invalid_target refresh switch_computer switch_default computer_missing pane_missing opened superseded pending consumed hidden " +
  "catalog_read catalog_failed catalog_hint_failed credential_deleted credential_delete_failed download_refused phase_changed boot_decision network_lifecycle online " +
  "boot connect pairing resuming live pick resume storage_unavailable bad_relay ok storage_error storage_timeout storage_security storage_unknown storage_empty online_hint_stale " +
  "unpaired invalid_credential bad_proof bad_signature fp_mismatch " +
  "recovery_start recovery_ready recovery_cancelled ice_terminal foreground_transport_failed terminal_open_start terminal_open_ready terminal_first_frame " +
  "recovery_cached_view recovery_first_data recovery_send_ready TerminalFrame " +
  "connect_start warmup_start ws_open hello_sent route_bound hello_verified session_established session_ready connect_failed warmup_cancelled view_committed recovery_budget_exhausted " +
  "standby_ready unbound rate_limited " +
  "ice_gathered complete reflexive local partial ice_timeout " +
  "direct_start direct_ready direct_retry direct_stats direct_restart candidate_disconnect host srflx prflx udp tcp slow-2g 2g 3g 4g " +
  "runtime_config herdr fake network_mode auto rpc_sample TransportOffer TransportCommit TransportRestart guided_patch_slow terminal_write_slow herdr_offline partial_failure " +
  "direct_failed p2p_unavailable p2p_required unsupported unavailable offer signal answer channel_timeout channel_failed handshake commit probe unknown " +
  "transport_closed session_open session_close disconnect page_hidden page_visible probe_start probe_success probe_failed " +
  "local_close transport_upgrade foreground probe path read foreground_probe_failed path_probe_failed read_probe_failed " +
  "data_channel_closed data_channel_error send_queue_full send_failed send_not_open ice_failed ice_grace_expired " +
  "websocket_closed websocket_error heartbeat_send_failed encrypted_send_failed " +
  "relay p2p new checking connected completed disconnected failed closed connecting open closing " +
  "heartbeat_timeout timeout cancelled offline daemon_replaced bad_frame bad_message backpressure " +
  // Codes the relay and the computer refuse a dial with. A refusal arrives as
  // the hello's `error.code`, so an allowlist that lacks them reports every
  // refused dial as `other` and an export cannot say which one it was.
  "daemon_offline too_many_devices pair_busy pairing_replaced enroll_required bad_token index_unavailable wrong_ws conflict " +
  "aborted app_load_failed bad_link bad_pair_code bad_result forbidden hash_mismatch internal invalid_argument " +
  "invalid_pair_code invalid_pair_ref lost pairing_cancelled reconnecting rejected stale_prompt too_large transcript_unavailable " +
  "unknown_op unknown_outcome workspace_not_found " +
  "rpc_timeout Snapshot PaneRead History AgentTrace AgentTraceSummary AgentTraceDetail GetConfig Ping " +
  "kicked revoked expired denied not_ready closed ws_open_failed wrong_protocol error other"
).split(" "));
// Vite's immutable bundle name identifies the executing PWA, including records
// kept across a refresh onto a newer release. Never persist the full module URL.
const asset = import.meta.url.split("/").at(-1) || "";
const assetPattern = /^index-[A-Za-z0-9_-]{8,32}\.js$/;
function entryAsset(): string | undefined {
  if (assetPattern.test(asset)) return asset;
  const script = globalThis.document?.querySelector?.('script[type="module"][src*="/index-"]')?.getAttribute("src");
  const name = script?.split("/").at(-1);
  return name && assetPattern.test(name) ? name : undefined;
}
const pwaAsset = entryAsset();
let records: ConnectionDiagnostic[] = [];
const counts = new Map<string, DiagnosticCount>();
let loaded = false;

// Project both new records and persisted input onto the same content-free schema.
export function sanitizeConnectionDiagnostic(input: unknown, now: number): ConnectionDiagnostic | null {
  if (!input || typeof input !== "object") return null;
  const source = input as Record<string, unknown>;
  if (typeof source.at !== "number" || !Number.isFinite(source.at) || source.at < now - TTL || source.at > now + 60_000) return null;
  const out: Record<string, unknown> = { at: source.at };
  for (const key of ["event", "reason", "transport", "code", "ice_state", "peer_state", "channel_state", "phase", "previous_phase", "last_read_code", "image_check",
    "effective_type", "selected_local", "selected_remote", "selected_protocol"]) {
    if (typeof source[key] === "string") out[key] = TOKENS.has(source[key]) ? source[key] : "other";
  }
  if (!out.event) return null;
  if (typeof source.pwa_asset === "string" && assetPattern.test(source.pwa_asset)) out.pwa_asset = source.pwa_asset;
  if (typeof source.daemon_build === "string" && /^(dev|v?\d{1,6}\.\d{1,6}\.\d{1,6})$/.test(source.daemon_build)) out.daemon_build = source.daemon_build;
  if (typeof source.route_id === "string" && /^[a-f0-9]{32}$/.test(source.route_id)) out.route_id = source.route_id;
  if (typeof source.relay_route_id === "string" && /^[a-f0-9]{32}$/.test(source.relay_route_id)) out.relay_route_id = source.relay_route_id;
  if (typeof source.sent_route_id === "string" && /^[a-f0-9]{32}$/.test(source.sent_route_id)) out.sent_route_id = source.sent_route_id;
  if (source.sent_transport === "relay" || source.sent_transport === "p2p") out.sent_transport = source.sent_transport;
  for (const key of ["machine_no", "attempt_no"]) {
    const value = source[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 1e15) out[key] = value;
  }
  for (const key of ["buffered_bytes", "ws_code", "pending_rpcs", "pong_wait_ms", "connect_id", "elapsed_ms", "recovery_id", "recovery_elapsed_ms",
    "retry_no", "retry_ms", "network_rtt_ms", "offer_wait_ms", "signal_ms", "channel_ms", "handshake_ms", "commit_probe_ms", "probe_rtt_ms",
    "local_host", "local_srflx", "local_relay", "remote_host", "remote_srflx", "remote_relay", "pair_count", "succeeded_pairs",
    "requests_sent", "requests_received", "responses_received", "ice_rtt_ms", "input_to_write_ms", "scroll_to_write_ms",
    "submit_at", "baseline_ms", "send_text_ms", "echo_ms", "enter_ms", "first_change_ms", "max_read_ms",
    "stored_count", "usable_count", "invalid_count", "other_origin_count", "notification_id", "attachment_count", "echo_reads", "echo_read_errors"]) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) out[key] = Math.round(value);
  }
  for (const key of ["hidden", "ws_clean", "screen_changed", "image_marker_added", "client_scroll", "text_acked", "enter_attempted", "screen_truncated",
    "relay_active", "online", "first_sample", "crossed_background"]) {
    if (typeof source[key] === "boolean") out[key] = source[key];
  }
  return out as ConnectionDiagnostic;
}

const countKey = (row: DiagnosticCount): string => `${row.hour}|${row.event}|${row.code || ""}`;

function sanitizeCount(input: unknown, now: number): DiagnosticCount | null {
  if (!input || typeof input !== "object") return null;
  const source = input as Record<string, unknown>;
  if (typeof source.hour !== "number" || !Number.isFinite(source.hour) || source.hour < now - TTL || source.hour > now + 60_000) return null;
  if (typeof source.event !== "string" || !TOKENS.has(source.event)) return null;
  const count = source.count;
  if (typeof count !== "number" || !Number.isFinite(count) || count < 1) return null;
  const row: DiagnosticCount = { hour: source.hour, event: source.event, count: Math.min(Math.round(count), 1_000_000) };
  if (typeof source.code === "string" && TOKENS.has(source.code)) row.code = source.code;
  return row;
}

function refresh(now: number): void {
  if (!loaded) {
    loaded = true;
    try {
      const raw: unknown = JSON.parse(sessionStorage.getItem(KEY) || "[]");
      // Earlier builds stored the bare record array; both shapes load.
      const stored: { records?: unknown; counts?: unknown } = Array.isArray(raw)
        ? { records: raw }
        : raw && typeof raw === "object" ? raw as { records?: unknown; counts?: unknown } : {};
      if (Array.isArray(stored.records)) records = stored.records.slice(-LIMIT).map((item) => sanitizeConnectionDiagnostic(item, now)).filter((item): item is ConnectionDiagnostic => item !== null);
      if (Array.isArray(stored.counts)) for (const item of stored.counts) {
        const row = sanitizeCount(item, now);
        if (row) counts.set(countKey(row), row);
      }
    } catch { /* Memory-only diagnostics when storage is unavailable. */ }
  }
  records = records.filter((record) => record.at >= now - TTL).slice(-LIMIT);
  for (const [key, row] of counts) if (row.hour < now - TTL) counts.delete(key);
}

export function connectionDiagnostics(): ConnectionDiagnostic[] {
  refresh(Date.now());
  return records.map((record) => ({ ...record }));
}

const machines = new Map<string, number>();

export function diagnosticMachine(daemonId: string): number | undefined {
  if (!daemonId) return;
  if (!machines.has(daemonId)) {
    refresh(Date.now());
    const used = new Set([...machines.values(), ...records.map(record => record.machine_no)]);
    let next = 1;
    while (used.has(next)) next++;
    machines.set(daemonId, next);
  }
  return machines.get(daemonId);
}

function networkHint() {
  try {
    const browser = globalThis.navigator as Navigator & { connection?: { effectiveType?: string; rtt?: number } };
    return { online: browser?.onLine, effective_type: browser?.connection?.effectiveType, network_rtt_ms: browser?.connection?.rtt };
  } catch { return {}; }
}

function tally(record: ConnectionDiagnostic, now: number): void {
  const row: DiagnosticCount = { hour: Math.floor(now / BUCKET_MS) * BUCKET_MS, event: record.event, count: 1 };
  if (record.code) row.code = record.code;
  const existing = counts.get(countKey(row));
  if (existing) existing.count++;
  else counts.set(countKey(row), row);
}

export function diagnosticCounts(): DiagnosticCount[] {
  refresh(Date.now());
  return [...counts.values()].sort((a, b) => a.hour - b.hour || a.event.localeCompare(b.event)).map((row) => ({ ...row }));
}

export function recordConnectionDiagnostic(input: Omit<ConnectionDiagnostic, "at">): void {
  const now = Date.now();
  refresh(now);
  const hint = ["direct_start", "disconnect", "network_lifecycle", "recovery_start"].includes(input.event) ? networkHint() : undefined;
  const record = sanitizeConnectionDiagnostic({ ...input, ...hint, pwa_asset: pwaAsset, at: now }, now);
  if (!record) return;
  records.push(record);
  records = records.slice(-LIMIT);
  tally(record, now);
  try { sessionStorage.setItem(KEY, JSON.stringify({ records, counts: [...counts.values()] })); } catch { /* Best effort; never affect connection recovery. */ }
}
