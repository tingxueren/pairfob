import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";

const stored: string[] = [];
let version: string | undefined;
let saving: Promise<void> | undefined;
let deletes: string[] = [];
let generation = "on";
mock.module("./draft-settings", () => ({
  activeDraftGeneration: () => generation,
  draftFailure() { throw new Error("unexpected draft failure"); },
}));
mock.module("../../../lib/draft-storage", () => ({
  DRAFT_LIMIT: 32,
  configuredGeneration: () => generation,
  draftEpoch: () => 1,
}));
mock.module("../../../lib/draft-vault", () => ({
  draftAddress: async () => ({}),
  saveSealedDraft: async (_: unknown, text: string, _current: unknown, expected?: string) => {
    if (expected && expected !== version) return null;
    stored.push(text);
    version = `version:${text}`;
    if (saving) await saving;
    return `version:${text}`;
  },
  eraseSealedDraft: async (_: unknown, expected: string) => {
    deletes.push(expected);
    if (expected === version) stored.push("");
  },
}));

const { targetFor, queueDraft, flushDraft } = await import("./draft-queue");
const target = (identity = generation) => targetFor({
  identity, daemonId: "computer", deviceId: "phone", paneId: "pane", agentConfirmed: false,
}, "guided", generation);

let time: number;
let restoreClock: () => void;
beforeEach(() => {
  generation = crypto.randomUUID();
  version = undefined;
  saving = undefined;
  deletes = [];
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
  for (let step = 0; step < 8; step++) await Promise.resolve();
}

test("clear compares only the last owned version and skips an unowned record", async () => {
  const item = target();
  queueDraft(item, "local");
  await advance(0);
  version = "another-tab";
  queueDraft(item, "stale replacement");
  flushDraft(item);
  await advance(0);
  expect(item.version).toBe("version:local");
  expect(version).toBe("another-tab");
  queueDraft(item, "");
  await advance(0);
  queueDraft(target(), "");
  await advance(0);
  expect(deletes).toEqual(["version:local"]);
  expect(stored).toEqual(["local"]);
});

test("clear waits for the receipt of a write already committing", async () => {
  const item = target();
  const commit = Promise.withResolvers<void>();
  saving = commit.promise;
  queueDraft(item, "sent");
  await advance(0);
  queueDraft(item, "");
  await advance(0);
  expect(deletes).toEqual([]);
  commit.resolve();
  await advance(0);
  expect(deletes).toEqual(["version:sent"]);
  expect(stored).toEqual(["sent", ""]);
});

test("remounting the same editor keeps its own receipt for a later send", async () => {
  queueDraft(target(), "kept across views");
  await advance(0);
  for (let index = 0; index < 64; index++) target(`empty:${index}`);
  queueDraft(target(), "");
  await advance(0);
  expect(deletes).toEqual(["version:kept across views"]);
  expect(stored).toEqual(["kept across views", ""]);
});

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
