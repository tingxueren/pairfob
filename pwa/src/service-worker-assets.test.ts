import { expect, test } from "bun:test";

const source = await Bun.file(new URL("../public/sw.js", import.meta.url)).text();
const origin = "https://pairfob.com";
const graphURL = "/assets/pwa-assets-0123456789abcdef.json";
const html = `<script src="/assets/app-a.js"></script><meta name="pairfob-assets" content="${graphURL}" />`;
const graph = {
  schema: 1,
  startup: ["/assets/app-a.js", "/assets/base-b.css"],
  chunks: {
    "/assets/app-a.js": ["/assets/app-a.js", "/assets/base-b.css"],
    "/assets/session-c.js": ["/assets/app-a.js", "/assets/base-b.css", "/assets/session-c.js", "/assets/session-c.css"],
  },
};
function basic(body: string, type = "text/html"): Response {
  const response = new Response(body, { headers: { "content-type": type } });
  // Native SW fetches are basic; Node's synthetic Responses have type default.
  Object.defineProperty(response, "type", { value: "basic" });
  return response;
}
// Response.clone() in the test runtime loses the synthetic own property.
// A same-origin browser cache retains its basic response type.
function stored(response?: Response): Response | undefined {
  if (!response) return;
  const copy = response.clone();
  Object.defineProperty(copy, "type", { value: response.type });
  return copy;
}
function harness(quota = false) {
  const cached = new Map<string, Response>();
  const previous = new Map<string, Response>();
  const network = new Map<string, string>([
    [graphURL, JSON.stringify(graph)], ["/assets/app-a.js", "app"], ["/assets/base-b.css", "base"],
    ["/assets/session-c.js", "session"], ["/assets/session-c.css", "session styles"],
  ]);
  const requests: string[] = [];
  const key = (request: string | Request) => new URL(typeof request === "string" ? request : request.url, origin).pathname;
  const cache = {
    match: async (request: string | Request) => stored(cached.get(key(request))),
    put: async (request: string | Request, response: Response) => {
      if (quota && key(request).endsWith(".js")) throw new DOMException("Full", "QuotaExceededError");
      cached.set(key(request), stored(response)!);
    },
    keys: async () => [...cached.keys()].map(path => new Request(origin + path)),
  };
  const read = async (request: string | Request) => {
    const path = key(request);
    requests.push(path);
    if (!network.has(path)) throw new Error(`Offline: ${path}`);
    const data = network.get(path)!;
    if (data.startsWith("<")) return basic(data);
    return basic(data, path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream");
  };
  const scope = { location: { origin }, addEventListener() {} };
  const stores = { open: async () => cache, match: async (request: string | Request) =>
    stored(cached.get(key(request)) ?? previous.get(key(request))) };
  const create = () => new Function("self", "caches", "fetch", `${source}\nreturn { cacheShellResponse, cacheFirst, readAssetGraph };`)(scope, stores, read) as {
    cacheShellResponse(request: string, response: Response): Promise<Response>;
    cacheFirst(request: Request): Promise<Response>;
    readAssetGraph(value: unknown): string[];
  };
  return { cached, previous, network, requests, create };
}

test("reused assets belong to the new shell before an older cache is deleted", async () => {
  const h = harness();
  h.previous.set("/assets/app-a.js", basic("old shared bytes", "text/javascript"));
  h.network.delete("/assets/app-a.js");
  await h.create().cacheShellResponse("/pair", basic(html));
  h.previous.clear();
  h.network.clear();
  expect(await (await h.create().cacheFirst(new Request(origin + "/assets/app-a.js"))).text()).toBe("old shared bytes");
  expect(h.requests).not.toContain("/assets/app-a.js");
});

test("publishing a shell caches the startup graph without downloading deferred features", async () => {
  const h = harness();
  await h.create().cacheShellResponse("/pair", basic(html));
  expect([...h.cached.keys()].sort()).toEqual(["/pair", graphURL, "/assets/app-a.js", "/assets/base-b.css"].sort());
  expect(h.requests).not.toContain("/assets/session-c.js");
});

test("a failed startup dependency cannot replace the working cached HTML", async () => {
  const h = harness();
  h.cached.set("/pair", basic("old working shell"));
  h.network.delete("/assets/base-b.css");
  await expect(h.create().cacheShellResponse("/pair", basic(html))).rejects.toThrow();
  expect(await h.cached.get("/pair")!.text()).toBe("old working shell");
});

test("a restarted worker restores the graph and caches a visited feature's CSS before answering", async () => {
  const h = harness();
  await h.create().cacheShellResponse("/pair", basic(html));
  const worker = h.create();
  expect(await (await worker.cacheFirst(new Request(origin + "/assets/session-c.js"))).text()).toBe("session");
  expect(h.cached.has("/assets/session-c.css")).toBe(true);
  h.network.clear();
  expect(await (await h.create().cacheFirst(new Request(origin + "/assets/session-c.js"))).text()).toBe("session");
});

test("an unvisited feature fails offline without replacing a cached shell", async () => {
  const h = harness();
  const worker = h.create();
  await worker.cacheShellResponse("/pair", basic(html));
  h.network.clear();
  await expect(worker.cacheFirst(new Request(origin + "/assets/session-c.js"))).rejects.toThrow();
  expect(await h.cached.get("/pair")!.text()).toBe(html);
});

test("a 200 HTML fallback cannot poison the cache, including a bad copy from an older worker", async () => {
  const path = "/assets/session-c.js";
  const h = harness();
  const worker = h.create();
  h.network.set(path, "<html>temporarily unavailable</html>");
  await expect(worker.cacheFirst(new Request(origin + path))).rejects.toThrow("Asset unavailable");
  expect(h.cached.has(path)).toBe(false);
  h.previous.set(path, basic("<html>old error</html>"));
  h.network.set(path, "session");
  expect(await (await worker.cacheFirst(new Request(origin + path))).text()).toBe("session");
  expect(await h.cached.get(path)!.text()).toBe("session");
});

test("quota failure permits a live script without publishing a partial offline shell", async () => {
  const h = harness(true);
  const worker = h.create();
  h.cached.set("/pair", basic("working shell"));
  await expect(worker.cacheShellResponse("/pair", basic(html))).rejects.toThrow();
  expect(await h.cached.get("/pair")!.text()).toBe("working shell");
  const path = "/assets/session-c.js";
  expect(await (await worker.cacheFirst(new Request(origin + path))).text()).toBe("session");
  expect(h.cached.has(path)).toBe(false);
});

test("asset metadata cannot authorize API, traversal or external requests", () => {
  const worker = harness().create();
  for (const path of ["/api/config", "/assets/../api/config", "https://elsewhere.test/a.js"]) {
    expect(() => worker.readAssetGraph({ ...graph, startup: [path] })).toThrow();
    expect(() => worker.readAssetGraph({ ...graph, chunks: { "/assets/app-a.js": [path] } })).toThrow();
  }
});

test("an icon face is cached when a page first asks for it, and served offline after", async () => {
  const face = "/assets/symbols-nerd-font-bmp-BZeCxFc0.woff2";
  const h = harness();
  h.network.set(face, "glyphs");
  await h.create().cacheShellResponse("/pair", basic(html));
  expect(h.requests).not.toContain(face);
  expect(await (await h.create().cacheFirst(new Request(origin + face))).text()).toBe("glyphs");
  h.network.clear();
  expect(await (await h.create().cacheFirst(new Request(origin + face))).text()).toBe("glyphs");
  expect(h.requests.filter(path => path === face)).toEqual([face]);
});

test("a portal or a lone small config module cannot displace a working app", async () => {
  const h = harness();
  const worker = h.create();
  h.cached.set("/pair", basic("complete"));
  for (const body of [
    "<html>Log in</html>",
    html.replace("<script ", "<script data-pairfob-origin "),
    html.replace("/assets/app-a.js", "/assets/unlisted.js"),
    html.replace("<script ", "<link "),
  ]) {
    await expect(worker.cacheShellResponse("/pair", basic(body))).rejects.toThrow();
    expect(await h.cached.get("/pair")!.clone().text()).toBe("complete");
  }
});

const sessionHTML = html + '<meta name="pairfob-connected-assets" content="/assets/session-c.js /assets/session-c.css" />';
const installedHTML = sessionHTML.replace("0123456789abcdef", "1111111111111111").replaceAll("session-c", "session-old");

test("a fresh install or incomplete earlier session never preloads session files", async () => {
  for (const previous of [false, true]) {
    const h = harness();
    if (previous) {
      h.cached.set("/pair", basic(installedHTML));
      h.cached.set("/assets/session-old.js", basic("old", "text/javascript"));
    }
    await h.create().cacheShellResponse("/pair", basic(sessionHTML));
    expect(h.requests).not.toContain("/assets/session-c.js");
    expect(h.requests).not.toContain("/assets/session-c.css");
  }
});

test("a prepared session stays available offline across a background deployment", async () => {
  const h = harness();
  const worker = h.create();
  h.cached.set("/pair", basic(installedHTML));
  h.cached.set("/assets/session-old.js", basic("old", "text/javascript"));
  h.cached.set("/assets/session-old.css", basic("old css", "text/css"));
  h.network.delete("/assets/session-c.css");
  await expect(worker.cacheShellResponse("/pair", basic(sessionHTML))).rejects.toThrow();
  expect(await h.cached.get("/pair")!.clone().text()).toBe(installedHTML);
  h.network.set("/assets/session-c.css", "style");
  await worker.cacheShellResponse("/pair", basic(sessionHTML));
  h.network.clear();
  const offline = h.create();
  expect(await h.cached.get("/pair")!.clone().text()).toBe(sessionHTML);
  expect(await (await offline.cacheFirst(new Request(origin + "/assets/session-c.js"))).text()).toBe("session");
  expect(await (await offline.cacheFirst(new Request(origin + "/assets/session-c.css"))).text()).toBe("style");
});

test("an incomplete or out-of-graph session hint cannot authorize update requests", async () => {
  const h = harness();
  h.cached.set("/pair", basic(installedHTML));
  h.cached.set("/assets/session-old.js", basic("old", "text/javascript"));
  h.cached.set("/assets/session-old.css", basic("old css", "text/css"));
  const worker = h.create();
  for (const hint of ["", "/api/config", "/assets/session-c.js", "/assets/other.js", "https://elsewhere.test/a.js"]) {
    const next = sessionHTML.replace("/assets/session-c.js /assets/session-c.css", hint);
    await expect(worker.cacheShellResponse("/pair", basic(next))).rejects.toThrow("Session graph");
    expect(await h.cached.get("/pair")!.clone().text()).toBe(installedHTML);
  }
  expect([...new Set(h.requests)]).toEqual([graphURL]);
});
