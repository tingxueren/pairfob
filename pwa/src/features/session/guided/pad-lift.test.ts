import { beforeEach, expect, test } from "bun:test";
import { resetBoardTestDOM } from "../../../../test-support/dom";
import { liftGuidedPane } from "./pad-lift";

beforeEach(resetBoardTestDOM);

test("history removes the panel transform until the scroller returns to the bottom", () => {
  const term = document.createElement("div");
  const line = document.createElement("div");
  const panel = document.createElement("div");
  line.className = "term-line";
  term.append(line);
  Object.defineProperties(term, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } });
  term.getBoundingClientRect = () => ({ bottom: 100 } as DOMRect);
  panel.getBoundingClientRect = () => ({ top: 62 } as DOMRect);
  line.getBoundingClientRect = () => ({ bottom: 500 - term.scrollTop } as DOMRect);
  for (const top of [400, 360, 0, 399]) {
    term.scrollTop = top;
    liftGuidedPane(term, panel);
    expect(term.style.getPropertyValue("--pad-lift")).toBe(top >= 399 ? "38px" : "0px");
    expect(term.classList.contains("is-pad-lifted")).toBe(top >= 399);
  }
});
