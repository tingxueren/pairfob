import { expect, spyOn, test } from "bun:test";
import { connectionDiagnostics } from "../../../lib/protocol/connection-diagnostics";
import { ProtocolError } from "../../../lib/protocol/errors";
import { guardedSubmit } from "./guarded-submit";

const baseline = { text: "private screen › ", hash: "a".repeat(64) };
const message = "private draft\n\n/private/attachment-example.png";
const changed = "b".repeat(64);

function attempt() {
  const calls: string[] = [];
  const session: Parameters<typeof guardedSubmit>[0] = {
    paneRead: async () => calls.length ? { text: message, hash: changed } : baseline,
    sendText: async () => { calls.push("text"); },
    sendKeys: async () => { calls.push("enter"); },
  };
  const run = (active = () => true) => guardedSubmit(session, "private-pane", message, active,
    () => () => { calls.push("restore"); }, () => { calls.push("submitted"); }, 1);
  return { calls, session, run };
}

test("a lost relay acknowledgement after upgrade preserves the sent route separately from the current path", async () => {
  const { session, run, calls } = attempt();
  session.diagnosticContext = () => ({ route_id: "22".repeat(16), transport: "p2p" });
  session.sendText = async (_pane, _text, trace) => {
    calls.push("text");
    trace?.({ route_id: "11".repeat(16), transport: "relay" });
    throw new ProtocolError("unknown_outcome");
  };
  await expect(run()).rejects.toMatchObject({ code: "unknown_outcome" });
  expect(calls).toEqual(["text", "submitted"]);
  expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "guided_failed", sent_transport: "relay", sent_route_id: "11".repeat(16),
    transport: "p2p", route_id: "22".repeat(16), enter_attempted: false });
});

test("a newly collapsed image outside a verified Codex submit is not permission to press Enter", async () => {
  const { calls, session, run } = attempt();
  const now = Date.now();
  const clock = spyOn(Date, "now").mockReturnValue(now);
  try {
    session.paneRead = async () => {
      if (!calls.length) return baseline;
      clock.mockReturnValue(now + 31_000);
      return { text: "› private draft\n\n[Image #1]", hash: changed };
    };
    expect(await run()).toBe("stalled");
    expect(calls).toEqual(["text", "submitted"]);
    const record = connectionDiagnostics().at(-1);
    expect(record).toMatchObject({ event: "guided_stalled", phase: "verify_echo", reason: "unverified_echo",
      echo_reads: 1, echo_read_errors: 0, attachment_count: 1, screen_changed: true, image_marker_added: true });
    expect(JSON.stringify(record)).not.toMatch(/private|example\.png|Image #1|a{64}|b{64}/);
  } finally { clock.mockRestore(); }
});

test("a marker already on the baseline does not count as a newly displayed image", async () => {
  const { calls, session, run } = attempt();
  const now = Date.now();
  const clock = spyOn(Date, "now").mockReturnValue(now);
  try {
    session.paneRead = async () => {
      if (calls.length) clock.mockReturnValue(now + 31_000);
      return { ...baseline, text: "[Image #1]\n› " };
    };
    expect(await run()).toBe("stalled");
    expect(calls).toEqual(["text", "submitted"]);
    expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "guided_stalled", reason: "unchanged_screen",
      screen_changed: false, image_marker_added: false });
  } finally { clock.mockRestore(); }
});

test("a read timeout and a successful retry produce just one terminal record", async () => {
  const { calls, session, run } = attempt();
  const before = connectionDiagnostics().length;
  const read = session.paneRead;
  let failed = false;
  session.paneRead = async (...args) => {
    if (calls.length && !failed) {
      failed = true;
      throw new ProtocolError("timeout", "private error");
    }
    return read(...args);
  };
  expect(await run()).toBe("sent");
  expect(calls).toEqual(["text", "submitted", "enter"]);
  const records = connectionDiagnostics().slice(before);
  expect(records.map(record => record.event)).toEqual(["guided_start", "guided_text_acked", "guided_sent"]);
  expect(new Set(records.map(record => record.submit_at)).size).toBe(1);
  expect(records.at(-1)).toMatchObject({
    event: "guided_sent", phase: "SendKeys", reason: "matched", echo_reads: 2, echo_read_errors: 1,
    screen_changed: true, image_marker_added: false, last_read_code: "timeout", enter_attempted: true, text_acked: true,
  });
  expect(JSON.stringify(records)).not.toContain("private");
});

test("cancellation before writing and loss of ownership after writing are distinguishable", async () => {
  const { calls, run } = attempt();
  expect(await run(() => false)).toBe("cancelled");
  expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "guided_cancelled", phase: "baseline", reason: "inactive" });
  expect(await run(() => !calls.length)).toBe("stalled");
  expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "guided_stalled", phase: "verify_echo", reason: "inactive" });
  expect(calls).toEqual(["text", "submitted"]);
});

test("unknown text delivery and rejected Enter preserve the original error without replay", async () => {
  for (const phase of ["SendText", "SendKeys"]) {
    const { calls, session, run } = attempt();
    const code = phase === "SendText" ? "unknown_outcome" : "stale_prompt";
    const failure = new ProtocolError(code, "private error");
    if (phase === "SendText") session.sendText = async () => { calls.push("text"); throw failure; };
    else session.sendKeys = async () => { calls.push("enter"); throw failure; };
    await expect(run()).rejects.toBe(failure);
    expect(calls).toEqual(phase === "SendText" ? ["text", "submitted"] : ["text", "submitted", "enter"]);
    const record = connectionDiagnostics().at(-1);
    expect(record).toMatchObject({ event: "guided_failed", phase, code });
    expect(JSON.stringify(record)).not.toContain("private");
  }
});

test("bad screen and permanent read failure are not reported as missing echo", async () => {
  const { calls, session, run } = attempt();
  session.paneRead = async () => calls.length ? { text: "private" } : baseline;
  expect(await run()).toBe("stalled");
  expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "guided_stalled", reason: "invalid_screen" });
  calls.length = 0;
  session.paneRead = async () => {
    if (!calls.length) return baseline;
    throw new ProtocolError("private-code", "private message");
  };
  await expect(run()).rejects.toThrow("private message");
  expect(connectionDiagnostics().at(-1)).toMatchObject({ event: "guided_failed", reason: "read_failed", code: "other", echo_read_errors: 1 });
  expect(calls).toEqual(["text", "submitted"]);
});
