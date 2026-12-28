import { ChevronRight, Clock3, ListChecks, Monitor, SkipForward } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AttentionTarget, ComputerAttention, ComputerSummary } from "../../features/dashboard/model/computer-attention";
import { computersStore, liveSession } from "../../features/computers/catalog-store";
import { openPaneId, sessionStore } from "../../features/session/session-store";
import { displayedOwner } from "../../features/session/recovery/owner";
import { connectionStore, networkOnline } from "../../features/connection/connection-store";
import { runtimeStore } from "../../features/connection/runtime-store";
import { dashboardStore, herdAgentsKey } from "../../features/dashboard/catalog-store";
import { subscribeCatalogProof, verifiedCatalogAt } from "../../features/session/recovery/owner";
import { preferencesStore } from "../../features/settings/preferences-store";
import { t } from "../../lib/i18n";
import { MenuChoice, MenuSection, showActionSheet, type ActionSheetController } from "../../shared/ui/overlay";
import { AgentAvatar, Button } from "../../shared/ui/primitives";
import { createDomainUpdates, useDomainUpdates } from "../domain-updates";
import { followComputerAttention, readComputerAttention, readComputerSummaries } from "./computer-attention";

const updates = createDomainUpdates([
  { store: computersStore }, { store: connectionStore }, { store: runtimeStore },
  { store: dashboardStore, keyOf: herdAgentsKey },
  { store: preferencesStore, keyOf: state => Number((state as { showRemote: boolean }).showRemote) },
]);

function useComputers<T>(read: () => T): T {
  useDomainUpdates(updates);
  useSyncExternalStore(subscribeCatalogProof, verifiedCatalogAt);
  return read();
}

function summary(row: ComputerSummary): string {
  if (!row.verifiedAt) return t("inbox.unknown");
  return [
    row.waiting && t("inbox.waiting", { n: row.waiting }),
    row.finished && t("inbox.finished", { n: row.finished }),
    row.unverified && t("inbox.unknown"),
  ].filter(Boolean).join(" · ") || t("inbox.clear");
}

function stamp(row: ComputerSummary): string {
  if (!row.verifiedAt) return t("inbox.unknown");
  const date = new Date(row.verifiedAt);
  const two = (n: number) => String(n).padStart(2, "0");
  const when = two(date.getMonth() + 1) + "/" + two(date.getDate()) + " " + two(date.getHours()) + ":" + two(date.getMinutes());
  return t(row.current ? "inbox.fresh" : "inbox.cached", { when });
}

type Visit = { identity: string; top: number; order: string[]; seen: Set<string> };
let visit: Visit | null = null;
const observers = new Set<() => void>();
function subscribeVisit(update: () => void) {
  observers.add(update);
  return () => { observers.delete(update); };
}

function ticket(row: ComputerAttention, target: AttentionTarget) {
  return JSON.stringify([row.daemonId, row.credentialKey, row.sessionKey, target.paneId, target.proof]);
}

function follow(row: ComputerAttention, target: AttentionTarget, position: Pick<Visit, "top" | "order" | "seen">) {
  return followComputerAttention(row, target, () => {
    if (openPaneId() !== target.paneId) return;
    const identity = displayedOwner(target.paneId)?.identity;
    if (!identity) return;
    visit = { ...position, identity, seen: new Set([...position.seen, ticket(row, target)]) };
    for (const listener of observers) listener();
  });
}

export function AttentionNavigation() {
  const current = useSyncExternalStore(subscribeVisit, () => visit);
  const pane = useSyncExternalStore(sessionStore.subscribe, openPaneId);
  if (!current || !pane) return null;
  return <RequestActions visit={current} pane={pane} />;
}

function RequestActions({ visit, pane }: { visit: Visit; pane: string }) {
  const rows = useComputers(readComputerAttention);
  if (!liveSession() || !rows.length || displayedOwner(pane)?.identity !== visit.identity) return null;
  const next = rows.flatMap(row => row.targets.map(target => ({ row, target })))
    .find(({ row, target }) => target.kind === "blocked" && !visit.seen.has(ticket(row, target)));
  return <>
    <Button className="icon-btn inbox-return" title={t("inbox.return")} aria-label={t("inbox.return")}
      onClick={() => openInbox(visit)}><ListChecks size={19} /></Button>
    {next && <Button key={ticket(next.row, next.target)} className="icon-btn inbox-next" title={t("inbox.next")} aria-label={`${t("inbox.next")} · ${next.row.name}`}
      onClick={() => void follow(next.row, next.target, visit)}><SkipForward size={18} /></Button>}
  </>;
}

