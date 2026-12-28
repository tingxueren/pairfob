import { expect, test } from "bun:test";
import { afterWriteBatch, scheduleTerminalWrite } from "./full-terminal-writes";

test("a parse batch follows its last cursor before paint without waiting for a quiet stream", async () => {
  const writer = {};
  const calls: number[] = [];
  for (let index = 0; index < 8; index++) afterWriteBatch(writer, () => calls.push(index));
  await Promise.resolve();
  expect(calls).toEqual([7]);
  afterWriteBatch(writer, () => calls.push(8));
  await Promise.resolve();
  expect(calls).toEqual([7, 8]);
});

test("only resets wait for in-flight writes; a retired stream cannot reset its successor", () => {
  const writer = {};
  const calls: string[] = [];
  const completions: Array<() => void> = [];
  let version = 1;
  function send(name: string, full = false) {
    const owner = version;
    scheduleTerminalWrite(writer, {
      full, current: () => owner === version,
      apply(done) { calls.push(name); completions.push(done); },
      failed(error) { throw error; },
    });
  }
  send("first"); send("second"); send("obsolete", true);
  version++;
  send("snapshot", true); send("delta"); send("next", true);
  expect(calls).toEqual(["first", "second"]);
  completions.shift()!();
  expect(calls).toHaveLength(2);
  completions.shift()!();
  expect(calls).toEqual(["first", "second", "snapshot", "delta"]);
  completions.shift()!(); completions.shift()!();
  expect(calls.at(-1)).toBe("next");
});
