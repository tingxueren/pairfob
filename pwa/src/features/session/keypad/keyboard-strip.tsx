import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { hasTouch, useHardwareKeyboard, usePointerFine } from "../../../app/input-mode";
import { t } from "../../../lib/i18n";
import { paneComposing } from "../compose-focus";
import { liftGuidedPane, resetGuidedLift } from "../guided/pad-lift";
import { PadKey } from "./pad-key";
import { activeModifiers, clearModifiers, modifierSnapshot, subscribeModifiers, type KeySpec } from "./keypad";
import { modifierStatusText } from "./modifier-status";
import { dismissSoftKeyboard } from "./soft-keyboard";
import { useShortLandscape } from "./short-landscape";

const keys: KeySpec[] = [
  { key: "esc", label: "Esc" }, { key: "tab", label: "Tab" }, { key: "shift+tab" },
  { key: "ctrl", label: "Ctrl", aria: "Control", modifier: "ctrl" }, { key: "ctrl+c" },
  { key: "left" }, { key: "down" }, { key: "up" }, { key: "right" },
];

export function stripLatch(): KeySpec | null {
  const mods = activeModifiers();
  if (!mods.some(({ mod }) => mod === "alt" || mod === "cmd")) return null;
  const icons = { ctrl: "⌃", shift: "⇧", alt: "⌥", cmd: "⌘" };
  const label = mods.length === 1 ? mods[0].label : mods.map(({ mod }) => icons[mod]).join("");
  return { key: "clear", label: `${label}×`, aria: t("pad.clearModifiersWithAria", { mods: modifierStatusText(mods) }) };
}

export function ownsKeyboardFocus(pane: Element): boolean {
  const field = pane.ownerDocument.activeElement;
  return !!field && field.closest(".pane-root") === pane && !field.matches(":disabled, [readonly]")
    && field.matches(".dock-form textarea[name=pairfob-compose], textarea.full-terminal-compose-input, .full-terminal-host textarea.xterm-helper-textarea");
}

export function guardStripComposition(bar: HTMLElement, pane: Element) {
  const guard = (event: Event) => {
    if (bar.classList.contains("is-shown") && ownsKeyboardFocus(pane) && !paneComposing(pane)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  bar.addEventListener("pointerdown", guard, true);
  bar.addEventListener("click", guard, true);
  return () => {
    bar.removeEventListener("pointerdown", guard, true);
    bar.removeEventListener("click", guard, true);
  };
}

export function KeyboardStrip({ send, refit, close }: {
  send: (key: string, target: HTMLElement) => void;
  refit?: () => void;
  close?: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useSyncExternalStore(subscribeModifiers, modifierSnapshot, modifierSnapshot);
  const latch = stripLatch();
  const fine = usePointerFine();
  const hardware = useHardwareKeyboard();
  const sideways = useShortLandscape();
  const enabled = !fine && !hardware && !sideways && hasTouch();
  const fit = useRef(refit);
  fit.current = refit;
  useLayoutEffect(() => {
    const bar = strip.current;
    const pane = bar?.closest(".pane-root, .full-terminal-root");
    const term = pane?.querySelector<HTMLElement>(".full-terminal-pan, .term");
    if (!bar || !term || !pane) return;
    const releaseGuard = guardStripComposition(bar, pane);
    const preventBlur = (event: TouchEvent) => event.preventDefault();
    bar.addEventListener("touchstart", preventBlur, { passive: false });
    const guided = term.matches(".term");
    const update = () => {
      const rect = term.getBoundingClientRect();
      const pitch = guided ? term.querySelector(".term-line")?.getBoundingClientRect().height
        : parseFloat(term.style.getPropertyValue("--cell-height"));
      const room = Math.min(rect.bottom, bar.getBoundingClientRect().top) - rect.top;
      const show = ownsKeyboardFocus(pane) && room >= 5 * (pitch || 26) && window.innerHeight > 500;
      const changed = bar.classList.contains("is-shown") !== show;
      bar.classList.toggle("is-shown", show);
      if (guided) liftGuidedPane(term, show ? bar : null);
      else if (changed) fit.current?.();
    };
    const Observer = term.ownerDocument.defaultView?.ResizeObserver;
    const observer = Observer && new Observer(update);
    observer?.observe(term);
    const inner = term.querySelector(".term-inner, .xterm-screen");
    if (inner) observer?.observe(inner);
    pane.ownerDocument.addEventListener("focusin", update, true);
    pane.ownerDocument.addEventListener("focusout", update, true);
    if (guided) term.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer?.disconnect();
      releaseGuard();
      pane.ownerDocument.removeEventListener("focusin", update, true);
      pane.ownerDocument.removeEventListener("focusout", update, true);
      term.removeEventListener("scroll", update);
      bar.removeEventListener("touchstart", preventBlur);
      bar.classList.remove("is-shown");
      if (guided) resetGuidedLift(term);
      else fit.current?.();
    };
  }, [enabled]);
  if (!enabled) return null;
  return <div className="keyboard-strip" ref={strip} data-pad-drag="" data-latch={latch ? "" : undefined} role="group" aria-label={t("keys.primary")}>
    {latch && <PadKey spec={latch} compact={latch.label} onPress={clearModifiers} />}
    {keys.map(spec => <PadKey key={spec.key} spec={spec} onPress={target => send(spec.key, target)}
      compact={spec.key === "shift+tab" ? "⇧Tab" : spec.key === "ctrl+c" ? "⌃C" : undefined} />)}
    <PadKey spec={{ key: "hide", label: "⌄", aria: t("ft.kbHide") }} onPress={() => {
      close?.();
      dismissSoftKeyboard();
    }} />
  </div>;
}
