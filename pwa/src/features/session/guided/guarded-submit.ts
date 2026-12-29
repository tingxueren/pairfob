import { guardedReply, validHash } from "../../../lib/guarded";
import type { LiveSession } from "../../../lib/protocol/client";
import { recordConnectionDiagnostic } from "../../../lib/protocol/connection-diagnostics";
import { ProtocolError } from "../../../lib/protocol/errors";
import type { DeliveryTrace } from "../../../lib/protocol/session-mutation";
import { codexImageEcho } from "./codex-image-echo";

// Must match the daemon's guarded Enter read. Herdr protocol 19 interprets
// lines=0 as a zero-row snapshot, so an explicit positive window is required.
const GUARDED_PANE_READ_LINES = 80;

const RETRYABLE_GUARDED_READ = new Set(["backpressure", "daemon_replaced", "disconnected", "reconnecting", "timeout", "unbound"]);

export async function guardedSubmit(
  session: Pick<LiveSession, "paneRead" | "sendText" | "sendKeys" | "diagnosticContext">,
  paneId: string,
  text: string,
  isActive: () => boolean,
  reserveDraft: () => () => void,
  submitted: () => void,
  attachmentCount: number,
  images?: { body: string; isCodex: () => boolean },
): Promise<"sent" | "stalled" | "cancelled"> {
  const started = performance.now();
  const submitAt = Date.now();
  let baselineMs: number | undefined;
  let textStarted: number | undefined;
  let textAck: number | undefined;
  let firstChangeMs: number | undefined;
  let enterStarted: number | undefined;
  let longestReadMs = 0;
  let truncated = false;
  let waitingLogged = false;
  let imageCheck: string | undefined = images ? "image_pending" : undefined;
  let rendered = false;
  let phase = "baseline";
  let reason: string | undefined;
  let baselineHash: string | undefined;
  let baselineMarkers = 0;
  let markerAdded = false;
  let changed = false;
  let reads = 0;
  let readErrors = 0;
  let readCode: string | undefined;
  let sent: Parameters<DeliveryTrace>[0] | undefined;
  const noteSent: DeliveryTrace = route => { sent = route; };
  const record = (event: string, code?: string) => recordConnectionDiagnostic({
    ...session.diagnosticContext?.(),
    sent_route_id: sent?.route_id, sent_transport: sent?.transport,
    event, phase, reason, code, elapsed_ms: performance.now() - started,
    submit_at: submitAt, hidden: globalThis.document?.hidden, baseline_ms: baselineMs,
    send_text_ms: textStarted === undefined ? undefined : (textAck ?? performance.now()) - textStarted,
    text_acked: textAck !== undefined, first_change_ms: firstChangeMs, max_read_ms: longestReadMs,
    echo_ms: textAck === undefined ? undefined : (enterStarted ?? performance.now()) - textAck,
    enter_attempted: enterStarted !== undefined, enter_ms: enterStarted === undefined ? undefined : performance.now() - enterStarted,
    last_read_code: readCode, image_check: imageCheck, screen_truncated: truncated,
    attachment_count: attachmentCount, echo_reads: reads, echo_read_errors: readErrors,
    screen_changed: changed, image_marker_added: attachmentCount ? markerAdded : undefined,
  });
  record("guided_start");
  const request = guardedReply({
    text,
    isActive: () => {
      const active = isActive() && (!images || images.isCodex());
      if (!active) reason = "inactive";
      return active;
    },
    sendText: async (value) => {
      phase = "SendText";
      const restore = reserveDraft();
      try {
        if (!isActive() || (images && !images.isCodex())) throw new ProtocolError("conflict");
        textStarted = performance.now();
        await session.sendText(paneId, value, noteSent);
        textAck = performance.now();
      } catch (error) {
        // Text with a lost acknowledgement may already be in the PTY. Never
        // offer it as unsent or follow it with Enter after a reconnect.
        if (error instanceof ProtocolError && error.code === "unknown_outcome") submitted();
        else restore();
        throw error;
      }
      phase = "verify_echo";
      submitted();
      record("guided_text_acked");
    },
    // Matching the daemon's bounds makes this hash a proof of the exact screen
    // it will check immediately before sending Enter.
    read: async () => {
      if (phase === "verify_echo") {
        if (!waitingLogged && textAck !== undefined && performance.now() - textAck >= 5000) {
          waitingLogged = true;
          record("guided_waiting");
        }
        reads++;
      }
      rendered = false;
      const reading = performance.now();
      let screen;
      try {
        screen = await session.paneRead(paneId, GUARDED_PANE_READ_LINES, "text");
      } finally {
        const duration = performance.now() - reading;
        if (phase === "baseline") baselineMs = duration;
        else longestReadMs = Math.max(longestReadMs, duration);
      }
      truncated ||= screen.truncated === true;
      const markers = attachmentCount ? screen.text.match(/\[Image #\d+\]/g)?.length ?? 0 : 0;
      if (!validHash(screen.hash)) reason = "invalid_screen";
      else if (phase === "baseline") {
        baselineHash = screen.hash;
        baselineMarkers = markers;
      } else {
        changed ||= screen.hash !== baselineHash;
        if (changed && textAck !== undefined) firstChangeMs ??= performance.now() - textAck;
        markerAdded ||= markers > baselineMarkers;
        reason = changed ? "unverified_echo" : "unchanged_screen";
      }
      return screen;
    },
    renderedPrompt: images ? (before, after) => {
      const result = codexImageEcho(images.body, attachmentCount, before, after);
      imageCheck = result.reason;
      rendered = Boolean(result.prompt);
      return result.prompt;
    } : undefined,
    retryRead: (error) => {
      readErrors++;
      reason = "read_failed";
      readCode = error instanceof ProtocolError ? error.code : "unknown";
      return error instanceof ProtocolError && RETRYABLE_GUARDED_READ.has(error.code);
    },
    sendEnter: async ({ expectedPrompt: prompt, expectedSignature }) => {
      phase = "SendKeys";
      reason = rendered ? "image_matched" : "matched";
      enterStarted = performance.now();
      sent = undefined;
      await session.sendKeys(paneId, ["enter"], {
        intent: "submit",
        expected_prompt: prompt,
        expected_signature: expectedSignature,
      }, noteSent);
    },
  });
  try {
    const outcome = await request;
    record(`guided_${outcome}`, reason === "read_failed" ? readCode : undefined);
    return outcome;
  } catch (error) {
    record("guided_failed", error instanceof ProtocolError ? error.code : "unknown");
    throw error;
  }
}
