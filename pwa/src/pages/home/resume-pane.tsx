import { useSyncExternalStore } from "react";
import { History, X } from "lucide-react";
import type { HerdActions } from "../../features/dashboard/actions";
import type { HerdViewModel } from "../../features/dashboard/model/herd-view";
import { returnOffer, subscribeReturnOffer, takeReturnOffer } from "../../features/session/recovery/pane-return";
import { t } from "../../lib/i18n";
import { Button } from "../../shared/ui/primitives";

/** The label comes from a visible row in this authenticated list only. */
export function ResumePane({ view, actions }: { view: HerdViewModel; actions: HerdActions }) {
  const offer = useSyncExternalStore(subscribeReturnOffer, returnOffer);
  if (!offer) return null;
  const row = view.groups.flatMap(group => group.cards).find(card => card.paneId === offer.owner.paneId);
  if (!row) return null;
  const open = () => {
    const id = takeReturnOffer(offer);
    if (id) actions.openPaneFromCard(id, null);
  };
  return <div className="resume-pane">
    <Button className="resume-pane-open" onClick={open}>
      <History size={18} aria-hidden="true" />
      <span>
        <strong>{t(offer.owner.agentConfirmed ? "home.resume" : "home.resumeTerminal")}</strong>
        <span className="resume-pane-title">{row.title}</span>
      </span>
    </Button>
    <Button className="resume-pane-dismiss" aria-label={t("home.dismissResume")} onClick={offer.dismiss}>
      <X size={17} aria-hidden="true" />
    </Button>
  </div>;
}
