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
    if (state.urls.has(path)) {
      state.reads++;
      if (state.waitForFirst && path === state.first) {
        state.waitForFirst = false;
        state.unblock?.();
      }
    }
    if (state.failure === path) return response.writeHead(503).end();
    if (state.failure === "portal" && path === state.script) {
      return response.writeHead(200, { "Content-Type": "text/html" }).end("<html>Sign in</html>");
    }
    let content;
    try { content = readFileSync(new URL(file, directory)); }
    catch { return response.writeHead(404).end(); }
    response.writeHead(200, { "Content-Type": mime[extname(file)], "Cache-Control": "no-store" });
    // A real request must begin before the rest of the application's code can run.
    if (path === state.entry && (!state.configReads || state.waitForFirst)) {
      state.unblock = () => {
        if (!state.configReads || state.waitForFirst) return;
        state.unblock = null;
        response.end(content);
      };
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

async function coldSession(page, origin, state, fail) {
  // Start with a saved computer, then evict only this private origin's shell.
  state.failure = null;
  state.configReads = 0;
  state.reads = 0;
  page.setDefaultTimeout(18000);
  await page.goto(origin + "/pair", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => navigator.serviceWorker?.controller &&
    performance.getEntriesByName("pairfob:connect-interactive").length);
  assert.equal(state.reads, 0);
  await seedComputer(page, origin);
  await page.evaluate(async () => {
    localStorage.setItem("pairfob.saved-computers.v1", "1");
    await (await navigator.serviceWorker.getRegistration()).unregister();
    await Promise.all((await caches.keys()).map(key => caches.delete(key)));
  });
  await page.goto(origin + "/icon.svg");
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), false);
  state.reads = 0;
  state.configReads = 0;
  state.waitForFirst = true;
  state.failure = fail ? state.first : null;
  try {
    // The server holds the main module until both early requests reach it.
    await page.goto(origin + "/pair", { waitUntil: "domcontentloaded" });
    if (fail) {
      const retry = page.locator('.boot-recovery[data-block="session-files"] .btn').first();
      await retry.waitFor();
      assert.equal(await page.evaluate(ready), false);
      state.failure = null;
      await retry.click();
    }
    await page.waitForFunction(ready);
    assert.equal(state.configReads, fail ? 2 : 1);
    if (!fail) assert.equal(state.reads, state.urls.size, "session requests must be shared with the installer");
    assert.equal(await page.locator(".pair-code-input").count(), 0);
    assert.equal(await page.evaluate(async () => !!await caches.match("/api/config")), false);
  } finally {
    state.waitForFirst = false;
    state.failure = null;
  }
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
  assert.ok(paths[0].endsWith(".js"));
  const state = { urls: new Set(paths), script, style, entry, first: paths[0] };
  const server = serverFor(state);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    for (const fail of [false, true]) {
      const context = await browser.newContext({ ...profile, serviceWorkers: "allow" });
      try { await coldSession(await context.newPage(), origin, state, fail); }
      catch (cause) { throw new Error("Cold session failed (" + (fail ? "retry" : "healthy") + ")", { cause }); }
      finally { await context.close(); }
    }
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
