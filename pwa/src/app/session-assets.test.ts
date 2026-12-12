import { expect, test } from "bun:test";
import { ensureSessionFiles, SessionAssetsUnavailable } from "./session-assets";

const js = "/assets/connected-runtime-b321.js";
const css = "/assets/session-22.css";
const list = js + " " + css;
const miss = async () => undefined;
const script = () => new Response("export {}", { headers: { "content-type": "application/javascript; charset=utf-8" } });
const style = () => new Response(":root {}", { headers: { "content-type": "text/css" } });

test("check only missing session files, with no network on a warm start", async () => {
  const reads: string[] = [];
  const read = async (file: RequestInfo | URL, init?: RequestInit) => {
    reads.push(String(file));
    expect(init?.mode).toBe("same-origin");
    return style();
  };
  await ensureSessionFiles(list, read, async file => file === css ? style() : script());
  expect(reads).toEqual([]);
  await ensureSessionFiles(list + " " + css, read, async file => file === js ? script() : undefined);
  expect(reads).toEqual([css]);
});

test("a failed read is retryable in this window, even when Cache Storage is unavailable", async () => {
  let attempts = 0;
  const denied = async () => { throw new Error("Quota exceeded"); };
  const read = async () => ++attempts === 1 ? new Response(null, { status: 503 }) : script();
  await expect(ensureSessionFiles(js, read, denied)).rejects.toBeInstanceOf(SessionAssetsUnavailable);
  await ensureSessionFiles(js, read, denied);
  expect(attempts).toBe(2);
});

test("a login page, swapped types, network errors and interrupted response bodies never count as ready", async () => {
  for (const read of [
    async () => new Response("Offline", { headers: { "content-type": "text/html" } }),
    async () => new Response("", { headers: { "content-type": "text/javascript" } }),
    async () => new Response("partial", { status: 206, headers: { "content-type": "text/javascript" } }),
    async () => style(),
    async () => { throw new TypeError("Offline"); },
    async () => {
      const response = script();
      response.arrayBuffer = async () => { throw new TypeError("Interrupted"); };
      return response;
    },
  ]) {
    await expect(ensureSessionFiles(js, read, async () => style())).rejects.toBeInstanceOf(SessionAssetsUnavailable);
  }
  await expect(ensureSessionFiles(css, async () => script(), miss)).rejects.toBeInstanceOf(SessionAssetsUnavailable);
});

test("a stalled cache or read has a deadline and pending downloads are aborted", async () => {
  const signals: AbortSignal[] = [];
  const stuck = () => new Promise<Response>(() => {});
  await expect(ensureSessionFiles(js, async () => script(), stuck, 10)).rejects.toBeInstanceOf(SessionAssetsUnavailable);
  await expect(ensureSessionFiles(list, async (_, init) => {
    signals.push(init!.signal!);
    return stuck();
  }, miss, 10)).rejects.toBeInstanceOf(SessionAssetsUnavailable);
  expect(signals).toHaveLength(2);
  expect(signals.every(signal => signal.aborted)).toBe(true);
});

test("invalid manifests cannot issue any reads or probe private endpoints", async () => {
  let reads = 0;
  const read = async () => { reads++; return script(); };
  for (const file of ["/api/config", "/assets/../login.js", "//host/assets/main.js", "/assets/a.js?token", "/assets/a.json"]) {
    await expect(ensureSessionFiles(js + " " + file, read, read)).rejects.toThrow("Invalid session asset list");
  }
  expect(reads).toBe(0);
});
