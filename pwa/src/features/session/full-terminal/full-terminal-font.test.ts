import { beforeEach, expect, test } from "bun:test";
import { resetBoardTestDOM } from "../../../../test-support/dom";
import { readTerminalFont, storeTerminalFont } from "./full-terminal-font";
import { act, createElement } from "react";
import { renderReact, unmountReact } from "../../../../test-support/react-harness";
import type { ActionSheetController } from "../../../shared/ui/overlay/action-sheet";
import { termFontPx } from "../../settings/preferences-store";
import { setTerminalFontLock, terminalFontLock } from "./full-terminal";
import { PaneDisplaySettings } from "../guided/pane-menu-settings";

beforeEach(resetBoardTestDOM);

test("the menu steps the pinch lock without affecting automatic size and only reset unlocks it", () => {
  const preferred = termFontPx();
  const modal = { close: (action: () => void) => action() } as ActionSheetController;
  setTerminalFontLock(20);
  try {
    renderReact(createElement(PaneDisplaySettings, { modal, full: true, chat: false }));
    const buttons = document.querySelectorAll<HTMLButtonElement>(".menu-stepper-btn");
    for (let size = 19; size >= 11; size--) {
      act(() => buttons[0].click());
      expect(terminalFontLock()).toBe(size);
      expect(readTerminalFont()).toBe(size);
      expect(document.querySelector(".menu-stepper-value")?.textContent).toContain(String(size));
    }
    expect(buttons[0].disabled).toBeTrue();
    act(() => buttons[1].click());
    expect(readTerminalFont()).toBe(12);
    act(() => document.querySelector<HTMLButtonElement>(".menu-item")!.click());
    expect(readTerminalFont()).toBeNull();
    expect(terminalFontLock()).toBeNull();
    expect(termFontPx()).toBe(preferred);
  } finally {
    unmountReact();
    setTerminalFontLock(null);
  }
});

test("stored pinch size is bounded and reset removes the override", () => {
  for (const [stored, expected] of [[1, 11], [14, 14], [200, 22]]) {
    storeTerminalFont(stored);
    expect(readTerminalFont()).toBe(expected);
  }
  storeTerminalFont(NaN);
  expect(readTerminalFont()).toBeNull();
  storeTerminalFont(null);
  expect(readTerminalFont()).toBeNull();
});
