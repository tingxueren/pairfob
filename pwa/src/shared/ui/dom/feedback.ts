/**
 * Press acknowledgement for shared gesture surfaces.
 *
 * Pure platform feedback: it reads `navigator` and the pressed element only, so
 * shared UI can acknowledge a gesture without importing application state.
 */

const TAP_ACK_MS = 120;
let switchLabel: HTMLLabelElement | undefined;

function acknowledgeClick(): void {
  if (typeof window === "undefined" || window.event?.type !== "click" || !window.event.isTrusted) return;
  const doc = window.document;
  if (!doc.body || doc.activeElement !== doc.body) return;
  if (!switchLabel?.isConnected || switchLabel.ownerDocument !== doc) {
    const input = doc.createElement("input");
    if (!("switch" in input)) return;
    input.type = "checkbox";
    input.setAttribute("switch", "");
    input.setAttribute("aria-hidden", "true");
    input.tabIndex = -1;
    switchLabel = doc.createElement("label");
    switchLabel.tabIndex = -1;
    switchLabel.setAttribute("aria-hidden", "true");
    switchLabel.style.cssText = "position:fixed;left:-100px;top:0;pointer-events:none;opacity:0";
    switchLabel.append(input);
    doc.body.append(switchLabel);
  }
  switchLabel.click();
  if (doc.activeElement === switchLabel.control) switchLabel.control?.blur();
}

/**
 * iOS Safari has no Vibration API, so a phone that cannot buzz gets the same
 * acknowledgement as a visible flash on the control that was pressed.
 */
export function haptic(ms = 10, target?: HTMLElement | null): void {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(ms);
      return;
    } catch {
      /* fall through to the visual stand-in */
    }
  }
  tapAck(target);
  if (typeof navigator !== "undefined" && !navigator.vibrate) acknowledgeClick();
}

/**
 * Stands in for a vibration the platform will not deliver. Restarts on every
 * call so auto-repeat shows each repeat instead of one held highlight.
 */
export function tapAck(target: HTMLElement | null | undefined): void {
  if (!target?.isConnected) return;
  target.classList.remove("tap-ack");
  void target.offsetWidth;
  target.classList.add("tap-ack");
  setTimeout(() => target.classList.remove("tap-ack"), TAP_ACK_MS);
}
