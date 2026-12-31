import { useLayoutEffect, useRef, type ButtonHTMLAttributes } from "react";
import { composeIME } from "./compose-store";

export function paneComposing(root: ParentNode): boolean {
  return composeIME() || !!root.querySelector(".full-terminal-host.is-composing");
}

/** Keep pad presses from moving focus away from an active IME composition or selection. */
export function preventComposeBlur(event: Event): void {
  // Cancelling touch pointerdown suppresses the click in WebKit. The
  // compatibility mousedown can keep focus without losing the tap.
  if ("pointerType" in event && event.pointerType === "touch") return;
  event.preventDefault();
}

export function preventComposeBlurUnlessIME(event: Event): void {
  // While composing, allow the keyboard's normal blur/commit sequence.
  if (!composeIME()) preventComposeBlur(event);
}

/**
 * Focus the field because the app is restoring it after a repaint, not because
 * the reader moved there. The floating key pad stays open across that report;
 * a tap or a keystroke is still what folds it.
 */
let restoringField: Element | null = null;

export function focusRestoringCompose(field: HTMLElement): void {
  restoringField = field;
  try {
    field.focus({ preventScroll: true });
  } finally {
    restoringField = null;
  }
}

/** Whether this focus report came from `focusRestoringCompose`; consumed once. */
export function focusRestoresPanel(target: EventTarget | null): boolean {
  const field = restoringField;
  restoringField = null;
  return field !== null && field === target;
}

/** Pad chrome that must not steal compose focus; native so non-bubbling presses count. */
export function PadChromeButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener("pointerdown", preventComposeBlur);
    el.addEventListener("mousedown", preventComposeBlur);
    return () => {
      el.removeEventListener("pointerdown", preventComposeBlur);
      el.removeEventListener("mousedown", preventComposeBlur);
    };
  }, []);
  return <button {...props} ref={ref} />;
}

export function usePointerDown(listener: (event: Event) => void) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener("pointerdown", listener);
    return () => el.removeEventListener("pointerdown", listener);
  }, [listener]);
  return ref;
}
