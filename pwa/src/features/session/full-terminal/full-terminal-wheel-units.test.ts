import { beforeEach, expect, test } from "bun:test";
import { resetBoardTestDOM } from "../../../../test-support/dom";
import { bindHostScroll, dispatchEncoderWheel } from "./full-terminal-scroll";

beforeEach(resetBoardTestDOM);

test("an owner change blocks the rest of the native burst even if the owner changes back", async () => {
  const host = document.createElement("div");
  const screen = document.createElement("div");
  host.append(screen);
  let owner = "none";
  let remote = 0;
  screen.addEventListener("wheel", () => { remote++; });
  const stop = bindHostScroll(host, () => {}, () => undefined, {
    scrollOwner: () => owner, wheelReported: () => owner === "vt200",
    historyScroll: () => owner === "none" ? () => {} : undefined,
  });
  const wheel = () => new WheelEvent("wheel", { deltaY: 108, bubbles: true, cancelable: true });
  try {
    screen.dispatchEvent(wheel());
    owner = "vt200";
    expect(screen.dispatchEvent(wheel())).toBeFalse();
    owner = "none";
    screen.dispatchEvent(wheel());
    owner = "vt200";
    screen.dispatchEvent(wheel());
    expect(remote).toBe(0);
    dispatchEncoderWheel(screen, wheel());
    expect(remote).toBe(1);
    await Bun.sleep(190);
    screen.dispatchEvent(wheel());
    expect(remote).toBe(2);
  } finally { stop(); }
});

test("native wheel bursts retain the local history target until idle", async () => {
  const host = document.createElement("div");
  const screen = document.createElement("div");
  host.append(screen);
  let remote = 0;
  let local = 0;
  screen.addEventListener("wheel", () => { remote++; });
  const stop = bindHostScroll(host, () => { remote++; }, () => undefined, {
    wheelReported: () => local > 0,
    historyScroll: () => local ? undefined : () => { local++; },
  });
  const wheel = () => screen.dispatchEvent(new WheelEvent("wheel", { deltaY: 108, bubbles: true, cancelable: true }));
  try {
    wheel();
    wheel();
    expect([local, remote]).toEqual([2, 0]);
    await Bun.sleep(190);
    wheel();
    expect([local, remote]).toEqual([2, 1]);
  } finally { stop(); }
});
for (const [mode, deltaY, expected] of [[1, -3, 3], [2, 1, 23], [0, -108, 3]]) {
  test("vertical wheel unit " + mode + " preserves its line count", () => {
    const host = document.createElement("div");
    const calls: unknown[] = [];
    const stop = bindHostScroll(host, (direction, lines) => calls.push([direction, lines]), () => undefined, { pageLines: () => 23 });
    try {
      host.dispatchEvent(new WheelEvent("wheel", { deltaY, deltaMode: mode, cancelable: true }));
      expect(calls).toEqual([[deltaY < 0 ? "up" : "down", expected]]);
    } finally { stop(); }
  });
}
