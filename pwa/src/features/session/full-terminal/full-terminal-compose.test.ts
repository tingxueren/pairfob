import { expectSameNode } from "../../../../test-support/node-identity";
import { applySnapshot as seedPadSnapshot } from "../../dashboard/catalog-store";
import { selectPane as selectPadPane } from "../session-store";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { resetBoardTestDOM } from "../../../../test-support/dom";
import { renderReact, unmountReact } from "../../../../test-support/react-harness";
import { appRoot } from "../../../app/dom-root";
import { composeDraft, composeIME, composeLive, setComposeDraft, setComposeFocused, setComposeIME, setComposeLive } from "../compose-store";
import { COMPOSE_ENTER_SENDS_KEY, paneComposeLive, setComposeEnterSends, setKeysExpanded, setPadKind } from "../../settings/preferences-store";
import { selectPane } from "../session-store";
import { PaneComposePreferenceRestorer } from "../../../../test-support/preferences-restore";
const {
  setFullTerminalInputMode,
  submitFullTerminalCompose,
} = await import("./full-terminal-compose.ts");
const { FullTerminalPad } = await import("./full-terminal-pad.tsx");
const { notifyFullTerminalKeyboard } = await import("./full-terminal-input.ts");
const { clearModifiers, modifierIsActive } = await import("../keypad/keypad.ts");

function keyboard() {
  let open = false;
  return {
    toggle: () => { open = !open; },
    open: () => { open = true; },
    close: () => { open = false; },
    isOpen: () => open,
  };
}

function render(sendCompose: (text: string, enter: boolean) => boolean, sendKey: (key: string) => void = () => undefined) {
  const options = {
    sendKey,
    sendCompose,
    keyboard: keyboard(),
    hardwareKeyboard: false,
  };
  renderReact(createElement(FullTerminalPad, { options }));
  return appRoot();
}

function viewOf(node: Node) {
  return node.ownerDocument!.defaultView!;
}

function dispatchKey(
  input: HTMLTextAreaElement,
  type: "keydown" | "keyup",
  init: KeyboardEventInit,
  keyCode?: number,
): void {
  const view = viewOf(input);
  const event = new view.KeyboardEvent(type, { bubbles: true, ...init });
  if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
  act(() => { input.dispatchEvent(event); });
}

function fire(node: Node, type: string): void {
  act(() => { node.dispatchEvent(new (viewOf(node).Event)(type)); });
}

/** Restore the one persisted per-pane compose choice without resurrecting other daemon maps. */
const paneComposeRestorer = new PaneComposePreferenceRestorer();
let enterSendsRaw: string | null = null;

beforeEach(async () => {
  await resetBoardTestDOM();
  selectPane("p1");
  paneComposeRestorer.capture("p1");
  // These cases pin the keyboard Enter / IME submit policy, which applies
  // wherever Return sends: external keyboards and the "Return sends" preference.
  // The phone default (Return adds a line) has its own cases below.
  enterSendsRaw = localStorage.getItem(COMPOSE_ENTER_SENDS_KEY);
  setComposeEnterSends(true);
});

afterEach(async () => {
  unmountReact();
  act(() => { notifyFullTerminalKeyboard(false); });
  setComposeDraft("");
  setComposeFocused(false);
  setComposeIME(false);
  setComposeLive(false);
  setKeysExpanded(false);
  setPadKind("keys");
  clearModifiers();
  paneComposeRestorer.restore("p1");
  setComposeEnterSends(false);
  if (enterSendsRaw === null) localStorage.removeItem(COMPOSE_ENTER_SENDS_KEY);
  else localStorage.setItem(COMPOSE_ENTER_SENDS_KEY, enterSendsRaw);
  appRoot().replaceChildren();
});

(await import("../../../../test-support/terminal-compose")).withReadyTerminalCompose();

