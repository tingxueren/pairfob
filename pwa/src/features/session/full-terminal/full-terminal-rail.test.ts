import { resetBoardTestDOM } from "../../../../test-support/dom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { setLang } from "../../../lib/i18n";
import { appRoot } from "../../../app/dom-root";
import { bindHostScroll, bindScrollHold, type RemoteScroll } from "./full-terminal-scroll";
import { renderReact, unmountReact } from "../../../../test-support/react-harness";
import { SessionScrollRail } from "../guided/session-scroll";
import { pointer, touchEvent, touchPoint } from "./full-terminal-scroll-test-events";

beforeEach(async () => {
  await resetBoardTestDOM();
  unmountReact();
  setLang("zh");
});

afterEach(() => {
  unmountReact();
  appRoot().replaceChildren();
});

function paintRail(scroll: RemoteScroll, pageLines: () => number): HTMLElement {
  renderReact(createElement(SessionScrollRail, { scroll, pageLines }));
  return appRoot().querySelector<HTMLElement>(".full-terminal-scroll")!;
}

type Call = { direction: "up" | "down"; lines: number; source: "wheel" | "page_key"; at?: { column: number; row: number } };

describe("complete-terminal scroll rail", () => {
  test("a held wheel button stops at the local edge until the next press", async () => {
    let remaining = 2;
    let remote = 0;
    const scroll: RemoteScroll = (_direction, lines) => {
      if (remaining) remaining = Math.max(0, remaining - lines);
      else remote += lines;
    };
    const rail = paintRail(scroll, () => 20);
    const button = rail.querySelector(".scroll-down")!;
    const stop = bindHostScroll(rail.parentElement!, scroll, () => undefined, {
      historyScroll: () => remaining ? scroll : undefined,
    });
    try {
      button.dispatchEvent(pointer("pointerdown", 10, 10, "touch"));
      await Bun.sleep(600);
      button.dispatchEvent(pointer("pointerup", 10, 10, "touch"));
      expect([remaining, remote]).toEqual([0, 0]);
      button.dispatchEvent(pointer("pointerdown", 10, 10, "touch"));
      button.dispatchEvent(pointer("pointerup", 10, 10, "touch"));
      expect(remote).toBe(3);
    } finally { stop(); }
  });

  test("a consumed rail press brakes the preceding fling before reversing direction", async () => {
    const calls: number[] = [];
    const scroll: RemoteScroll = (direction, lines) => calls.push(direction === "up" ? -lines : lines);
    const rail = paintRail(scroll, () => 20);
    const host = rail.parentElement!;
    const stop = bindHostScroll(host, scroll, () => undefined, { canGlide: () => true });
    try {
      host.dispatchEvent(pointer("pointerdown", 50, 50, "touch"));
      host.dispatchEvent(pointer("pointermove", 50, 190, "touch"));
      host.dispatchEvent(pointer("pointerup", 50, 190, "touch"));
      await Bun.sleep(80);
      expect(calls.length).toBeGreaterThan(1);
      const button = rail.querySelectorAll("button")[3];
      button.dispatchEvent(pointer("pointerdown", 50, 50, "touch"));
      button.dispatchEvent(pointer("pointerup", 50, 50, "touch"));
      await Bun.sleep(100);
      expect(calls.at(-1)).toBe(3);
    } finally { stop(); }
  });
  test("the on-screen rail offers wheel and page-key scrolling", () => {
    const calls: Call[] = [];
    let pageLines = 23;
    const rail = paintRail((direction, lines, source) => {
      calls.push({ direction, lines, source });
    }, () => pageLines);
    const buttons = [...rail.querySelectorAll("button")] as HTMLButtonElement[];
    expect(buttons.map((el) => el.getAttribute("aria-label"))).toEqual([
      "向上滚动",
      "上一页",
      "下一页",
      "向下滚动",
    ]);
    act(() => buttons[1].dispatchEvent(pointer("pointerdown", 10, 10)));
    pageLines = 31;
    act(() => buttons[2].dispatchEvent(pointer("pointerdown", 10, 10)));
    expect(calls).toEqual([
      { direction: "up", lines: 23, source: "page_key" },
      { direction: "down", lines: 31, source: "page_key" },
    ]);
    unmountReact();
  });

  test("keyboard activation fires once without duplicating pointer or Space clicks", () => {
    const calls: Call[] = [];
    const rail = paintRail((direction, lines, source) => {
      calls.push({ direction, lines, source });
    }, () => 19);
    const [lineUp, pageUp] = [...rail.querySelectorAll("button")] as HTMLButtonElement[];

    act(() => {
      lineUp.dispatchEvent(pointer("pointerdown", 10, 10));
      lineUp.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      pageUp.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    });
    const spaceDown = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    const spaceRepeat = new KeyboardEvent("keydown", { key: " ", repeat: true, bubbles: true, cancelable: true });
    const spaceUp = new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true });
    act(() => {
      lineUp.dispatchEvent(spaceDown);
      lineUp.dispatchEvent(spaceRepeat);
    });
    expect(calls).toHaveLength(2);
    act(() => lineUp.dispatchEvent(spaceUp));

    expect(calls).toEqual([
      { direction: "up", lines: 3, source: "wheel" },
      { direction: "up", lines: 19, source: "page_key" },
      { direction: "up", lines: 3, source: "wheel" },
    ]);
    expect(spaceDown.defaultPrevented).toBeTrue();
    expect(spaceRepeat.defaultPrevented).toBeTrue();
    expect(spaceUp.defaultPrevented).toBeTrue();
    unmountReact();
  });

  test("all four rail buttons consume touch and compatibility clicks without reaching the terminal", () => {
    const calls: Call[] = [];
    const rail = paintRail((direction, lines, source) => calls.push({ direction, lines, source }), () => 19);
    const host = rail.parentElement!;
    const escaped: string[] = [];
    const record = (event: Event) => escaped.push(event.type);
    const types = ["pointerdown", "touchstart", "pointerup", "touchend", "mousedown", "mouseup", "click"];
    types.forEach((type) => host.addEventListener(type, record));
    const stopHost = bindHostScroll(host, () => escaped.push("host scroll"), () => undefined);
    try {
      for (const button of rail.querySelectorAll("button")) {
        // The icon, not the button itself, is the usual hit target on a phone.
        const target = button.querySelector("svg")!;
        const touch = touchPoint(1, 10, 10, target);
        const events = [
          pointer("pointerdown", 10, 10, "touch"),
          touchEvent("touchstart", [touch]),
          pointer("pointerup", 10, 10, "touch"),
          touchEvent("touchend", [], [touch]),
          ...["mousedown", "mouseup", "click"].map((type) =>
            new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 })),
        ];
        act(() => events.forEach((event) => target.dispatchEvent(event)));
        expect(events.every((event) => event.defaultPrevented)).toBeTrue();
      }
      expect(escaped).toEqual([]);
      expect(calls).toEqual([
        { direction: "up", lines: 3, source: "wheel" },
        { direction: "up", lines: 19, source: "page_key" },
        { direction: "down", lines: 19, source: "page_key" },
        { direction: "down", lines: 3, source: "wheel" },
      ]);
    } finally {
      stopHost();
      types.forEach((type) => host.removeEventListener(type, record));
    }
  });

  test("bindScrollHold cancels repeat timers on dispose even while connected", async () => {
    const el = document.createElement("button");
    document.body.append(el);
    const calls: number[] = [];
    const stop = bindScrollHold(el, () => calls.push(1));
    el.dispatchEvent(pointer("pointerdown", 10, 10));
    expect(calls).toEqual([1]);
    stop();
    await new Promise((resolve) => setTimeout(resolve, 520));
    expect(calls).toEqual([1]);
    el.dispatchEvent(pointer("pointerdown", 10, 10));
    expect(calls).toEqual([1]);
    el.remove();
  });
});
