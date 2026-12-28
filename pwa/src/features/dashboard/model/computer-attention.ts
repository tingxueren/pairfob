import { agentTitle, type DashboardAgentCard } from "../../../lib/dashboard";
import { visibleListAgents, type ListPolicy } from "../../../lib/list-policy";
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
  unverified?: number;
  targets: AttentionTarget[];
};

export type ComputerSummary = Omit<ComputerAttention, "targets">;

export type AttentionSource = Pick<ComputerAttention, "daemonId" | "name" | "current" | "credentialKey" | "sessionKey" | "verifiedAt"> & {
  agents: readonly DashboardAgentCard[];
};

/** Only the open sheet and a navigation recheck need titles, hints and proof.
 * The persistent overview uses the same eligibility rules for counts alone. */
function collect(source: AttentionSource, policy: ListPolicy, targets?: AttentionTarget[]): ComputerSummary {
  const { agents, ...computer } = source;
  let waiting = 0;
  let finished = 0;
  let unverified = 0;
  if (computer.verifiedAt > 0) {
    const visible = visibleListAgents(agents, policy);
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const row of agents) {
      if (seen.has(row.paneId)) repeated.add(row.paneId);
      seen.add(row.paneId);
    }
    for (const row of visible) {
      const kind = herdNeedsReader(row);
      if (!kind || row.launchPending || !row.paneId || repeated.has(row.paneId)) continue;
      if (!row.terminalId?.trim() || !row.workspaceId) {
        unverified++;
        continue;
      }
      if (kind === "blocked") waiting++;
      else finished++;
      if (!targets) continue;
      const label = agentTitle(row, "flat");
      const named = label === row.paneLabel?.trim() || label === row.tabLabel?.trim();
      const title = named && !/[\\/`|$<>]|(?:^|\s)--?\w|[\r\n]/.test(label) ? label : row.agent;
      const place = row.workspaceLabel.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
      // An address alone can be reused. Bind the occupant and the particular
      // request or completion as well. A changed ticket stays on the list.
      const proof = JSON.stringify([
        row.workspaceId, row.tabId ?? null, row.terminalId, row.runtimeSession ?? null, row.agent,
        row.agentInstanceId ?? null, row.agentInstanceId ? null : label,
        kind, row.completionId ?? null, row.stateChangeSeq ?? null,
      ]);
      targets.push({ paneId: row.paneId, title, place, agent: row.agent, kind, proof });
    }
  }
  return { ...computer, waiting, finished, unverified };
}

export function summaryForComputer(source: AttentionSource, policy: ListPolicy): ComputerSummary {
  return collect(source, policy);
}

export function attentionForComputer(source: AttentionSource, policy: ListPolicy): ComputerAttention {
  const targets: AttentionTarget[] = [];
  const summary = collect(source, policy, targets);
  targets.sort((a, b) => Number(a.kind === "done") - Number(b.kind === "done"));
  return { ...summary, targets };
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