function ComputerList({ modal, resume }: { modal: ActionSheetController; resume?: Visit }) {
  const now = useComputers(readComputerAttention);
  const [order] = useState(() => new Set(resume?.order ?? []));
  const [slots] = useState(() => new Map<string, Map<string, AttentionTarget>>());
  for (const row of now) order.add(row.daemonId);
  const rows = [...order].flatMap(id => now.filter(row => row.daemonId === id));
  const ordered = (row: ComputerAttention) => {
    const id = JSON.stringify([row.daemonId, row.credentialKey, row.sessionKey]);
    const previous = slots.get(id) ?? new Map<string, AttentionTarget>();
    for (const target of row.targets) previous.set(ticket(row, target), target);
    slots.set(id, previous);
    return [...previous].map(([key, target]) => ({ key, target, active: row.targets.includes(target) }));
  };
  const root = useRef<HTMLDivElement>(null);
  const top = useRef(resume?.top ?? 0);
  useLayoutEffect(() => {
    const body = root.current?.closest<HTMLElement>(".sheet-body");
    if (!body) return;
    const frame = requestAnimationFrame(() => { body.scrollTop = top.current; });
    const save = () => { top.current = body.scrollTop; };
    body.addEventListener("scroll", save);
    return () => { cancelAnimationFrame(frame); body.removeEventListener("scroll", save); };
  }, []);
  return <div ref={root}>
    {rows.map(row => (
      <MenuSection key={row.daemonId} title={row.name + (row.current ? " · " + t("inbox.current") : "")}>
        <div className="inbox-computer">
          <MenuChoice modal={modal} title={summary(row)} icon={<Monitor size={17} aria-hidden="true" />}
            disabled={row.current}
            detail={row.verifiedAt ? stamp(row) : !networkOnline() ? t("inbox.offline")
              : row.current ? t("inbox.checking") : t("inbox.switch", { name: row.name })}
            action={row.current ? undefined : () => followComputerAttention(row)} />
          {ordered(row).map(({key, target, active}) => (
            <MenuChoice key={key} modal={modal} disabled={!active}
              title={target.title}
              icon={<AgentAvatar kind={target.agent} status={target.kind} size="sm" />}
              detail={<>
                <span className={`card-status is-${target.kind}`}>{t(target.kind === "blocked" ? "inbox.reason" : "status.done")}</span>
                {target.place ? " · " + target.place : ""}
                {!active ? " · " + t("inbox.review") : ""}
              </>}
              action={() => follow(row, target, { top: top.current, order: rows.map(item => item.daemonId), seen: new Set() })} />
          ))}
        </div>
      </MenuSection>
    ))}
  </div>;
}

function openInbox(resume?: Visit): void {
  showActionSheet(t("inbox.title"), modal => <ComputerList modal={modal} resume={resume} />, { className: "computer-inbox" });
}

/** One button outside the sticky header. Keep local read-all scoped to the
 * active list and leave the rest of the screen available when scrolling. */
export function AllComputers() {
  const rows = useComputers(readComputerSummaries);
  if (!rows.length) return null;
  const cached = rows.some(row => !row.current && row.verifiedAt);
  const unknown = rows.filter(row => !row.verifiedAt || row.unverified).length;
  const waiting = rows.find(row => row.waiting);
  const computer = waiting && readComputerAttention().find(row => row.daemonId === waiting.daemonId);
  const request = computer?.targets.find(target => target.kind === "blocked");
  return <><Button className={cached ? "all-computers" : "all-computers is-compact"} aria-haspopup="dialog" onClick={() => openInbox()}>
    <span className="all-computers-title">
      {t("inbox.title")}
      <span>{unknown ? t("inbox.pending", { n: unknown }) : null}
        <ChevronRight size={16} aria-hidden="true" /></span>
    </span>
    {cached ? <span className="all-computers-grid">
      {rows.slice(0, 4).map(row => (
        <span className="computer-summary" key={row.daemonId}>
          <span className="computer-summary-name">{row.name}</span>
          {!row.current && !!row.verifiedAt ? <>
            <Clock3 size={12} aria-hidden="true" />
            <span className="sr-only">{stamp(row)}</span>
          </> : null}
          <span className={row.waiting ? "is-waiting" : row.finished ? "is-finished" : ""}>{summary(row)}</span>
        </span>
      ))}
    </span> : null}
  </Button>
  {computer && request && <Button key={ticket(computer, request)} className="inbox-first"
    onClick={() => void follow(computer, request, { top: 0, order: rows.map(row => row.daemonId), seen: new Set() })}>
    <AgentAvatar kind={request.agent} status="blocked" size="sm" />
    <span><strong>{computer.name} · {request.title}</strong><span>{t("inbox.reason")} · {stamp(computer)}</span></span>
    <ChevronRight size={16} aria-hidden="true" />
  </Button>}
  </>;
}
