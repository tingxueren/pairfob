import { agentTitle, visibleTabLabel, type DashboardAgentCard } from "./dashboard";
import { projectName, remoteMachine } from "./list-policy";

function compact(text: string): string {
  const points = Array.from(text.trim().replace(/\s+/g, " "));
  return points.length > 12 ? points.slice(0, 6).join("") + "…" + points.slice(-5).join("") : points.join("");
}

function candidates(agent: DashboardAgentCard): string[] {
  const host = remoteMachine(agent);
  const dir = (agent.cwd || agent.workspaceCwd || "").split(/[\\/]/).filter(Boolean);
  const project = projectName(agent.workspaceLabel, host);
  const parent = dir.length > 2 && !["home", "Users"].includes(dir.at(-3)!) ? dir.at(-2) : "";
  return [project, visibleTabLabel(agent.tabLabel), host, dir.at(-1), parent, agent.displayAgent || agent.agent]
    .map(value => compact(value ?? ""));
}

/** Give equal names a small, searchable coordinate. Compare the whole
 * visible catalog, including collapsed and pinned rows, before narrowing
 * a search. A plain ordinal is local to the set, never a navigation key. */
export function paneHints(agents: readonly DashboardAgentCard[]): Map<string, string> {
  const hints = new Map<string, string>();
  // A grouped row can lead with a different name than a flat search
  // result. Resolve both at once so the same hint works in either place.
  type Group = { size: number; counts: Map<string, number>; last: number };
  const names = new Map<string, Group>();
  const rows = agents.map(agent => {
    const titles = [agentTitle(agent, "flat"), agentTitle(agent, "space")].map(t => t.trim().toLowerCase());
    const groups = titles.map((title, index) => {
      const key = index + title;
      const group = names.get(key) ?? { size: 0, counts: new Map<string, number>(), last: 0 };
      group.size++;
      names.set(key, group);
      return group;
    });
    return { agent, titles, groups };
  }).filter(row => row.groups.some(g => g.size > 1));
  const duplicates = rows.map(row => {
    const choices = candidates(row.agent);
    for (const key of new Set(choices.map(text => text.toLowerCase()))) {
      for (const group of row.groups) group.counts.set(key, (group.counts.get(key) ?? 0) + 1);
    }
    return { ...row, choices };
  });
  duplicates.sort((a, b) => a.agent.paneId < b.agent.paneId ? -1 : a.agent.paneId > b.agent.paneId ? 1 : 0);
  for (const { agent, titles, groups, choices } of duplicates) {
    const hint = choices.find(text => text && !titles.includes(text.toLowerCase())
      && !/^#\d+$/.test(text) && groups.every(g => g.counts.get(text.toLowerCase()) === 1));
    if (hint) {
      hints.set(agent.paneId, hint);
    } else {
      const ordinal = Math.max(...groups.map(g => g.last)) + 1;
      for (const group of groups) group.last = ordinal;
      hints.set(agent.paneId, "#" + ordinal);
    }
  }
  return hints;
}
