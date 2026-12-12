import { expect, test } from "bun:test";
import { earlyOriginRequest, readOriginText } from "./origin-request";
import { HTTP_REQUEST_TIMEOUT_MS, RequestDeadlineExceeded, type FetchLike } from "./request-deadline";

const origin = "https://example.org";

test("boot claims a pending web config once, and a retry performs its own live read", async () => {
  const calls: string[] = [];
  let finish!: (response: Response) => void;
  const read: FetchLike = async (url, init) => {
    calls.push(String(init?.cache) + " " + url);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    if (calls.length > 1) return new Response("retry");
    return await new Promise(resolve => { finish = resolve; });
  };
  const claim = earlyOriginRequest(read, origin);
  expect(calls).toEqual(["no-store https://example.org/api/config"]);
  const first = claim(read, origin);
  expect(calls.length).toBe(1);
  finish(new Response("first"));
  expect(await first).toBe("first");
  expect(await claim(read, origin)).toBe("retry");
  expect(calls).toHaveLength(2);
});

test("an early failure remains observable and does not poison the next read", async () => {
  let calls = 0;
  const read: FetchLike = async () => {
    if (!calls++) throw new TypeError("offline");
    return new Response("online");
  };
  const claim = earlyOriginRequest(read, origin);
  await new Promise(resolve => setTimeout(resolve, 0));
  await expect(claim(read, origin)).rejects.toThrow("offline");
  expect(await claim(read, origin)).toBe("online");
  expect(calls).toBe(2);
});

test("a late boot, a changed relay or a different reader cannot reuse the speculative response", async () => {
  for (const change of ["deadline", "clock", "relay", "fetch"]) {
    let now = 100;
    let calls = 0;
    const first: FetchLike = async input => new Response(String(++calls) + " " + input);
    const claim = earlyOriginRequest(first, origin, () => now);
    if (change === "deadline") now += HTTP_REQUEST_TIMEOUT_MS;
    if (change === "clock") now--;
    const reader: FetchLike = change === "fetch" ? (...args) => first(...args) : first;
    const target = change === "relay" ? "https://second.example.org" : origin;
    expect(await claim(reader, target)).toBe("2 " + target + "/api/config");
    expect(await claim(first, origin)).toBe("3 " + origin + "/api/config");
  }
});

test("receiving headers does not release a stalled config body from its deadline", async () => {
  let aborted = false;
  const read: FetchLike = async (_url, init) => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"protocol":'));
        init!.signal!.addEventListener("abort", () => {
          aborted = true;
          controller.error(init!.signal!.reason);
        }, { once: true });
      },
    });
    return new Response(stream);
  };
  await expect(readOriginText(read, origin, 5)).rejects.toBeInstanceOf(RequestDeadlineExceeded);
  expect(aborted).toBeTrue();
});
