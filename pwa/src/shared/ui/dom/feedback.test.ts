import { beforeEach, expect, test } from "bun:test";
import { resetTestDOM } from "../../../../test-support/boot-dom";
import { expectSameNode } from "../../../../test-support/node-identity";
import { haptic } from "./feedback";

beforeEach(resetTestDOM);

test("the switch fallback only runs for discrete clicks with no focused field", () => {
  Object.defineProperty(navigator, "vibrate", { configurable: true, value: undefined });
  Object.defineProperty(window.HTMLInputElement.prototype, "switch", { configurable: true, value: false });
  const target = document.createElement("button");
  const field = document.createElement("textarea");
  document.body.append(target, field);
  const feedback = (type?: string) => {
    Object.defineProperty(window, "event", { configurable: true, value: type ? { type, isTrusted: true } : undefined });
    haptic(4, target);
    expect(target.classList.contains("tap-ack")).toBeTrue();
  };
  const selector = 'label[aria-hidden="true"] input[switch]';
  feedback();
  feedback("touchmove");
  feedback("pointerdown");
  field.focus();
  field.value = "draft";
  field.setSelectionRange(1, 3);
  feedback("click");
  expect(document.querySelector(selector)).toBeNull();
  expectSameNode(document.activeElement, field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([1, 3]);
  field.blur();
  feedback("click");
  feedback("click");
  expect(document.querySelectorAll(selector)).toHaveLength(1);
  expect(document.querySelector<HTMLInputElement>(selector)?.tabIndex).toBe(-1);
  expectSameNode(document.activeElement, document.body);
});