test("an unfinished Live xterm composition rejects a selection before changing input mode", async () => {
  const { appendTerminalSelection } = await import("./full-terminal-compose");
  const host = document.createElement("div");
  host.className = "full-terminal-host is-composing";
  appRoot().append(host);
  setComposeLive(true);
  expect(composeIME()).toBeFalse();
  expect(appendTerminalSelection(appRoot(), "selection")).toBeFalse();
  expect(composeLive()).toBeTrue();
  expect(composeDraft()).toBe("");
});

test("appending a selection revokes an upload wait and any blocked-file confirmation", async () => {
  const { appendTerminalSelection } = await import("./full-terminal-compose");
  const gate = await import("../guided/send-gate");
  let settled!: () => void;
  const sent: string[] = [];
  const send = () => { sent.push(composeDraft()); };
  gate.connectSendAttachments({
    state: () => ({ readyPaths: ["ready"], pending: 0, blocked: 0 }),
    subscribe: listener => { settled = listener; return () => {}; },
    markSent() {}, retryBlocked() {}, dropBlocked() {}, acceptPaste: () => false,
  });
  setComposeDraft("original");
  gate.requestSend(send, { readyPaths: [], pending: 1, blocked: 0 });
  expect(gate.sendGateSnapshot().waiting).toBeTrue();
  expect(appendTerminalSelection(appRoot(), "selected")).toBeTrue();
  settled();
  expect(composeDraft()).toBe("original\nselected");
  gate.requestSend(send, { readyPaths: [], pending: 0, blocked: 1 });
  expect(gate.sendGateSnapshot().issue).toBeTrue();
  expect(appendTerminalSelection(appRoot(), "more")).toBeTrue();
  await gate.sendWithoutBlocked();
  expect(gate.sendGateSnapshot()).toEqual({ waiting: false, issue: false });
  expect(sent).toEqual([]);
});

