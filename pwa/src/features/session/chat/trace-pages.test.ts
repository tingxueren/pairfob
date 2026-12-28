import { beforeEach, expect, test } from "bun:test";
import type { AgentTraceItem, AgentTracePage } from "../../../lib/operations";
import { applyTracePage } from "./trace-pages";
import { chatSnapshot, resetTrace, setPendingTurn } from "./trace-store";

function turns(first: number, last: number): AgentTraceItem[] {
  return Array.from({ length: last - first + 1 }, (_, index) => [
    { type: "user" as const, text: `Question ${first + index}` },
    { type: "assistant" as const, text: `Answer ${first + index}` },
  ]).flat();
}

function page(items: AgentTraceItem[], nextCursor: string | null = "older"): AgentTracePage {
  return { items, nextCursor, truncated: false };
}

beforeEach(resetTrace);

for (const size of [25, 100]) {
  test(`a rolling ${size}-turn tail keeps loaded history across new turns`, () => {
    const first = 221 - size;
    applyTracePage(page(turns(first, 220)), false);
    applyTracePage(page(turns(first - 100, first - 1), "oldest"), true);
    applyTracePage(page(turns(first + 1, 221)), false);
    expect(chatSnapshot().agentTraceItems).toEqual(turns(first - 100, 221));
    expect(chatSnapshot().agentTraceTail).toBe(size * 2);
    expect(chatSnapshot().agentTraceNext).toBe("oldest");
    applyTracePage(page(turns(first + 4, 224)), false);
    expect(chatSnapshot().agentTraceItems).toEqual(turns(first - 100, 224));
    applyTracePage(page(turns(1, first - 101), null), true);
    expect(chatSnapshot().agentTraceItems).toEqual(turns(1, 224));
  });
}

test("a larger tail overlaps the retained prefix only once", () => {
  applyTracePage(page(turns(196, 220)), false);
  applyTracePage(page(turns(96, 195)), true);
  applyTracePage(page(turns(121, 220)), false);
  expect(chatSnapshot().agentTraceItems).toEqual(turns(96, 220));
});

test("a growing last reply and new tool steps retain the loaded prefix", () => {
  const base = turns(8, 10);
  base[base.length - 1].text = "Answer";
  applyTracePage(page(base), false);
  applyTracePage(page(turns(1, 7)), true);
  const next = [...turns(9, 10), { type: "tool" as const, name: "read", detailRef: "stable-detail" }];
  applyTracePage(page(next), false);
  expect(chatSnapshot().agentTraceItems).toEqual([...turns(1, 10), next.at(-1)!]);
});

test("an unrelated branch with the same prompt drops the old prefix", () => {
  applyTracePage(page(turns(3, 5)), false);
  applyTracePage(page(turns(1, 2)), true);
  const next = [{ type: "user" as const, text: "Question 5" }, { type: "assistant" as const, text: "Different branch" }];
  applyTracePage(page(next, "branch"), false);
  expect(chatSnapshot().agentTraceItems).toEqual(next);
  expect(chatSnapshot().agentTraceNext).toBe("branch");
});

test("a repeated owning prompt keeps earlier tools while the latest tool output changes", () => {
  const prompt: AgentTraceItem = { type: "user", text: "owning prompt" };
  const latest: AgentTraceItem = { type: "tool", name: "Latest", output: "old" };
  const early: AgentTraceItem = { type: "tool", name: "Early", output: "early" };
  applyTracePage(page([prompt, latest]), false);
  applyTracePage(page([prompt, early], null), true);
  const updated = { ...latest, output: "new" };
  applyTracePage(page([prompt, updated]), false);
  expect(chatSnapshot().agentTraceItems).toEqual([prompt, early, updated]);
  expect(chatSnapshot().agentTraceNext).toBeNull();
});

test("repeated prompts and empty markers cannot prove continuity", () => {
  const repeated: AgentTraceItem[] = [{ type: "user", text: "continue" }, { type: "compaction", text: "" }];
  applyTracePage(page(repeated), false);
  applyTracePage(page(turns(1, 2)), true);
  applyTracePage(page([...repeated, { type: "user", text: "continue" }], "fresh"), false);
  expect(chatSnapshot().agentTraceItems).toHaveLength(3);
  expect(chatSnapshot().agentTraceNext).toBe("fresh");
});

test("a complete reset remains authoritative and an identical refresh publishes nothing", () => {
  applyTracePage(page(turns(3, 5)), false);
  applyTracePage(page(turns(1, 2)), true);
  expect(applyTracePage(page(turns(6, 6), null), false)).toBeTrue();
  expect(chatSnapshot().agentTraceItems).toEqual(turns(6, 6));
  const snapshot = chatSnapshot();
  expect(applyTracePage(page(turns(6, 6), null), false)).toBeFalse();
  expect(chatSnapshot()).toBe(snapshot);
});

test("a repeated question and identical reply do not identify a branch", () => {
  const repeated = turns(1, 1);
  applyTracePage(page(repeated), false);
  applyTracePage(page([...repeated, ...turns(2, 2)]), true);
  const incoming = [...repeated, ...turns(3, 3)];
  applyTracePage(page(incoming, "fresh"), false);
  expect(chatSnapshot().agentTraceItems).toEqual(incoming);
  expect(chatSnapshot().agentTraceNext).toBe("fresh");
});

test("losing an optional timestamp does not prove another identical prompt arrived", () => {
  const prior = turns(1, 1);
  setPendingTurn("Question 1", [{ ...prior[0], at: 123 }, prior[1]]);
  applyTracePage(page(prior), false);
  expect(chatSnapshot().agentTracePending).toBe("Question 1");
  applyTracePage(page([...prior, ...prior]), false);
  expect(chatSnapshot().agentTracePending).toBe("");
});

test("a newly recorded prompt absorbs its optimistic duplicate", () => {
  applyTracePage(page(turns(1, 3)), false);
  setPendingTurn("Question 4", turns(1, 3));
  applyTracePage(page(turns(2, 4)), false);
  expect(chatSnapshot().agentTracePending).toBe("");
});
