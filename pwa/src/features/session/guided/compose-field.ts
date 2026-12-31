import { appRoot } from "../../../app/dom-root";
import { hardwareKeyboard } from "../../../app/input-mode";
import { setComposeFocused } from "../compose-store";
import { fitComposeHeight } from "../compose-size";
import { paneFollow } from "../session-store";

export function composeField(): HTMLTextAreaElement | null {
  // Resolved at call time: importing this controller must not require #app.
  const app = appRoot();
  return app.querySelector<HTMLTextAreaElement>(".full-terminal-compose-input")
    || app.querySelector<HTMLTextAreaElement>(".dock-form textarea");
}

export function focusComposeField(field: HTMLTextAreaElement): void {
  setComposeFocused(true);
  // iOS pans the visual viewport to follow focus; the session shell already
  // tracks that rectangle, so a second document scroll would hide the field.
  field.focus({ preventScroll: true });
}

/**
 * Hand the keyboard to the compose field without a tap on it: a session opened
 * from the board, or the input mode switched under the field. Only a keyboard
 * that is not on glass is handed anything. A field typed on glass waits for its
 * tap at every width, as it does when the list opens the session: focusing it
 * raises the keys over what the reader came to look at.
 */
export function focusCompose(): void {
  if (!hardwareKeyboard()) return;
  const field = composeField();
  if (!field) return;
  focusComposeField(field);
  const caret = field.value.length;
  field.setSelectionRange(caret, caret);
}

/**
 * Grow the field with its draft. The terminal above shrinks by the same amount,
 * so a reader following the tail stays on the tail.
 */
export function sizeCompose(field: HTMLTextAreaElement): void {
  if (!fitComposeHeight(field) || !paneFollow()) return;
  const term = appRoot().querySelector<HTMLElement>(".term");
  if (term) term.scrollTop = term.scrollHeight;
}
