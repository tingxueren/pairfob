import { memo } from "react";
import { langRevision } from "../../../lib/i18n";
import { Fold } from "../../../shared/ui/primitives";
import type { HerdActions } from "../actions";
import { AgentCard } from "./agent-card";
import type { RosterRow } from "./roster";

type RowProps = RosterRow & {
  actions: HerdActions;
  hoverActions: boolean;
  listed: boolean;
  language: number;
};

// A fresh projection creates new records even for unchanged siblings. Include
// the full menu target, not just visible text. The deepest records are the
// agent's display metadata and activity. Anything deeper forces a redraw.
function sameCard(a: unknown, b: unknown, depth = 3): boolean {
  if (Object.is(a, b)) return true;
  if (!depth || !a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !sameCard(Reflect.get(a, key), Reflect.get(b, key), depth - 1)) return false;
  }
  return true;
}

const HerdRow = memo(function HerdRow({ card, actions, hoverActions, listed, entering, leaving }: RowProps) {
  return (
    <Fold className={`herd-row${entering ? " is-entering" : ""}${leaving ? " is-leaving" : ""}`}
      role={listed ? "listitem" : undefined} open={!leaving} appear={entering}>
      <AgentCard card={card} actions={actions} hoverActions={hoverActions} listed={listed} />
    </Fold>
  );
}, (a, b) => a.actions === b.actions && a.hoverActions === b.hoverActions && a.listed === b.listed
  && a.entering === b.entering && a.leaving === b.leaving && a.language === b.language && sameCard(a.card, b.card));

/**
 * The rows of one group. Each stands in a fold of its own, open and still for
 * as long as its session is in the list: a new session's row opens into its
 * place and a closed one's shuts there (`roster.ts` says which), so the rows
 * around it are pushed apart or drawn together instead of jumping.
 */
export function HerdRows({ rows, actions, hoverActions, listed }: {
  rows: readonly RosterRow[];
  actions: HerdActions;
  /** Handed on to the rows; see `AgentCard`. */
  hoverActions: boolean;
  /** The rows are items of a counted list: each fold is the item. */
  listed: boolean;
}) {
  const language = langRevision();
  return rows.map(row => (
    <HerdRow key={row.card.paneId} {...row} actions={actions} hoverActions={hoverActions} listed={listed} language={language} />
  ));
}
