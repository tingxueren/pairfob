import { expect, test } from "bun:test";
import type { IMarker } from "@xterm/xterm";
import { alignSelection, selectionMenuTop, separateHandles } from "./full-terminal-touch-selection";

test("the selection menu clears both handles even when the selection spans the viewport", () => {
  for (const [first, last, height] of [[22, 278, 300], [22, 40, 300], [250, 278, 300], [42, 106, 150]]) {
    const start = { y: first };
    const end = { y: last };
    const top = selectionMenuTop(start, end, 0, height, 46);
    expect(top).toBeGreaterThanOrEqual(4);
    expect(top + 46).toBeLessThanOrEqual(height - 4);
    for (const handle of [start, end]) {
      expect(handle.y + 22 <= top || handle.y - 22 >= top + 46).toBeTrue();
    }
  }
});

test("short tokens on the first and last row keep both 44px hit targets separate", () => {
  for (const [left, right, top, bottom] of [[22, 32, 22, 35], [288, 298, 285, 298], [22, 22, 22, 35]]) {
    const start = { x: left, y: top };
    const end = { x: right, y: bottom };
    separateHandles(start, end, 320);
    expect(start.x).toBeGreaterThanOrEqual(22);
    expect(end.x).toBeLessThanOrEqual(298);
    expect(end.x - start.x).toBeGreaterThanOrEqual(44);
  }
});

test("trim shifts both endpoints and the drag anchor once even for the initial shared token", () => {
  const range = { start: 402, end: 448 };
  const position = { start: { x: 2, y: 8 }, end: { x: 8, y: 9 } };
  expect(alignSelection(range, range, 40, position)).toBeTrue();
  expect(range).toEqual({ start: 322, end: 368 });
  const anchor = { start: 323, end: 328 };
  const next = { start: { x: 2, y: 7 }, end: { x: 8, y: 8 } };
  expect(alignSelection(range, anchor, 40, next)).toBeTrue();
  expect(range).toEqual({ start: 282, end: 328 });
  expect(anchor).toEqual({ start: 283, end: 288 });
  expect(alignSelection(range, anchor, 40, next)).toBeTrue();
  expect(anchor.start).toBe(283);
});

test("a changed selection or trimmed-away first line cannot target replacement text", () => {
  const range = { start: 2, end: 8 };
  const position = { start: { x: 2, y: 0 }, end: { x: 8, y: 0 } };
  expect(alignSelection(range, null, 40, position, { isDisposed: true } as IMarker)).toBeFalse();
  expect(alignSelection(range, null, 40, { ...position, end: { x: 9, y: 0 } })).toBeFalse();
  expect(alignSelection(range, null, 40, undefined)).toBeFalse();
});
