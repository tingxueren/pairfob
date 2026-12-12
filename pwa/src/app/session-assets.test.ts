import { expect, test } from "bun:test";
import {
  ensureSessionFiles, INSTALL_SHELL_CACHE, primeSessionScript, SessionAssetsUnavailable, shareWithInstallingWorker,
} from "./session-assets";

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

test("only a complete, direct same-origin response can cross the installation boundary", async () => {
  const copies = new Map<string, Response>();
  const basic = () => Object.defineProperty(script(), "type", { value: "basic" });
  await ensureSessionFiles(js, async () => script(), miss, 500, copies);
  await ensureSessionFiles(js, async () => Object.defineProperty(basic(), "redirected", { value: true }), miss, 500, copies);
  const partial = basic();
  partial.arrayBuffer = async () => { throw new Error("truncated"); };
  await expect(ensureSessionFiles(js, async () => partial, miss, 500, copies)).rejects.toBeInstanceOf(SessionAssetsUnavailable);
  expect(copies.size).toBe(0);
  await ensureSessionFiles(js, async () => basic(), miss, 500, copies);
  expect([...copies.keys()]).toEqual([js]);
  expect(await copies.get(js)!.text()).toBe("export {}");
});

function takeover() {
  let changed: (() => void) | undefined;
  const workers = {
    controller: null as null | object,
    addEventListener(type: string, handler: () => void) {
      if (type === "controllerchange") changed = handler;
    },
    removeEventListener(type: string, handler: () => void) {
      if (type === "controllerchange" && handler === changed) changed = undefined;
    },
  };
  return {
    workers: workers as unknown as ServiceWorkerContainer,
    listening: () => Boolean(changed),
    claim() { workers.controller = {}; changed?.(); },
  };
}

test("one installation shares the worker cache and waits for both control and the write", async () => {
  const worker = await Bun.file(new URL("../../public/sw.js", import.meta.url)).text();
  expect(worker).toContain(`const CACHE = "${INSTALL_SHELL_CACHE}"`);
  const page = takeover();
  const written: string[] = [];
  let cacheName = "";
  let finish!: () => void;
  const saving = new Promise<void>(resolve => { finish = resolve; });
  const storage = { open: async (name: string) => {
    cacheName = name;
    return { put: async (file: string) => { written.push(file); await saving; } };
  } } as unknown as CacheStorage;
  let done = false;
  const result = shareWithInstallingWorker(page.workers, new Map([[js, script()]]), storage, 1000).then(() => { done = true; });
  page.claim();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(cacheName).toBe(INSTALL_SHELL_CACHE);
  expect(written).toEqual([js]);
  expect(done).toBeFalse();
  finish();
  await result;
  expect(page.listening()).toBeFalse();
});

test("a fast cache write cannot start imports before the installing worker takes control", async () => {
  const page = takeover();
  const saved: string[] = [];
  const storage = {
    open: async () => ({ put: async (file: string) => { saved.push(file); } }),
  } as unknown as CacheStorage;
  let importing = false;
  const result = shareWithInstallingWorker(page.workers, new Map([[js, script()]]), storage, 1000)
    .then(() => { importing = true; });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(saved).toEqual([js]);
  expect(page.listening()).toBeTrue();
  expect(importing).toBeFalse();
  page.claim();
  await result;
  expect(importing).toBeTrue();
  expect(page.listening()).toBeFalse();
});

test("an absent controller, a stuck write or denied storage never strands the live page", async () => {
  for (const open of [
    async () => ({ put: async () => undefined }),
    async () => ({ put: () => new Promise(() => {}) }),
    async () => { throw new Error("Storage unavailable"); },
  ]) {
    const page = takeover();
    await shareWithInstallingWorker(page.workers, new Map([[js, script()]]), { open } as unknown as CacheStorage, 8);
    expect(page.listening()).toBeFalse();
  }
});

test("a cold session claims exactly one low-priority same-origin request and never reuses it on retry", async () => {
  const reads: string[] = [];
  const read = async (path: RequestInfo | URL, init?: RequestInit) => {
    if (!reads.length) {
      expect(init?.mode).toBe("same-origin");
      expect(init?.priority).toBe("low");
    }
    reads.push(String(path));
    return path === js ? script() : style();
  };
  const claim = primeSessionScript(list, read)!;
  expect(reads).toEqual([js]);
  const first = claim(list)!;
  await ensureSessionFiles(list, first.read, miss);
  first.release();
  expect(reads).toEqual([js, css]);
  expect(claim(list)).toBeUndefined();
  await ensureSessionFiles(list, read, miss);
  expect(reads).toEqual([js, css, js, css]);
});

test("bad or changed hints, unused reads and expired pages cannot feed a later boot", async () => {
  const signals: AbortSignal[] = [];
  const read = async (_: RequestInfo | URL, init?: RequestInit) => {
    signals.push(init!.signal!);
    return script();
  };
  for (const hint of ["", css, "https://other.test" + js, js + " /api/config", js + "?v=1"]) {
    expect(primeSessionScript(hint, read)).toBeUndefined();
  }
  expect(signals).toHaveLength(0);
  expect(primeSessionScript(list, read)!(js)).toBeUndefined();
  const skipped = primeSessionScript(list, read)!(list)!;
  await ensureSessionFiles(list, skipped.read, async path => path === js ? script() : style());
  skipped.release();
  const stale = primeSessionScript(list, read, 1)!;
  await new Promise(resolve => setTimeout(resolve, 15));
  expect(stale(list)).toBeUndefined();
  expect(signals.map(s => s.aborted)).toEqual([true, true, true]);
});

test("an early portal, interruption or stalled body still goes through the session file checks", async () => {
  for (const response of [async () => new Response("<html>Sign in</html>"), async () => { throw new Error("offline"); }]) {
    const first = primeSessionScript(js, response)!(js)!;
    await expect(ensureSessionFiles(js, first.read, miss)).rejects.toBeInstanceOf(SessionAssetsUnavailable);
    first.release();
  }
  let stopped = false;
  const stalled = primeSessionScript(js, async (_, options) => {
    const value = script();
    value.arrayBuffer = () => new Promise<ArrayBuffer>((_, reject) => {
      options?.signal?.addEventListener("abort", () => { stopped = true; reject(Error("interrupted")); });
    });
    return value;
  })!(js)!;
  await expect(ensureSessionFiles(js, stalled.read, miss, 15)).rejects.toBeInstanceOf(SessionAssetsUnavailable);
  expect(stopped).toBeTrue();
});
