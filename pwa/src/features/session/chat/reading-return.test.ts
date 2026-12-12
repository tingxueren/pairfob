import { expect, test } from "bun:test";
import { act } from "react";
import {
  app, bootAgentChat, live, SEED_ITEMS, setLive, setTrace, trace, useAgentChatNavFixture,
} from "../../../../test-support/agent-chat-nav";
import type { AgentTracePage } from "../../../lib/operations";
import type { LiveSession } from "../../../lib/protocol/client";
import { adoptReadingPlaces, pendingReadingPlace, readingAnchorId, readingPlaces } from "../../../lib/agent-trace-cache";

const { currentAgentTraceOwnerKey, jumpToLatest, patchAgentChat, refreshAgentTrace, resumeReading,
  retireAgentTraceRefreshes, submitAgentPrompt } = await import("./agent-chat-controller");
const { dismissReadingReturn } = await import("./reading-return");
const { bumpViewIncarnation } = await import("../drafts/compose-drafts");

useAgentChatNavFixture();

const earlier: AgentTracePage = { items: SEED_ITEMS, nextCursor: null, truncated: false };
const recent: AgentTracePage = {
  items: [{ type: "user", text: "newer" }, { type: "assistant", text: "the latest update" }],
  nextCursor: "previous", truncated: false,
};

function returned(older: (cursor: string) => Promise<AgentTracePage>, draft = "") {
  bootAgentChat(draft);
  const anchor = app.querySelector<HTMLElement>("[data-trace-anchor]")!.dataset.traceAnchor!;
  setLive({
    ...live(),
    agentTrace: async (_paneId: string, cursor: string | null) => cursor ? older(cursor) : recent,
  } as LiveSession);
  const ownerKey = currentAgentTraceOwnerKey();
  adoptReadingPlaces([{ ownerKey, anchorId: readingAnchorId(anchor), ordinal: 0, offset: -12, unread: true }]);
  setTrace({ agentTraceItems: recent.items, agentTraceSig: JSON.stringify(recent.items),
    agentTraceTail: recent.items.length, agentTraceNext: recent.nextCursor });
  expect(patchAgentChat({ follow: true })).toBeTrue();
  expect(trace().readingReturn?.phase).toBe("offer");
  return ownerKey;
}

test("a poll and a second computer switch preserve a missed anchor until an explicit read", async () => {
  const calls: string[] = [];
  await act(async () => {
    const owner = returned(async cursor => { calls.push(cursor); return earlier; });
    await refreshAgentTrace();
    expect(calls).toEqual([]);
    expect(readingPlaces().map(v => v.ownerKey)).toContain(owner);
    expect(app.querySelector(".agent-find-place")?.textContent).toContain("回到上次阅读");
    await resumeReading();
    expect(calls).toEqual(["previous"]);
    expect(trace().readingReturn).toBeNull();
    expect(trace().agentTraceFollow).toBeFalse();
    expect(trace().agentTraceUnread).toBeTrue();
    expect(pendingReadingPlace(owner)).toBeUndefined();
  });
});

test("one page per tap, including history without a match and a stalled cursor", async () => {
  const calls: string[] = [];
  await act(async () => {
    const owner = returned(async cursor => {
      calls.push(cursor);
      return { items: [{ type: "user", text: "another turn" }], nextCursor: "more", truncated: false };
    });
    await resumeReading();
    expect(calls).toEqual(["previous"]);
    expect(trace().readingReturn?.phase).toBe("more");
    await resumeReading();
    expect(calls).toEqual(["previous", "more"]);
    expect(trace().readingReturn?.phase).toBe("missing");
    expect(pendingReadingPlace(owner)).toBeUndefined();
    expect(trace().agentTraceFollow).toBeTrue();
    jumpToLatest();
    expect(trace().readingReturn).toBeNull();
  });
});

test("offline leaves the anchor in place for an explicit retry after reconnect", async () => {
  let calls = 0;
  let online = false;
  await act(async () => {
    const owner = returned(async () => { calls++; return earlier; });
    setLive({ ...live(), isConnected: () => online,
      agentTrace: async () => { calls++; return earlier; } } as LiveSession);
    await resumeReading();
    expect(trace().readingReturn?.phase).toBe("retry");
    expect(pendingReadingPlace(owner)).toBeDefined();
    expect(calls).toBe(0);
    online = true;
    await resumeReading();
    expect(calls).toBe(1);
    expect(trace().agentTraceFollow).toBeFalse();
  });
});

test("a failed older read can be retried but never retries itself", async () => {
  let calls = 0;
  await act(async () => {
    returned(async () => {
      if (++calls === 1) throw new Error("network test");
      return earlier;
    });
    await resumeReading();
    expect(trace().readingReturn?.phase).toBe("retry");
    expect(calls).toBe(1);
    await resumeReading();
    expect(calls).toBe(2);
    expect(trace().agentTraceFollow).toBeFalse();
  });
});

for (const reason of ["latest", "scroll", "retire", "replace", "remount"]) {
  test("late or repeated taps do not scroll after " + reason, async () => {
    let finish!: (page: AgentTracePage) => void;
    let calls = 0;
    await act(async () => {
      returned(() => {
        calls++;
        return new Promise<AgentTracePage>(resolve => { finish = resolve; });
      });
      const first = resumeReading();
      await resumeReading();
      expect(calls).toBe(1);
      if (reason === "latest") jumpToLatest();
      if (reason === "scroll") dismissReadingReturn();
      if (reason === "retire") retireAgentTraceRefreshes();
      if (reason === "replace") setLive(live());
      if (reason === "remount") bumpViewIncarnation();
      finish(earlier);
      await first;
      expect(trace().agentTraceFollow).toBeTrue();
      expect(trace().readingReturn?.phase).not.toBe("loading");
    });
  });
}

test("sending a new prompt retires the invitation", async () => {
  await act(async () => {
    const owner = returned(async () => earlier, "start a new turn");
    expect(await submitAgentPrompt()).toBe("sent");
    expect(trace().readingReturn).toBeNull();
    expect(pendingReadingPlace(owner)).toBeUndefined();
  });
});
