import { describe, expect, test } from "bun:test";
import type { DashboardAgentCard } from "../../../lib/dashboard";
import { attentionForComputer, matchesAttention, summaryForComputer, type AttentionSource } from "./computer-attention";

const row: DashboardAgentCard = {
  agent: "codex", hasAgent: true, status: "blocked", agentInstanceId: "one", paneId: "p",
  workspaceId: "w", workspaceLabel: "project", terminalId: "t1", tabId: "tab",
  cwd: "/work/project", stateChangeSeq: 3, paneLabel: "Review",
};
function computer(agents: DashboardAgentCard[] = [row], overrides: Partial<AttentionSource> = {}, showRemote = true) {
  return attentionForComputer({
    daemonId: "A", name: "Studio", current: true, credentialKey: "pair-A", sessionKey: "work", verifiedAt: 20,
    agents, ...overrides,
  }, { showRemote });
}

describe("attention across computers", () => {
  test("the compact counts follow the sheet without constructing titles, hints or proof", () => {
    const source: AttentionSource = {
      daemonId: "A", name: "Studio", current: true, credentialKey: "pair-A", sessionKey: "work", verifiedAt: 20,
      agents: [
        row, { ...row, paneId: "else", status: "done" }, { ...row, paneId: "pending", launchPending: true },
        { ...row, paneId: "plain", hasAgent: false }, { ...row, paneId: "dup" }, { ...row, paneId: "dup" },
        { ...row, paneId: "remote", workspaceId: "machine:other:space:w", terminalId: "other/term" },
      ],
    };
    for (const verifiedAt of [0, 20]) for (const showRemote of [true, false]) {
      const { targets, ...expected } = attentionForComputer({ ...source, verifiedAt }, { showRemote });
      const agents = source.agents.map(agent => ({
        ...agent, get paneLabel(): string { throw new Error("summary read title"); },
        get agentInstanceId(): string { throw new Error("summary read proof"); },
      }));
      const summary = summaryForComputer({ ...source, verifiedAt, agents }, { showRemote });
      expect(summary).toEqual(expected);
      expect(summary.waiting + summary.finished).toBe(targets.length);
      expect(summary).not.toHaveProperty("targets");
    }
  });

  test("unvisited computers stay unknown and an unverified projection exposes no targets", () => {
    expect(computer([row], { verifiedAt: 0 }).targets).toEqual([]);
    const pending = computer([row], { current: false });
    expect(matchesAttention(pending, pending.targets[0], pending)).toBeFalse();
    expect(matchesAttention(pending, pending.targets[0], undefined)).toBeFalse();
    expect(matchesAttention(pending, pending.targets[0], computer())).toBeTrue();
  });

  test("waiting comes before unread, filtered terminals, launching rows and duplicate ids are excluded", () => {
    const source = [
      { ...row, paneId: "done", status: "done" as const },
      { ...row, paneId: "plain", hasAgent: false },
      { ...row, paneId: "start", launchPending: true },
      { ...row, paneId: "nested", workspaceId: "machine:other:space:w", terminalId: "other/term" },
      { ...row, paneId: "duplicate" }, { ...row, paneId: "duplicate" }, row,
    ];
    const filtered = computer(source, {}, false);
    expect(filtered.targets.map(t => t.paneId)).toEqual(["p", "done"]);
    expect(filtered.waiting).toBe(1);
    expect(filtered.finished).toBe(1);
    expect(computer(source).waiting).toBe(2);
    expect(JSON.stringify(filtered.targets)).not.toContain("/work/project");
  });

  test("a ticket cannot move between machines, device pairings, runtime sessions, occupants or requests", () => {
    const seen = computer([row], { current: false });
    const openable = (fresh: ReturnType<typeof computer>) => matchesAttention(seen, seen.targets[0], fresh);
    for (const change of [{ daemonId: "B" }, { credentialKey: "repaired" }, { sessionKey: "other" }, { verifiedAt: 0 }]) {
      expect(openable(computer([row], change))).toBeFalse();
    }
    const changes: Partial<DashboardAgentCard>[] = [
      { agentInstanceId: "two" }, { terminalId: "t2" }, { paneId: "another" }, { tabId: "tab2" }, { workspaceId: "w2" },
      { status: "done" }, { status: "idle" }, { stateChangeSeq: 4 }, { runtimeSession: "new" }, { hasAgent: false },
    ];
    for (const change of changes) expect(openable(computer([{ ...row, ...change }]))).toBeFalse();
    expect(openable(computer([]))).toBeFalse();
    expect(openable(computer([{ ...row, revision: 90 }]))).toBeTrue();
  });

  test("completion id and terminal-only evidence cannot silently switch to a different task", () => {
    const done = { ...row, agentInstanceId: undefined, status: "done" as const, completionId: "turn-one" };
    const seen = computer([done], { current: false });
    for (const change of [{ completionId: "turn-two" }, { paneLabel: "New work" }, { terminalId: "" }]) {
      expect(matchesAttention(seen, seen.targets[0], computer([{ ...done, ...change }]))).toBeFalse();
    }
    const unbound = computer([{ ...row, terminalId: undefined }]);
    expect(unbound.targets).toHaveLength(0);
    expect(unbound.waiting).toBe(0);
    expect(unbound.unverified).toBe(1);
    const privateRow = computer([{ ...row, paneLabel: "tool --private value", workspaceLabel: "/internal/demo" }]);
    expect(privateRow.targets[0]).toMatchObject({ title: "codex", place: "demo" });
  });
});