describe("complete-terminal compose input", () => {
  test("expanding the pad and submitting settled text preserve the focused textarea", () => {
    setKeysExpanded(false);
    setComposeDraft("draft");
    const sent: string[] = [];
    const root = render((text) => { sent.push(text); return true; });
    const input = root.querySelector("textarea")!;
    act(() => { input.focus(); });
    input.setSelectionRange(1, 3);
    const more = root.querySelector<HTMLButtonElement>(".dock-keys-btn")!;
    const down = new PointerEvent("pointerdown", { button: 0, cancelable: true });
    more.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    act(() => { more.click(); });
    expectSameNode(root.querySelector("textarea"), input);
    expectSameNode(document.activeElement, input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
    const enter = root.querySelector<HTMLButtonElement>('[aria-label="Enter"]')!;
    act(() => { enter.click(); });
    expect(sent).toEqual(["draft"]);
    expectSameNode(document.activeElement, input);
    const send = root.querySelector<HTMLButtonElement>(".full-terminal-compose-send")!;
    const sendDown = new PointerEvent("pointerdown", { button: 0, cancelable: true });
    act(() => { send.dispatchEvent(sendDown); });
    expect(sendDown.defaultPrevented).toBe(true);
  });

  test("a pad chord modifier follows the keyboard into the batch field", () => {
    delete document.documentElement.dataset.kb;
    setKeysExpanded(true);
    const sentKeys: string[] = [];
    const root = render(() => true, (key) => { sentKeys.push(key); });
    const input = root.querySelector("textarea")!;
    const view = viewOf(input);
    const ctrl = root.querySelector<HTMLButtonElement>(".key-mod")!;
    act(() => {
      ctrl.dispatchEvent(new view.PointerEvent("pointerdown", {
        pointerId: 1, button: 0, bubbles: true, cancelable: true,
      }));
      ctrl.dispatchEvent(new view.PointerEvent("pointerup", {
        pointerId: 1, button: 0, bubbles: true, cancelable: true,
      }));
    });
    expect(modifierIsActive("ctrl")).toBe(true);
    act(() => {
      input.dispatchEvent(new view.PointerEvent("pointerdown", {
        pointerId: 2, pointerType: "touch", isPrimary: true, button: 0,
        clientX: 10, clientY: 0, bubbles: true, cancelable: true,
      }));
      input.focus();
    });
    expect(root.querySelector(".pad-panel")).toBeNull();
    expect(modifierIsActive("ctrl")).toBe(true);
    expect(root.querySelector(".dock-latch")?.textContent).toContain("Ctrl");

    const typed = new view.InputEvent("beforeinput", {
      inputType: "insertText", data: "s", bubbles: true, cancelable: true,
    });
    act(() => { input.dispatchEvent(typed); });
    expect(typed.defaultPrevented).toBe(true);
    expect(sentKeys).toEqual(["ctrl+s"]);
    expect(input.value).toBe("");
    expect(root.querySelector(".dock-latch")).toBeNull();
    expect(modifierIsActive("ctrl")).toBe(false);
  });

  test("sends composed text before a distinct Enter command", () => {
    const sent: Array<{ text: string; isolate: boolean | undefined }> = [];
    const send = (data: Uint8Array, options?: { isolate?: boolean }): void => {
      sent.push({ text: new TextDecoder().decode(data), isolate: options?.isolate });
    };
    expect(submitFullTerminalCompose("中文", true, true, send)).toBe(true);
    expect(sent).toEqual([
      { text: "中文", isolate: undefined },
      { text: "\r", isolate: true },
    ]);
    expect(submitFullTerminalCompose("later", false, false, send)).toBe(false);
    expect(sent).toHaveLength(2);
  });

  test("sends an empty compose submission as an Enter command", () => {
    const sent: Uint8Array[] = [];
    expect(submitFullTerminalCompose("", true, true, (data) => sent.push(data))).toBe(true);
    expect(sent).toEqual([new Uint8Array([0x0d])]);
  });

  test("keeps local IME text until the terminal accepts it", () => {
    setComposeDraft("待发送");
    const attempts: Array<[string, boolean]> = [];
    const root = render((text, enter) => {
      attempts.push([text, enter]);
      return attempts.length > 1;
    });
    const form = root.querySelector(".full-terminal-compose-form") as HTMLFormElement;
    const input = root.querySelector(".full-terminal-compose-input") as HTMLTextAreaElement;
    expect(input.value).toBe("待发送");
    act(() => { form.requestSubmit(); });
    expect(composeDraft()).toBe("待发送");
    act(() => { form.requestSubmit(); });
    expect(attempts).toEqual([["待发送", true], ["待发送", true]]);
    expect(composeDraft()).toBe("");
    expect(input.value).toBe("");
  });

  test("does not submit unfinished composition or Shift+Enter", () => {
    const sent: string[] = [];
    const root = render((text) => {
      sent.push(text);
      return true;
    });
    const input = root.querySelector("textarea") as HTMLTextAreaElement;
    input.value = "拼音";
    fire(input, "compositionstart");
    dispatchKey(input, "keydown", { key: "Enter", shiftKey: true });
    expect(sent).toEqual([]);
    fire(input, "compositionend");
    dispatchKey(input, "keydown", { key: "Enter", shiftKey: true });
    expect(sent).toEqual([]);
    dispatchKey(input, "keydown", { key: "Enter" });
    expect(sent).toEqual(["拼音"]);
  });

  test("Chromium candidate Enter commits text without submitting", async () => {
    const sent: Array<[string, boolean]> = [];
    const root = render((text, enter) => {
      sent.push([text, enter]);
      return true;
    });
    const form = root.querySelector("form") as HTMLFormElement;
    const input = root.querySelector("textarea") as HTMLTextAreaElement;
    fire(input, "compositionstart");
    input.value = "中文";
    fire(input, "input");
    dispatchKey(input, "keydown", { key: "Enter", isComposing: true }, 229);
    expect(sent).toEqual([]);
    fire(input, "compositionend");
    input.value = "中文完成";
    fire(input, "input");
    dispatchKey(input, "keydown", { key: "Enter", repeat: true });
    act(() => { form.requestSubmit(); });
    dispatchKey(input, "keyup", { key: "Enter" });
    await act(async () => { await Promise.resolve(); });
    expect(sent).toEqual([]);
    expect(input.value).toBe("中文完成");
    expect(composeDraft()).toBe("中文完成");
  });

  test("a late candidate after key release or blur is never sent by the old Enter", async () => {
    const sent: string[] = [];
    const root = render((text) => { sent.push(text); return true; });
    const input = root.querySelector("textarea")!;
    for (const release of ["keyup", "blur"]) {
      fire(input, "compositionstart");
      input.value = "ni";
      dispatchKey(input, "keydown", { key: "Enter", isComposing: true }, 229);
      if (release === "keyup") dispatchKey(input, "keyup", { key: "Enter" });
      else fire(input, "blur");
      input.value = "你";
      fire(input, "compositionend");
      await act(async () => { await Promise.resolve(); });
      expect(sent).toEqual([]);
      expect(composeDraft()).toBe("你");
    }
  });

  test("WebKit keycode 229 is still a candidate after compositionend", () => {
    const sent: Array<[string, boolean]> = [];
    const root = render((text, enter) => {
      sent.push([text, enter]);
      return true;
    });
    const form = root.querySelector("form") as HTMLFormElement;
    const input = root.querySelector("textarea") as HTMLTextAreaElement;
    fire(input, "compositionstart");
    input.value = "候选词";
    fire(input, "input");
    fire(input, "compositionend");
    dispatchKey(input, "keydown", { key: "Enter" }, 229);
    dispatchKey(input, "keydown", { key: "Enter", repeat: true }, 229);
    act(() => { form.requestSubmit(); });
    dispatchKey(input, "keyup", { key: "Enter" });
    expect(sent).toEqual([]);
    expect(composeDraft()).toBe("候选词");
  });

  test("preserves an IME draft when delivery is not ready and retries only on a new Enter", async () => {
    const attempts: Array<[string, boolean]> = [];
    const root = render((text, enter) => {
      attempts.push([text, enter]);
      return attempts.length > 1;
    });
    const input = root.querySelector("textarea") as HTMLTextAreaElement;
    fire(input, "compositionstart");
    input.value = "暂存中文";
    fire(input, "input");
    dispatchKey(input, "keydown", { key: "Enter", isComposing: true }, 229);
    fire(input, "compositionend");
    dispatchKey(input, "keyup", { key: "Enter" });
    await act(async () => { await Promise.resolve(); });
    expect(attempts).toEqual([]);
    dispatchKey(input, "keydown", { key: "Enter" });
    dispatchKey(input, "keyup", { key: "Enter" });
    expect(attempts).toEqual([["暂存中文", true]]);
    expect(input.value).toBe("暂存中文");
    expect(composeDraft()).toBe("暂存中文");

    dispatchKey(input, "keydown", { key: "Enter" });
    dispatchKey(input, "keyup", { key: "Enter" });
    expect(attempts).toEqual([
      ["暂存中文", true],
      ["暂存中文", true],
    ]);
    expect(input.value).toBe("");
  });

  test("expanded pad Enter submits the draft in compose mode", () => {
    setKeysExpanded(true);
    setComposeDraft("confirm");
    const sent: Array<[string, boolean]> = [];
    const root = render((text, enter) => {
      sent.push([text, enter]);
      return true;
    });
    act(() => { (root.querySelector('[aria-label="Enter"]') as HTMLButtonElement).click(); });
    expect(sent).toEqual([["confirm", true]]);
  });

  test("pad Enter preserves a candidate until the user submits committed text", async () => {
    const sent: Array<[string, boolean]> = [];
    const root = render((text, enter) => {
      sent.push([text, enter]);
      return true;
    });
    const input = root.querySelector("textarea") as HTMLTextAreaElement;
    act(() => { input.focus(); });
    // The panel opens beside the field already focused, so the composition
    // starts with both on screen, as it does when a mouse calls the keys up.
    act(() => { (root.querySelector(".dock-keys-btn") as HTMLButtonElement).click(); });
    fire(input, "compositionstart");
    input.value = "ping";
    fire(input, "input");
    const enter = root.querySelector('[aria-label="Enter"]') as HTMLButtonElement;
    await act(async () => { enter.click(); });
    expect(sent).toEqual([]);
    expect(input.value).toBe("ping");
    expect(composeIME()).toBeTrue();
    input.value = "屏幕回车";
    fire(input, "compositionend");
    await act(async () => { await Promise.resolve(); });
    expect(sent).toEqual([]);
    act(() => { enter.click(); });
    expect(sent).toEqual([["屏幕回车", true]]);
    expect(input.value).toBe("");
    expect(composeIME()).toBeFalse();
  });

  test("expanded command chips fill compose mode and stream in live mode", () => {
    setKeysExpanded(false);
    setPadKind("keys");
    const sent: Array<[string, boolean]> = [];
    const options = {
      sendKey: () => undefined,
      sendCompose: (text: string, enter: boolean) => {
        sent.push([text, enter]);
        return true;
      },
      keyboard: keyboard(),
      hardwareKeyboard: false,
    };
    renderReact(createElement(FullTerminalPad, { options }));
    const root = appRoot();
    act(() => { (root.querySelector(".dock-keys-btn") as HTMLButtonElement).click(); });
    expect(root.querySelector(".full-terminal-compose-input") !== null).toBeTrue();
    const commandMode = [...root.querySelectorAll<HTMLButtonElement>(".pad-kind-option")].find((el) => el.textContent === "命令");
    act(() => { commandMode?.click(); });
    expect(root.querySelector(".full-terminal-compose-input") !== null).toBeTrue();
    act(() => { seedPadSnapshot({ panes: [{ pane_id: "shortcut-test", agent: "claude" }] }); selectPadPane("shortcut-test"); });
    act(() => { (root.querySelector('[aria-label="插入 /goal，接着填目标"]') as HTMLButtonElement).click(); });
    expect(composeDraft()).toBe("/goal ");
    expect((root.querySelector(".full-terminal-compose-input") as HTMLTextAreaElement).value).toBe("/goal ");
    expect(sent).toEqual([]);

    act(() => { setComposeLive(true); });
    renderReact(createElement(FullTerminalPad, { options }));
    // 实时 hands the keyboard to xterm and the pad never shares the screen
    // with it; choosing a command already filled the field and put the panel
    // away, so close the keyboard and ask for the keys again.
    act(() => { notifyFullTerminalKeyboard(false); });
    act(() => { (root.querySelector(".dock-keys-btn") as HTMLButtonElement).click(); });
    act(() => { (root.querySelector('[aria-label="插入 /clear"]') as HTMLButtonElement).click(); });
    expect(sent).toEqual([["/clear", false]]);
  });

  test("switching to Live never delivers commands separated by a draft line break", () => {
    for (const separator of ["\r", "\n", "\r\n"]) {
      const text = `echo pending${separator}sample`;
      setComposeDraft(text);
      setFullTerminalInputMode(true, () => { throw Error("unexpected PTY write"); }, () => {});
      expect(composeDraft()).toBe(text);
      expect(composeLive()).toBeFalse();
      expect(paneComposeLive("p1")).toBeFalse();
    }
  });

  test("switching modes persists the pane choice and preserves rejected drafts", () => {
    setComposeDraft("not connected");
    let repaints = 0;
    setFullTerminalInputMode(true, () => false, () => { repaints++; });
    expect(composeLive()).toBe(true);
    expect(composeDraft()).toBe("not connected");
    expect(paneComposeLive("p1")).toBe(true);
    expect(repaints).toBe(1);
    setFullTerminalInputMode(false, () => true, () => { repaints++; });
    expect(composeLive()).toBe(false);
    expect(composeDraft()).toBe("not connected");
    expect(paneComposeLive("p1")).toBe(false);
  });
});
