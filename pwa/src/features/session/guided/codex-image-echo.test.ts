import { expect, test } from "bun:test";
import { connectionDiagnostics } from "../../../lib/protocol/connection-diagnostics";
import { ProtocolError } from "../../../lib/protocol/errors";
import { codexImageEcho } from "./codex-image-echo";
import { guardedSubmit } from "./guarded-submit";

const body = "看看模拟截图";
const before = "fixture\n› Ask Codex\n\n  GPT-6.3 · fixture";
const prompt = `› ${body}\n\n  [Image #1]`;
const after = `fixture\n${prompt}\n\n  GPT-6.3 Astra · routing group · fixture`;
const baseline = { text: before, hash: "a".repeat(64) };
const folded = { text: after, hash: "b".repeat(64) };

test("only the literal new Codex input block is a candidate, with all images in order", () => {
  expect(codexImageEcho(body, 1, before, after).prompt).toBe(prompt);
  const pair = `${prompt}\n  [Image #2]`;
  expect(codexImageEcho(body, 2, before, pair).prompt).toBe(pair);
  for (const invalid of [
    "[Image #1]", after.replace("› ", ""), after.replace(body, body.slice(1)), after.replace(body, `${body} changed`),
    after.replace("#1", "#2"), pair, `${after}\n› `, `${prompt}\n  Approve?`, `${prompt}\n  Extra input`,
  ]) expect(codexImageEcho(body, 1, before, invalid).prompt).toBe("");
  expect(codexImageEcho(body, 1, `› ${body}`, after).prompt).toBe("");
  expect(codexImageEcho(body, 1, "› [Image #1]", after).prompt).toBe("");
  expect(codexImageEcho(body, 1, "no input", after).prompt).toBe("");
  for (const unsafe of ["", "yes", "/exit", "[Image #1]", "line\nnext"]) {
    expect(codexImageEcho(unsafe, 1, before, after.replace(body, unsafe)).prompt).toBe("");
  }
});

test("unstable renders and read errors reset confirmation; Enter is bound to the final literal and signature", async () => {
  const screens = [baseline, { ...folded, hash: "c".repeat(64) }, folded, new ProtocolError("timeout"), folded, folded];
  const calls: string[] = [];
  const message = `${body}\n\n/private/example.png`;
  const outcome = await guardedSubmit({
    paneRead: async () => {
      const next = screens.shift();
      if (next instanceof Error) throw next;
      if (!next) throw new Error("unexpected read");
      return next;
    },
    sendText: async (_, text) => { calls.push(text); },
    sendKeys: async (_, keys, guard) => {
      expect(screens).toHaveLength(0);
      expect(guard).toEqual({ intent: "submit", expected_prompt: prompt, expected_signature: folded.hash });
      calls.push(...keys);
    },
  }, "private-pane", message, () => true, () => () => {}, () => {}, 1, { body, isCodex: () => true });
  expect(outcome).toBe("sent");
  expect(calls).toEqual([message, "enter"]);
  const evidence = connectionDiagnostics().at(-1);
  expect(evidence).toMatchObject({ event: "guided_sent", reason: "image_matched", echo_reads: 5,
    echo_read_errors: 1, last_read_code: "timeout", image_marker_added: true, enter_attempted: true });
  for (const key of ["baseline_ms", "send_text_ms", "first_change_ms", "echo_ms", "enter_ms", "max_read_ms"] as const) {
    expect(evidence?.[key]).toBeGreaterThanOrEqual(0);
  }
  expect(JSON.stringify(evidence)).not.toMatch(/private|模拟|example.png|Image #|fixture|b{64}/);
});

test("a changed agent during confirmation never receives Enter", async () => {
  let reads = 0;
  const result = await guardedSubmit({
    paneRead: async () => ++reads === 1 ? baseline : folded,
    sendText: async () => {},
    sendKeys: async () => { throw new Error("unexpected Enter"); },
  }, "pane", `${body}\n\n/private/example.png`, () => true, () => () => {}, () => {}, 1, { body, isCodex: () => reads < 3 });
  expect(result).toBe("stalled");
  expect(connectionDiagnostics().at(-1)).toMatchObject({ reason: "inactive", enter_attempted: false });
});
