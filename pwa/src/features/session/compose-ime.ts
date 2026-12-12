/**
 * Some keyboards omit compositionend. Only a later ordinary edit can release
 * the field. Candidate updates and removals can report isComposing=false.
 * Generic input events (e.g. command chips) are not evidence of a commit.
 */
export function committedEdit(event: Event): boolean {
  if (!("isComposing" in event) || event.isComposing !== false || !("inputType" in event)) return false;
  const type = event.inputType;
  return typeof type === "string" && type !== "" && type !== "insertCompositionText"
    && type !== "deleteCompositionText" && type !== "deleteByComposition";
}
