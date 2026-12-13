import { expect, test } from "bun:test";
import { act } from "react";
import { bootAgentChat, live, setLive, setTrace, trace, useAgentChatNavFixture } from "../../../../test-support/agent-chat-nav";
import type { AgentTracePage } from "../../../lib/operations";
import { refreshAgentTrace, retireAgentTraceRefreshes } from "./agent-chat-controller";

useAgentChatNavFixture();

const page = (text: string, nextCursor: string | null = null): AgentTracePage => ({
  items: [{ type: "user", text: "A unique question" }, { type: "assistant", text }], nextCursor, truncated: false,
});

for (const invalidations of [0, 3]) {
  test(`initial readers share a request with ${invalidations} later invalidations`, async () => {
    bootAgentChat("keep my draft");
    retireAgentTraceRefreshes();
    let reads = 0;
    let finish!: (value: AgentTracePage) => void;
    let initial!: Promise<boolean>;
    const requests: Promise<boolean>[] = [];
    await act(async () => {
      setLive({ ...live(), agentTrace: async () => {
        reads += 1;
        return reads === 1 ? await new Promise(resolve => { finish = resolve; }) : page("Latest progress");
      } });
      setTrace({ agentTraceItems: [], agentTraceLoadState: "cold", agentTraceNext: null, agentTraceTail: 0, agentTraceSig: "" });
      initial = refreshAgentTrace(false, "initial");
      requests.push(refreshAgentTrace(false, "initial"));
      for (let index = 0; index < invalidations; index += 1) requests.push(refreshAgentTrace());
    });
    expect(reads).toBe(1);
    await act(async () => { finish(page("First content")); await Promise.all([initial, ...requests]); });
    expect(reads).toBe(invalidations ? 2 : 1);
    expect(trace().agentTraceItems.at(-1)?.text).toBe(invalidations ? "Latest progress" : "First content");
  });
}

test("a tail starts small and older context uses the larger page", async () => {
  bootAgentChat();
  retireAgentTraceRefreshes();
  const requests: Array<[string | null | undefined, number | undefined]> = [];
  await act(async () => {
    setLive({ ...live(), agentTrace: async (_paneId, cursor, limit) => {
      requests.push([cursor, limit]);
      return cursor ? page("Older content") : { items: [{ type: "assistant", text: "Latest content" }], nextCursor: "older", truncated: false };
    } });
    setTrace({ agentTraceItems: [], agentTraceLoadState: "cold", agentTraceNext: null, agentTraceTail: 0, agentTraceSig: "" });
    await refreshAgentTrace(false, "initial");
  });
  expect(requests).toEqual([[null, 50], ["older", 200]]);
  expect(trace().agentTraceItems.at(-1)?.text).toBe("Latest content");
});
