import { beforeEach, expect, test } from "bun:test";
import "../../../../test-support/boot-dom";
import { captureTraceViewport, restoreReadingPlace, restoreTraceViewport } from "./viewport";
import { readingAnchorId } from "../../../lib/agent-trace-cache";

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON() {} };
}

beforeEach(() => {
  document.body.innerHTML = `<div id="stream">
    <div data-trace-anchor="first"></div>
    <div data-trace-anchor="kept"></div>
    <div data-trace-anchor="last"></div>
  </div>`;
});

test("a returning computer only restores a matching anchor after a fresh read", () => {
  const stream = document.querySelector<HTMLElement>("#stream")!;
  const place = { ownerKey: "owner", anchorId: readingAnchorId("kept"), offset: -20, unread: true };
  stream.scrollTop = 100;
  stream.getBoundingClientRect = () => rect(100, 200);
  const kept = stream.children[1] as HTMLElement;
  kept.getBoundingClientRect = () => rect(150, 130);
  expect(restoreReadingPlace(stream, place)).toBeTrue();
  expect(stream.scrollTop).toBe(170);
  kept.remove();
  expect(restoreReadingPlace(stream, place)).toBeFalse();
  expect(stream.scrollTop).toBe(170);
});

test("an ordinal cannot disambiguate a turn across different slices of history", () => {
  const stream = document.querySelector<HTMLElement>("#stream")!;
  const place = { ownerKey: "owner", anchorId: readingAnchorId("same"), ordinal: 0, offset: -20, unread: true };
  stream.scrollTop = 90;
  stream.innerHTML = '<div data-trace-anchor="same" data-trace-ordinal="0"></div><div data-trace-anchor="same" data-trace-ordinal="1"></div>';
  expect(restoreReadingPlace(stream, place)).toBeFalse();
  stream.lastElementChild!.remove();
  stream.firstElementChild!.setAttribute("data-trace-ordinal-end", "1");
  expect(restoreReadingPlace(stream, place)).toBeFalse();
  expect(stream.scrollTop).toBe(90);
});

test("restores the first visible transcript anchor through a prepend", () => {
  const stream = document.querySelector<HTMLElement>("#stream")!;
  const [first, kept, last] = [...stream.querySelectorAll<HTMLElement>("[data-trace-anchor]")];
  stream.getBoundingClientRect = () => rect(100, 200);
  first.getBoundingClientRect = () => rect(20, 80);
  kept.getBoundingClientRect = () => rect(130, 80);
  last.getBoundingClientRect = () => rect(210, 80);
  stream.scrollTop = 400;

  const viewport = captureTraceViewport(stream, false, true);
  expect(viewport).toMatchObject({ anchor: "kept", offset: 30, scrollTop: 400, follow: false, unread: true });

  kept.getBoundingClientRect = () => rect(330, 80);
  expect(restoreTraceViewport(stream, viewport)).toBeTrue();
  expect(stream.scrollTop).toBe(600);
});

test("duplicate turns keep the same anchor across append and prepend", () => {
  const stream = document.querySelector<HTMLElement>("#stream")!;
  stream.getBoundingClientRect = () => rect(100, 200);
  const install = (tops: number[]) => {
    stream.innerHTML = tops.map((_, index) => `<div data-trace-anchor="same:user" data-trace-ordinal="${index}" data-trace-ordinal-end="${tops.length - index - 1}"></div>`).join("");
    [...stream.children].forEach((child, index) => {
      (child as HTMLElement).getBoundingClientRect = () => rect(tops[index], 60);
    });
  };

  install([20, 130]);
  stream.scrollTop = 300;
  const appendAnchor = captureTraceViewport(stream, false, true, "start");
  install([20, 330, 410]);
  expect(restoreTraceViewport(stream, appendAnchor)).toBeTrue();
  expect(stream.scrollTop).toBe(500);

  install([20, 130]);
  stream.scrollTop = 300;
  const prependAnchor = captureTraceViewport(stream, false, true, "end");
  install([20, 80, 330]);
  expect(restoreTraceViewport(stream, prependAnchor)).toBeTrue();
  expect(stream.scrollTop).toBe(500);
});

test("tail-follow restores the newest output instead of a stale anchor", () => {
  const stream = document.querySelector<HTMLElement>("#stream")!;
  Object.defineProperty(stream, "scrollHeight", { configurable: true, value: 900 });
  stream.scrollTop = 80;
  expect(restoreTraceViewport(stream, {
    anchor: "kept", offset: 20, scrollTop: 80, follow: true, unread: false,
  })).toBeTrue();
  expect(stream.scrollTop).toBe(900);
});
