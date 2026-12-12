import { useSyncExternalStore } from "react";
import { draftSettings, setDraftRecovery, subscribeDraftSettings } from "../../features/session/recovery/draft-settings";
import { t } from "../../lib/i18n";
import { SetGroup, SetItem, SetSwitch } from "../../shared/ui/primitives";

export function DraftPreference() {
  const { generation, busy, error } = useSyncExternalStore(subscribeDraftSettings, draftSettings);
  const note = error === "clear" ? t("draft.clearFailed")
    : error ? t("draft.unavailable") : t("draft.hint");
  return <SetGroup className="draft-preference" label={t("draft.section")} note={note}>
    <SetItem label={t("draft.enable")} labelId="recover-draft-setting" trailing={
      <SetSwitch checked={Boolean(generation)} disabled={busy} labelledBy="recover-draft-setting"
        onChange={enabled => { void setDraftRecovery(enabled); }} />
    } />
  </SetGroup>;
}
