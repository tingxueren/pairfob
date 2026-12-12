import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";

const stored: string[] = [];
let generation = "on";
mock.module("./draft-settings", () => ({
  activeDraftGeneration: () => generation,
  draftFailure() { throw new Error("unexpected draft failure"); },
}));
mock.module("../../../lib/draft-storage", () => ({
  configuredGeneration: () => generation,
  draftEpoch: () => 1,
}));
mock.module("../../../lib/draft-vault", () => ({
  draftAddress: async () => ({}),
  saveSealedDraft: async (_: unknown, text: string) => { stored.push(text); },
  eraseSealedDraft: async () => { stored.push(""); },
}));

const { targetFor, queueDraft, flushDraft } = await import("./draft-queue");
const target = () => targetFor({
  identity: "identity", daemonId: "computer", deviceId: "phone", paneId: "pane", agentConfirmed: false,
}, "guided", generation);

let time: number;
let restoreClock: () => void;
beforeEach(() => {
  generation = "on";
  stored.length = 0;
  time = 1000;
  jest.useFakeTimers();
  const clock = spyOn(performance, "now").mockImplementation(() => time);
  restoreClock = () => clock.mockRestore();
});
afterEach(() => {
  restoreClock();
  jest.useRealTimers();
});

async function advance(ms: number): Promise<void> {
  time += ms;
  jest.advanceTimersByTime(ms);
  // Flush the address and write promises without advancing the timers.
  await Promise.resolve();
  await Promise.resolve();
}

test("the first edit does not require a pause, and the last edit wins a short burst", async () => {
  const item = target();
  queueDraft(item, "a");
  await advance(0);
  expect(stored).toEqual(["a"]);
  queueDraft(item, "ab");
  await advance(90);
  queueDraft(item, "abc");
  await advance(199);
  expect(stored).toEqual(["a"]);
  await advance(1);
  expect(stored).toEqual(["a", "abc"]);
});

test("a duplicate input following compositionend cannot defer the first commit", async () => {
  const item = target();
  queueDraft(item, "中文");
  queueDraft(item, "中文");
  await advance(0);
  expect(stored).toEqual(["中文"]);
  await advance(600);
  expect(stored).toEqual(["中文"]);
});

test("continuous typing gets a checkpoint even without a pause or a hide event", async () => {
  const item = target();
  queueDraft(item, "0");
  await advance(0);
  for (let i = 1; i <= 5; i++) {
    await advance(100);
    queueDraft(item, String(i));
  }
  expect(stored).toEqual(["0"]);
  await advance(100);
  expect(stored).toEqual(["0", "5"]);
  queueDraft(item, "6");
  flushDraft(item);
  await advance(0);
  expect(stored).toEqual(["0", "5", "6"]);
});

test("clear cancels the pending write, and disabling prevents an in-flight edit", async () => {
  const item = target();
  queueDraft(item, "typing");
  await advance(0);
  queueDraft(item, "last word");
  queueDraft(item, "");
  await advance(0);
  expect(stored).toEqual(["typing", ""]);
  queueDraft(item, "next prompt");
  await advance(0);
  expect(stored.at(-1)).toBe("next prompt");
  await advance(700);
  queueDraft(item, "revoked");
  generation = "";
  await advance(1000);
  expect(stored).toEqual(["typing", "", "next prompt"]);
});
