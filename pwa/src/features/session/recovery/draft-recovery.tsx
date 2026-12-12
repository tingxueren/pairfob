import { useLayoutEffect, useState, type RefObject } from "react";
import { FilePenLine, X } from "lucide-react";
import type { ComposeInputMode } from "../../../lib/compose-draft-scope";
import { t } from "../../../lib/i18n";
import { Button } from "../../../shared/ui/primitives";
import { watchDraftField, type DraftInvitation } from "./draft-field";

/** Register after the field has installed its IME and input handlers. */
export function useDraftRecovery(
  mode: ComposeInputMode, ref: RefObject<HTMLTextAreaElement | null>,
  resize: (field: HTMLTextAreaElement) => void,
) {
  const [offer, show] = useState<DraftInvitation | null>(null);
  useLayoutEffect(() => {
    const field = ref.current;
    if (field) return watchDraftField(mode, field, resize, show);
  }, [mode, ref, resize]);
  if (!offer) return null;
  return <div className="draft-return">
    {offer.text && <pre dir="auto">{offer.text}</pre>}
    <div className="draft-return-row">
      {offer.error ? <span role="status">
        {t(offer.error === "changed" ? "draft.changed" : "draft.cannotRead")}
      </span> : offer.text ? <>
        <span>{t(offer.confirmed ? "draft.reviewExact" : "draft.review")}</span>
        <Button type="button" className="draft-return-insert" onClick={offer.insert}>{t("draft.restore")}</Button>
      </> : <Button type="button" className="draft-return-review" onClick={offer.review}>
        <FilePenLine size={16} aria-hidden="true" />{t("draft.view")}
      </Button>}
      {(offer.text || offer.error === "unreadable") &&
        <Button type="button" className="draft-return-discard" onClick={offer.discard}>{t("draft.discard")}</Button>}
      <Button type="button" className="draft-return-close" onClick={offer.close} aria-label={t("draft.dismiss")}>
        <X size={17} aria-hidden="true" />
      </Button>
    </div>
  </div>;
}
