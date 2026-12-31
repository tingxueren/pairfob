import { beforeEach, expect, test } from "bun:test";
import { resetBoardTestDOM } from "../../../../test-support/dom";
import { compileScss } from "../../../../test-support/compiled-style";
import { setComposeIME } from "../compose-store";
import { bindXtermKeyboard } from "../full-terminal/full-terminal-input";
import { bindModifier, clearModifiers, modifierIsActive, pressModifier, releaseModifier } from "./keypad";
import { bindPadPress } from "./key-press";
import { guardStripComposition, ownsKeyboardFocus, stripLatch } from "./keyboard-strip";

beforeEach(resetBoardTestDOM);

test("strip offers a named cancel action for latched Alt and Cmd including mixed chords", () => {
  try {
    for (const mod of ["alt", "cmd"] as const) {
      pressModifier(mod);
      releaseModifier(mod);
      expect(stripLatch()?.aria?.toLowerCase()).toContain(mod);
    }
    expect(stripLatch()?.label).toBe("⌥⌘×");
    clearModifiers();
    expect(stripLatch()).toBeNull();
  } finally { clearModifiers(); }
});

test("composition guards native key and modifier dispatch before and after mounting the strip", () => {
  const pane = document.createElement("div");
  pane.className = "pane-root";
  const host = document.createElement("div");
  host.className = "full-terminal-host";
  const field = document.createElement("textarea");
  field.className = "xterm-helper-textarea";
  host.append(field);
  const bar = document.createElement("div");
  bar.className = "is-shown";
  const key = document.createElement("button");
  const ctrl = document.createElement("button");
  bar.append(key, ctrl);
  pane.append(host, bar);
  document.body.append(pane);
  const keyboard = bindXtermKeyboard(host, true);
  let sent = 0;
  const press = bindPadPress(key, () => { sent++; });
  const modifier = bindModifier(ctrl, "ctrl");
  const blocked = () => {
    for (const button of [key, ctrl]) {
      button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      button.click();
      expect(modifierIsActive("ctrl")).toBeFalse();
    }
    expect(sent).toBe(0);
  };
  field.dispatchEvent(new window.Event("compositionstart", { bubbles: true }));
  const release = guardStripComposition(bar, pane);
  try {
    blocked();
    field.dispatchEvent(new window.Event("compositionend", { bubbles: true }));
    setComposeIME(true);
    blocked();
    setComposeIME(false);
    const search = document.createElement("input");
    document.body.append(search);
    search.focus();
    blocked();
    search.remove();
    field.focus();
    ctrl.click();
    key.click();
    expect(modifierIsActive("ctrl")).toBeTrue();
    expect(sent).toBe(1);
  } finally {
    setComposeIME(false);
    clearModifiers();
    release();
    press.destroy();
    modifier.destroy();
    keyboard.destroy();
    pane.remove();
  }
});

test("only editable dock fields in the same pane own the terminal strip", () => {
  const pane = document.createElement("div");
  pane.className = "pane-root";
  const dock = document.createElement("form");
  dock.className = "dock-form";
  const field = document.createElement("textarea");
  dock.append(field);
  pane.append(dock);
  const other = document.createElement("div");
  other.className = "pane-root";
  document.body.append(pane, other);
  field.focus();
  expect(ownsKeyboardFocus(pane)).toBeFalse();
  field.name = "pairfob-compose";
  expect(ownsKeyboardFocus(pane)).toBeTrue();
  expect(ownsKeyboardFocus(other)).toBeFalse();
  field.readOnly = true;
  expect(ownsKeyboardFocus(pane)).toBeFalse();
  pane.remove();
  other.remove();
});

test("only a visible strip offsets each floating control by its height and dock gap", () => {
  const css = compileScss(new URL("./keyboard-strip.scss", import.meta.url)).css;
  const cover = Number(css.match(/--strip-cover: (\d+)px/)?.[1]);
  const key = Number(css.match(/\bheight: (\d+)px/)?.[1]);
  const padding = Number(css.match(/padding: (\d+)px/)?.[1]);
  const gap = Number(css.match(/bottom: calc\(100% \+ (\d+)px/)?.[1]);
  expect(cover).toBe(key + 2 * padding + gap);
  for (const target of ["full-terminal-scroll", "term-jump", "draft-return", "full-terminal-pan-bar"]) {
    const rule = css.split(`.pane-root:has(.keyboard-strip.is-shown) .${target} {`)[1]?.split("}")[0];
    expect(rule).toContain("margin-bottom: var(--strip-cover)");
  }
});
