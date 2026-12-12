// Run after bun run build. Pass a Playwright Browser and a device profile.
// All credentials are synthetic. This origin serves dist and rejects every WS.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname } from "node:path";

const directory = new URL("../dist/", import.meta.url);
const mime = {
  ".js": "text/javascript", ".json": "application/json", ".css": "text/css",
  ".html": "text/html", ".png": "image/png", ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json", ".woff2": "font/woff2",
};

function serverFor(state) {
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    if (state.failure === "offline") return request.socket.destroy();
    if (path === "/api/config") {
      state.configReads++;
      state.unblock?.();
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      if (state.failure === "config-body") {
        response.write('{"protocol":');
        return;
      }
      return response.end(JSON.stringify({ protocol: 2, build: "local-test", p2p: false }));
    }
    const file = path === "/pair" || path === "/" ? "index.html" : path.slice(1);
    if (!/^(?:assets\/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file) || !mime[extname(file)]) {
      return response.writeHead(404).end();
    }
    if (state.urls.has(path)) state.reads++;
    if (state.failure === path) return response.writeHead(503).end();
    if (state.failure === "portal" && path === state.script) {
      return response.writeHead(200, { "Content-Type": "text/html" }).end("<html>Sign in</html>");
    }
    let content;
    try { content = readFileSync(new URL(file, directory)); }
    catch { return response.writeHead(404).end(); }
    response.writeHead(200, { "Content-Type": mime[extname(file)], "Cache-Control": "no-store" });
    // A real request must begin before the rest of the application's code can run.
    if (path === state.entry && !state.configReads) {
      state.unblock = () => { state.unblock = null; response.end(content); };
      return;
    }
    response.end(content);
  });
  server.on("upgrade", (_, socket) => socket.destroy());
  return server;
}

async function seedComputer(page, origin) {
  const row = JSON.parse(execFileSync("bun", ["-e", `
    import { encodeCredential } from "./src/lib/credentials";
    import { fingerprint16 } from "./src/lib/protocol/hello";
    const daemonPk = new Uint8Array(32).fill(2);
    process.stdout.write(JSON.stringify(encodeCredential({
      daemonId: "d_0123456789abcdefabcd", deviceId: "dev_abcdefgh", daemonPk, fp: fingerprint16(daemonPk),
      psk: new Uint8Array(32).fill(7), relayOrigin: "${origin}", label: "Test phone", createdAt: 123,
    })));
  `], { cwd: new URL("../", import.meta.url), encoding: "utf8" }));
  await page.evaluate(({ row, origin }) => new Promise((resolve, reject) => {
    if (location.origin !== origin || location.hostname !== "127.0.0.1") return reject(Error("Test origin required"));
    const db = indexedDB.open("pairfob", 2);
    db.onerror = () => reject(Error("Test storage unavailable"));
    db.onsuccess = () => {
      const transaction = db.result.transaction("credentials", "readwrite");
      transaction.objectStore("credentials").put(row);
      transaction.oncomplete = () => { db.result.close(); resolve(); };
      transaction.onabort = () => reject(Error("Test transaction aborted"));
    };
  }), { row, origin });
}

const ready = () => performance.getEntriesByName("pairfob:connected-ready").length > 0;

async function exercise(page, origin, state, failure) {
  state.failure = null;
  state.reads = 0;
  state.configReads = 0;
  page.setDefaultTimeout(18000);
  await page.goto(origin + "/pair", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => navigator.serviceWorker?.controller &&
    performance.getEntriesByName("pairfob:connect-interactive").length);
  assert.equal(state.reads, 0, "unpaired startup must stay lazy");
  assert.equal(state.configReads, 1, "the app must claim the early request exactly once");
  await seedComputer(page, origin);
  state.failure = failure;
  await page.reload({ waitUntil: "domcontentloaded" });
  const start = await page.evaluate(() => performance.timeOrigin);
  if (failure === "config-body") {
    const recovery = page.locator('.boot-recovery[data-block="origin"]');
    await recovery.waitFor();
    assert.equal(state.configReads, 2, "one fresh request on reopen");
    assert.equal(await page.locator(".pair-code-input").count(), 0);
    assert.equal(await page.evaluate(() => performance.getEntriesByName("pairfob:session-establish-start").length), 0);
    state.failure = null;
    await recovery.locator(".btn").first().click();
    await page.waitForFunction(() => performance.getEntriesByName("pairfob:session-establish-start").length);
    assert.equal(state.configReads, 3, "the retry must reach the network");
  } else if (failure) {
    const recovery = page.locator('.boot-recovery[data-block="session-files"]');
    await recovery.waitFor();
    assert.equal(await page.evaluate(ready), false);
    assert.equal(await page.locator(".boot-pair-anyway").count(), 0);
    state.failure = null;
    if (failure === state.script || failure === "portal") await recovery.locator(".btn").click();
    if (failure === state.style) await page.evaluate(() => window.dispatchEvent(new Event("online")));
    // The other failures depend on visible-page backoff only.
  }
  await page.waitForFunction(ready);
  assert.equal(await page.evaluate(() => performance.timeOrigin), start, "recovered without reloading");
  assert.equal(await page.evaluate(async files => {
    const hits = await Promise.all(files.map(file => caches.match(file)));
    return hits.every(hit => hit?.ok) && !await caches.match("/api/config");
  }, [...state.urls]), true);
  state.failure = "offline";
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(ready);
  assert.equal(await page.locator(".pair-code-input").count(), 0);
}

export async function sessionStartup(browser, profile = {}) {
  const html = readFileSync(new URL("index.html", directory), "utf8");
  const paths = html.match(/name="pairfob-connected-assets" content="([^"]+)"/)?.[1].split(" ");
  assert.ok(paths?.length, "build with session asset hints first");
  const script = paths.find(path => /\/connected-runtime-.*\.js$/.test(path));
  const style = paths.find(path => path.endsWith(".css"));
  const dependency = paths.find(path => path !== script && path.endsWith(".js"));
  assert.ok(script && style && dependency);
  const entry = html.match(/<script type="module" crossorigin src="(\/assets\/index-[^"]+\.js)"/)?.[1];
  assert.ok(entry && html.includes("data-pairfob-origin"), "build with the ordered config module first");
  const state = { urls: new Set(paths), script, style, entry };
  const server = serverFor(state);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    for (const failure of [null, script, "offline", style, dependency, "portal", "config-body"]) {
      const context = await browser.newContext({ ...profile, serviceWorkers: "allow" });
      try { await exercise(await context.newPage(), origin, state, failure); }
      catch (cause) { throw new Error(`Session startup failed (${failure ?? "healthy"})`, { cause }); }
      finally { await context.close(); }
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
