import { describe, expect, test } from "bun:test";

import type { SessionEvent } from "../../../lib/protocol/client";
import { connectionDiagnostics } from "../../../lib/protocol/connection-diagnostics";
import { ProtocolError } from "../../../lib/protocol/errors";
import { GUIDED_SCROLL_IDLE_MS, GuidedScrollController, type GuidedScrollTarget } from "./guided-scroll";

function terminalId(paneId: string): string {
  return `term_${paneId.padEnd(32, "0")}`;
}

test("a delayed scroll bridge cannot write after the owner changes", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const controller = new GuidedScrollController();
  let current = true;
  const scroll = controller.scroll({ ...target(calls), current: () => current }, "up", 1);
  current = false;
  expect(await scroll).toBeFalse();
  expect(calls.map(call => call.op)).toEqual(["open", "close"]);
});

function target(calls: Array<Record<string, unknown>>, paneId = "p1"): GuidedScrollTarget {
  return {
    paneId,
    cols: 80,
    rows: 24,
    session: {
      terminalOpen: async (pane, cols, rows, takeover) => {
        calls.push({ op: "open", pane, cols, rows, takeover });
        return { operationId: "op_open", terminalId: terminalId(pane), paneId: pane, cols, rows, encoding: "ansi" };
      },
      terminalScroll: async (terminalId, sequence, direction, lines, source) => {
        calls.push({ op: "scroll", terminalId, sequence, direction, lines, source });
      },
      terminalClose: async (terminalId) => {
        calls.push({ op: "close", terminalId });
      },
    },
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("guided terminal wheel bridge", () => {
  test("rapid machine switches do not suppress another session's scroll failure", async () => {
    const controller = new GuidedScrollController();
    const before = connectionDiagnostics().length;
    for (const machine_no of [1, 2]) {
      const request = target([]);
      request.session.diagnosticContext = () => ({ machine_no });
      request.session.terminalOpen = async () => { throw new ProtocolError("unsupported"); };
      await expect(controller.scroll(request, "up", 1)).rejects.toMatchObject({ code: "unsupported" });
    }
    expect(connectionDiagnostics().slice(before).map(row => row.machine_no)).toEqual([1, 2]);
  });

  test("diagnoses open versus scroll refusal without one log per wheel tick or target data", async () => {
    const controller = new GuidedScrollController();
    const request = target([], "private-pane");
    request.clientScroll = true;
    const before = connectionDiagnostics().length;
    const failure = new ProtocolError("unsupported", "private error");
    request.session.terminalScroll = async () => { throw failure; };
    await expect(controller.scroll(request, "up", 1)).rejects.toBe(failure);
    await expect(controller.scroll(request, "down", 3)).rejects.toBe(failure);
    request.session.terminalOpen = async () => { throw failure; };
    await expect(controller.scroll(request, "up", 3)).rejects.toBe(failure);
    const records = connectionDiagnostics().slice(before);
    expect(records).toEqual(["TerminalScroll", "TerminalOpen"].map(phase => expect.objectContaining({
      event: "guided_scroll_failed", code: "unsupported", client_scroll: true, phase,
    })));
    expect(JSON.stringify(records)).not.toContain("private");
  });

  test("calls browser timers with the global receiver", async () => {
    const calls: Array<Record<string, unknown>> = [];
    let scheduled: (() => void) | null = null;
    let cancelled = false;
    const schedule = function (this: typeof globalThis, callback: () => void, _delay: number) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      scheduled = callback;
      return 1 as ReturnType<typeof setTimeout>;
    };
    const cancel = function (this: typeof globalThis, _timer: ReturnType<typeof setTimeout>) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      cancelled = true;
    };
    const controller = new GuidedScrollController(schedule, cancel);

    expect(await controller.scroll(target(calls), "up", 3)).toBeTrue();
    expect(scheduled).not.toBeNull();
    controller.dispose();
    await flush();

    expect(cancelled).toBeTrue();
    expect(calls).toContainEqual({ op: "close", terminalId: terminalId("p1") });
  });

  test("uses one real terminal controller and strict wheel sequences for a burst", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const controller = new GuidedScrollController((callback, delay) => {
      timers.push({ callback, delay });
      return timers.length as ReturnType<typeof setTimeout>;
    }, () => undefined);
    const request = target(calls);

    expect(await controller.scroll(request, "up", 3)).toBeTrue();
    expect(await controller.scroll(request, "down", 4)).toBeTrue();
    expect(calls).toEqual([
      { op: "open", pane: "p1", cols: 80, rows: 24, takeover: false },
      { op: "scroll", terminalId: terminalId("p1"), sequence: 1, direction: "up", lines: 3, source: "wheel" },
      { op: "scroll", terminalId: terminalId("p1"), sequence: 2, direction: "down", lines: 4, source: "wheel" },
    ]);
    expect(timers.at(-1)?.delay).toBe(GUIDED_SCROLL_IDLE_MS);
    timers.at(-1)?.callback();
    await flush();
    expect(calls.at(-1)).toEqual({ op: "close", terminalId: terminalId("p1") });
  });

  test("drops matching frames and reopens after the bridge closes", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const controller = new GuidedScrollController(() => 1 as ReturnType<typeof setTimeout>, () => undefined);
    const request = target(calls);
    await controller.scroll(request, "up", 3);
    const openTerminalId = terminalId("p1");

    expect(controller.handleEvent({ type: "terminal_frame", terminalId: openTerminalId } as SessionEvent)).toBeTrue();
    expect(controller.handleEvent({ type: "terminal_frame", terminalId: "term_other" } as SessionEvent)).toBeFalse();
    expect(controller.handleEvent({ type: "terminal_closed", terminalId: openTerminalId } as SessionEvent)).toBeTrue();
    await controller.scroll(request, "down", 3);
    expect(calls.filter((call) => call.op === "open")).toHaveLength(2);
  });

  test("a pane switch releases the old controller without replaying its scroll", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const controller = new GuidedScrollController(() => 1 as ReturnType<typeof setTimeout>, () => undefined);
    await controller.scroll(target(calls, "p1"), "up", 3);
    await controller.scroll(target(calls, "p2"), "down", 3);
    await flush();

    expect(calls.filter((call) => call.op === "scroll")).toEqual([
      { op: "scroll", terminalId: terminalId("p1"), sequence: 1, direction: "up", lines: 3, source: "wheel" },
      { op: "scroll", terminalId: terminalId("p2"), sequence: 1, direction: "down", lines: 3, source: "wheel" },
    ]);
    expect(calls).toContainEqual({ op: "close", terminalId: terminalId("p1") });
  });
});
