import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { resetTestDOM } from "../../../../test-support/boot-dom";
import { expectSameNode } from "../../../../test-support/node-identity";
import { renderReact, unmountReact } from "../../../../test-support/react-harness";
import { appRoot } from "../../../app/dom-root";
import { AgentStream } from "./agent-stream";

beforeEach(resetTestDOM);
afterEach(() => act(unmountReact));
const empty = { kind: "empty" as const, title: "No history" };

function paint(text: string, working = true, onCopyReply?: (text: string, what?: "reply" | "code") => unknown): void {
  act(() => renderReact(<AgentStream items={[{ type: "user", text: "q" }, { type: "assistant", text }]}
    working={working} empty={empty} onCopyReply={onCopyReply} />));
}

test("growing and completed replies retain earlier words, code and selection across block boundaries", () => {
  const source = "# Result\n\nRead these **words**.\n\n```ts\nconst result = 1;\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nTail";
  paint(source);
  const heading = appRoot().querySelector(".agent-md h1")!;
  const paragraph = appRoot().querySelector(".agent-md p")!;
  const pre = appRoot().querySelector(".agent-md pre")!;
  const table = appRoot().querySelector(".agent-md table")!;
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(heading.firstChild!, 0);
  range.setEnd(paragraph.lastChild!, 1);
  selection.addRange(range);
  const selected = selection.toString();
  const copied: string[] = [];
  const copy = (value: string): void => { copied.push(value); };
  for (const tail of [" grows", " grows\n\nNext **word", " grows\n\nNext **words**.\n\nEnd"]) {
    paint(source + tail, true, copy);
    expectSameNode(appRoot().querySelector(".agent-md h1"), heading);
    expectSameNode(appRoot().querySelector(".agent-md p"), paragraph);
    expectSameNode(appRoot().querySelector(".agent-md pre"), pre);
    expectSameNode(appRoot().querySelector(".agent-md table"), table);
    expect(selection.toString()).toBe(selected);
  }
  const final = source + " grows\n\nNext **words**.\n\nEnd";
  paint(final, false, copy);
  expectSameNode(appRoot().querySelector(".agent-md h1"), heading);
  expectSameNode(appRoot().querySelector(".agent-md table"), table);
  expect(selection.toString()).toBe(selected);
  expect(appRoot().querySelectorAll(".md-copy")).toHaveLength(1);
  act(() => appRoot().querySelector<HTMLButtonElement>(".md-copy")!.click());
  act(() => appRoot().querySelector<HTMLButtonElement>(".agent-reply-copy")!.click());
  expect(copied).toEqual(["const result = 1;", final]);
  paint(final, false, copy);
  expectSameNode(appRoot().querySelector(".agent-md pre"), pre);
  expect(appRoot().querySelectorAll(".md-copy")).toHaveLength(1);
});

test("new definitions and edits update earlier blocks instead of leaving stale text or links", () => {
  const source = "[ref]\n\nMiddle\n\nEnd";
  paint(source);
  expect(appRoot().querySelector(".agent-md a")).toBeNull();
  paint(`${source}\n\n[ref]: https://example.com`);
  expect(appRoot().querySelector(".agent-md a")?.getAttribute("href")).toBe("https://example.com");
  paint("# Replacement\n\n<script>alert(1)</script>\n\nEnd");
  expect(appRoot().querySelector(".agent-md h1")?.textContent).toBe("Replacement");
  expect(appRoot().querySelector(".agent-md a,.agent-md script")).toBeNull();
  paint("");
  expect(appRoot().querySelector(".agent-md")).toBeNull();
});

test("completion preserves the selected code and its backward direction when adding copy controls", () => {
  const source = "# Heading\n\n```ts\nconst result = 1;\n```\n\nTail";
  const copy = (): void => {};
  paint(source, true, copy);
  const code = appRoot().querySelector(".agent-md pre code")!.firstChild!;
  const selection = window.getSelection()!;
  selection.setBaseAndExtent(code, 12, code, 0);
  const selected = selection.toString();
  paint(source, false, copy);
  expect(selection.toString()).toBe(selected);
  expectSameNode(selection.anchorNode, code);
  expectSameNode(selection.focusNode, code);
  expect([selection.anchorOffset, selection.focusOffset]).toEqual([12, 0]);
});
