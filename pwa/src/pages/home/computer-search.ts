import { agentMeta, agentStatusLabel, agentTitle, terminalMeta } from "../../lib/dashboard";
import { visibleListAgents } from "../../lib/list-policy";
import { paneHints } from "../../lib/pane-hints";
import { summaryForComputer, type AttentionSource } from "../../features/dashboard/model/computer-attention";
import { listPolicy } from "../../features/settings/preferences-store";
import type { PaletteSession } from "../../features/command-palette";
import { followComputerResult, readComputers } from "./computer-attention";

function searchComputer(source: AttentionSource, policy: ReturnType<typeof listPolicy>) {
  const computer = summaryForComputer(source, policy);
  const agents = visibleListAgents(source.agents, policy);
  const hints = paneHints(agents);
  const counts = new Map<string, number>();
  for (const agent of agents) counts.set(agent.paneId, (counts.get(agent.paneId) ?? 0) + 1);
  const sessions: PaletteSession[] = computer.verifiedAt ? agents.filter(agent => !agent.launchPending && counts.get(agent.paneId) === 1).map(agent => {
    const title = agentTitle(agent, "flat");
    const proof = agent.terminalId?.trim() && agent.workspaceId ? JSON.stringify([
      agent.workspaceId, agent.tabId ?? null, agent.terminalId, agent.runtimeSession ?? null,
      agent.agent, agent.agentInstanceId ?? null, agent.agentInstanceId ? null : title,
    ]) : null;
    return {
      type: "session",
      key: `computer:${JSON.stringify([source.daemonId, agent.paneId])}`,
      paneId: agent.paneId,
      kind: agent.hasAgent ? "agent" : "terminal",
      agentKind: agent.agent,
      title,
      hint: hints.get(agent.paneId),
      statusLabel: agent.hasAgent ? agentStatusLabel(agent) : "",
      statusTone: agent.status,
      meta: agent.hasAgent ? agentMeta(agent, "flat") : terminalMeta(agent, "flat"),
      step: null,
      waiting: agent.status === "blocked",
      computer: { ...computer, proof },
    };
  }) : [];
  return { ...computer, sessions, targets: sessions.map(row => ({ paneId: row.paneId, proof: row.computer!.proof })) };
}

export function readOtherComputerSessions(): PaletteSession[] {
  return readComputers(searchComputer).filter(computer => !computer.current).flatMap(computer => computer.sessions.map(session => ({
    ...session, computer: { ...session.computer!, name: computer.name },
  })));
}

export function openOtherComputerSession(session: PaletteSession): void {
  if (!session.computer) return;
  void followComputerResult(session.computer, { paneId: session.paneId, proof: session.computer.proof }, () => readComputers(searchComputer));
}
