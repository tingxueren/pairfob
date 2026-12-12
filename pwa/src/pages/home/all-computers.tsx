import { ChevronRight, Clock3, Monitor } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { ComputerSummary } from "../../features/dashboard/model/computer-attention";
import { computersStore } from "../../features/computers/catalog-store";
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
  ].filter(Boolean).join(" · ") || t("inbox.clear");
}

function stamp(row: ComputerSummary): string {
  if (!row.verifiedAt) return t("inbox.unknown");
  const date = new Date(row.verifiedAt);
  const two = (n: number) => String(n).padStart(2, "0");
  const when = two(date.getMonth() + 1) + "/" + two(date.getDate()) + " " + two(date.getHours()) + ":" + two(date.getMinutes());
  return t(row.current ? "inbox.fresh" : "inbox.cached", { when });
}

function ComputerList({ modal }: { modal: ActionSheetController }) {
  const rows = useComputers(readComputerAttention);
  return <>
    {rows.map(row => (
      <MenuSection key={row.daemonId} title={row.name + (row.current ? " · " + t("inbox.current") : "")}>
        <div className="inbox-computer">
          <MenuChoice modal={modal} title={summary(row)} icon={<Monitor size={17} aria-hidden="true" />}
            disabled={row.current}
            detail={row.verifiedAt ? stamp(row) : !networkOnline() ? t("inbox.offline")
              : row.current ? t("inbox.checking") : t("inbox.switch", { name: row.name })}
            action={row.current ? undefined : () => followComputerAttention(row)} />
          {row.targets.map(target => (
            <MenuChoice key={target.paneId} modal={modal}
              title={target.title}
              icon={<AgentAvatar kind={target.agent} status={target.kind} size="sm" />}
              detail={<>
                <span className={`card-status is-${target.kind}`}>{t(target.kind === "blocked" ? "status.blocked" : "status.done")}</span>
                {target.place ? " · " + target.place : ""}
                {!target.proof ? " · " + t("inbox.review") : ""}
              </>}
              action={() => followComputerAttention(row, target)} />
          ))}
        </div>
      </MenuSection>
    ))}
  </>;
}

function openInbox(): void {
  showActionSheet(t("inbox.title"), modal => <ComputerList modal={modal} />, { className: "computer-inbox" });
}

/** One button outside the sticky header. Keep local read-all scoped to the
 * active list and leave the rest of the screen available when scrolling. */
export function AllComputers() {
  const rows = useComputers(readComputerSummaries);
  if (!rows.length) return null;
  const cached = rows.some(row => !row.current && row.verifiedAt);
  return <Button className={cached ? "all-computers" : "all-computers is-compact"} aria-haspopup="dialog" onClick={openInbox}>
    <span className="all-computers-title">
      {t("inbox.title")}
      <span>{!cached ? t("inbox.pending", { n: rows.filter(row => !row.current).length }) : null}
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
  </Button>;
}
