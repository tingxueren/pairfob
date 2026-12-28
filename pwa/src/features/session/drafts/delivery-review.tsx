import { useSyncExternalStore } from "react";
import { showError } from "../../../app/notices-store";
import { t } from "../../../lib/i18n";
import { Button } from "../../../shared/ui/primitives";
import { useAgentCard, usePaneId } from "../hooks";
import { displayedOwner } from "../recovery/owner";
import { dismissPrompt, reviewPrompt, subscribeStoredMarks } from "./state-drafts";

export function DeliveryReview({ guided = false }: { guided?: boolean }) {
  const pane = usePaneId();
  const agent = useAgentCard(pane);
  const owner = displayedOwner(pane);
  const key = owner && (!agent?.agent || owner.agentConfirmed) ? (guided ? "guided:" : "") + owner.identity : "";
  const receipt = useSyncExternalStore(subscribeStoredMarks, () => reviewPrompt(key));
  if (!receipt) return null;
  const original = receipt.text;
  const copy = async () => {
    try { await navigator.clipboard.writeText(original); }
    catch { showError(t("err.copyDenied")); }
  };
  return <details className="agent-progress is-attention" key={receipt.id} data-prompt-progress="">
    <summary>{t("promptProgress.review")}</summary>
    <pre>{original}</pre>
    <Button className="btn btn-small" onClick={() => void copy()}>{t("workspace.copy")}</Button>
    <Button className="btn btn-small" onClick={() => dismissPrompt(receipt.id)}>{t("promptProgress.dismiss")}</Button>
  </details>;
}
