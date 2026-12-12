import { agentTitle, type DashboardAgentCard } from "../../../lib/dashboard";
import { visibleListAgents, type ListPolicy } from "../../../lib/list-policy";
import { paneHints } from "../../../lib/pane-hints";
import { herdNeedsReader } from "./herd-view";

/** The sheet carries only presentation and identity metadata. There is no
 * credential, session handle, transcript or action in a retained ticket. */
export type AttentionTarget = {
  paneId: string;
  title: string;
  place: string;
  agent: string;
  kind: "blocked" | "done";
  proof: string | null;
};

export type ComputerAttention = {
  daemonId: string;
  name: string;
  current: boolean;
  credentialKey: string;
  sessionKey: string;
  verifiedAt: number;
  waiting: number;
  finished: number;
  targets: AttentionTarget[];
};

export type AttentionSource = Pick<ComputerAttention, "daemonId" | "name" | "current" | "credentialKey" | "sessionKey" | "verifiedAt"> & {
  agents: readonly DashboardAgentCard[];
};

export function attentionForComputer(source: AttentionSource, policy: ListPolicy): ComputerAttention {
  const { agents, ...computer } = source;
  const targets: AttentionTarget[] = [];
  if (computer.verifiedAt > 0) {
    const visible = visibleListAgents(agents, policy);
    const hints = paneHints(visible);
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const row of agents) {
      if (seen.has(row.paneId)) repeated.add(row.paneId);
      seen.add(row.paneId);
    }
    for (const row of visible) {
      const kind = herdNeedsReader(row);
      if (!kind || row.launchPending || !row.paneId || repeated.has(row.paneId)) continue;
      const title = agentTitle(row, "flat");
      const place = [...new Set([hints.get(row.paneId), row.workspaceLabel].filter(Boolean))].join(" · ");
      // An address alone can be reused. Bind the occupant and the particular
      // request or completion as well. A changed ticket stays on the list.
      const proof = row.terminalId?.trim() && row.workspaceId ? JSON.stringify([
        row.workspaceId, row.tabId ?? null, row.terminalId, row.runtimeSession ?? null, row.agent,
        row.agentInstanceId ?? null, row.agentInstanceId ? null : title,
        kind, row.completionId ?? null, row.stateChangeSeq ?? null,
      ]) : null;
      targets.push({ paneId: row.paneId, title, place, agent: row.agent, kind, proof });
    }
  }
  targets.sort((a, b) => Number(a.kind === "done") - Number(b.kind === "done"));
  const waiting = targets.filter(item => item.kind === "blocked").length;
  return { ...computer, targets, waiting, finished: targets.length - waiting };
}

export function matchesAttention(
  expected: ComputerAttention,
  target: AttentionTarget,
  fresh: ComputerAttention | undefined,
): boolean {
  return !!fresh?.current && fresh.verifiedAt > 0 && fresh.daemonId === expected.daemonId
    && fresh.credentialKey === expected.credentialKey && fresh.sessionKey === expected.sessionKey
    && !!target.proof && fresh.targets.some(item => item.paneId === target.paneId && item.proof === target.proof);
}
