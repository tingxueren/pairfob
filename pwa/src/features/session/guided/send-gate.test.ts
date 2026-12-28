import { afterEach, describe, expect, test } from "bun:test";
import type { SendAttachmentsState } from "../attachments/attachments-send";
const { selectPane } = await import("../session-store");
const { attachmentMessage, cancelSendWait, dismissSendIssue, requestSend, resetSendGate, sendGateSnapshot } = await import("./send-gate");

const state = (patch: Partial<SendAttachmentsState>): SendAttachmentsState => ({
  readyPaths: [], pending: 0, pendingPercent: 100, blocked: 0, blockedNames: [], waitingConnection: false, total: 0, ...patch,
});

afterEach(() => {
  resetSendGate();
  selectPane("");
});

const changeConnection = (await import("../../../../test-support/compose-connection")).withConnectedCompose();

describe("attachment message", () => {
  test("draft, a blank line, then one path per line in tray order", () => {
    expect(attachmentMessage("compare these", ["/w/a.png", "/w/b.png"])).toBe("compare these\n\n/w/a.png\n/w/b.png");
  });

  test("attachments alone are a message; no paths leaves the draft untouched", () => {
    expect(attachmentMessage("", ["/w/a.png"])).toBe("/w/a.png");
    expect(attachmentMessage("  \n", ["/w/a.png"])).toBe("/w/a.png");
    expect(attachmentMessage("line one\n", [])).toBe("line one\n");
    expect(attachmentMessage("trailing  \n\n", ["/w/a.png"])).toBe("trailing\n\n/w/a.png");
  });
});

describe("send gate", () => {
  test("a pending upload cannot authorise a new agent on the same terminal", async () => {
    const { connectSendAttachments } = await import("./send-gate");
    const { applySnapshot, resetDashboard } = await import("../../dashboard/catalog-store");
    const replace = (instance: string) => applySnapshot({ panes: [{ pane_id: "shared", workspace_id: "w",
      terminal_id: "term", agent: "codex", agent_instance_id: instance }] });
    let ready!: () => void;
    let sends = 0;
    selectPane("shared");
    replace("first");
    connectSendAttachments({
      state: () => state({ readyPaths: ["ready"] }), subscribe: changed => { ready = changed; return () => {}; },
      acceptPaste: () => false, markSent: () => {}, retryBlocked: () => {}, dropBlocked: () => {},
    });
    await requestSend(() => { sends++; }, state({ pending: 1 }));
    replace("second");
    ready();
    expect(sends).toBe(0);
    resetDashboard();
  });
  test("dropping a blocked file cannot retarget a message to a replacement session with the same pane id", async () => {
    const { connectSendAttachments, sendWithoutBlocked } = await import("./send-gate");
    const { attachLiveSession, liveSession } = await import("../../computers/catalog-store");
    const original = liveSession()!;
    const replacement = { ...original };
    let sends = 0;
    selectPane("shared");
    connectSendAttachments({
      state: () => state({}), subscribe: () => () => {}, acceptPaste: () => false,
      markSent: () => {}, retryBlocked: () => {}, dropBlocked: () => attachLiveSession(replacement),
    });
    await requestSend(() => { sends++; }, state({ blocked: 1 }));
    await sendWithoutBlocked();
    expect(liveSession()).toBe(replacement);
    expect(sends).toBe(0);
  });

  test("a lost connection cancels both the upload wait and the blocked-file choice", async () => {
    const { connectSendAttachments, sendWithoutBlocked } = await import("./send-gate");
    let ready: (() => void) | null = null;
    let sends = 0, drops = 0;
    const run = () => { sends++; };
    connectSendAttachments({
      state: () => state({ readyPaths: ["/w/ready"] }),
      subscribe: listener => { ready = listener; return () => { ready = null; }; },
      markSent: () => {}, retryBlocked: () => {}, dropBlocked: () => { drops++; }, acceptPaste: () => false,
    });
    selectPane("shared");
    await requestSend(run, state({ pending: 1 }));
    expect(sendGateSnapshot().waiting).toBe(true);
    const late = ready as (() => void) | null;
    expect(late).not.toBeNull();
    changeConnection("verifying");
    expect(sendGateSnapshot().waiting).toBe(false);
    await requestSend(run);
    changeConnection("connected");
    late!();
    expect(sends).toBe(0);
    await requestSend(run, state({ blocked: 1 }));
    expect(sendGateSnapshot().issue).toBe(true);
    changeConnection("disconnected");
    changeConnection("connected");
    await sendWithoutBlocked();
    expect([sends, drops]).toEqual([0, 0]);
    await requestSend(run);
    expect(sends).toBe(1);
  });
  test("ready attachments send immediately with their paths", async () => {
    const runs: string[][] = [];
    await requestSend((paths) => { runs.push([...paths]); }, state({ readyPaths: ["/w/a.png"], total: 1 }));
    expect(runs).toEqual([["/w/a.png"]]);
    expect(sendGateSnapshot()).toEqual({ waiting: false, issue: false });
  });

  test("running uploads wait instead of sending; cancelling drops the pending send", () => {
    const runs: string[][] = [];
    selectPane("p1");
    requestSend((paths) => { runs.push([...paths]); }, state({ pending: 1, pendingPercent: 40, total: 1 }));
    expect(runs).toEqual([]);
    expect(sendGateSnapshot().waiting).toBeTrue();
    cancelSendWait();
    expect(sendGateSnapshot().waiting).toBeFalse();
    expect(runs).toEqual([]);
  });

  test("blocked items ask first and never send silently", () => {
    const runs: string[][] = [];
    requestSend((paths) => { runs.push([...paths]); }, state({ blocked: 1, blockedNames: ["trace.log"], total: 1 }));
    expect(sendGateSnapshot().issue).toBeTrue();
    expect(runs).toEqual([]);
    dismissSendIssue();
    expect(sendGateSnapshot().issue).toBeFalse();
    expect(runs).toEqual([]);
  });
});
