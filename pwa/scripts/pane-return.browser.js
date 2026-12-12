/** A boot after actual document destruction needs a fresh, owned snapshot. */
(async function checkPaneReturn(page, { name, touch }) {
  const assert = (ok, why) => { if (!ok) throw Error(name + ": " + why); };
  const press = l => touch ? l.tap() : l.click();
  const lang = name.endsWith("-en") ? "en" : "zh";
  const url = new URL("/qa/index.html?scene=home-busy&lang=" + lang, page.url());
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw Error("Recovery fixtures require loopback");
  const scope = "qa-recover-" + Math.random().toString(36).slice(2);
  url.searchParams.set("recovery", scope);
  // Share only this test's private keys across reloads. Leave the QA
  // credential database, all other storage, fetch and sessions isolated.
  await page.addInitScript(({ scope }) => {
    if (new URL(location.href).searchParams.get("recovery") !== scope) return;
    const disk = window.localStorage, db = window.indexedDB;
    document.addEventListener("DOMContentLoaded", () => {
      const memory = window.localStorage;
      if (memory === disk || db === window.indexedDB) return;
      const allowed = ["pairfob:last-pane:v1", "pairfob:draft-recovery:v1"];
      for (const method of ["getItem", "setItem", "removeItem"]) {
        const isolated = memory[method];
        memory[method] = (key, ...args) => allowed.includes(key)
          ? disk[method](scope + key, ...args) : isolated(key, ...args);
      }
      const open = window.indexedDB.open;
      const draftName = "pairfob-local-drafts-v1";
      window.indexedDB.open = (key, ...args) => key === draftName
        ? db.open(scope + key, ...args) : open(key, ...args);
      window.endRecoveryTest = () => {
        for (const key of allowed) disk.removeItem(scope + key);
        db.deleteDatabase(scope + draftName);
      };
      window.recoveryDisk = disk;
    }, { once: true });
  }, { scope });
  const boot = async () => {
    await page.waitForFunction(() => window.qa);
    await page.evaluate(async () => {
      await window.qa.ready;
      if (!window.endRecoveryTest) throw Error("Storage fixture did not initialise");
      const get = path => import(performance.getEntriesByType("resource").find(e => new URL(e.name).pathname === path)?.name || path);
      const connection = await get("/src/features/connection/controller.ts");
      const catalog = await get("/src/features/computers/catalog-store.ts");
      const session = await get("/src/features/session/session-store.ts");
      const nav = await get("/src/app/navigation-store.ts");
      const owner = await get("/src/features/session/recovery/owner.ts");
      const compose = await get("/src/features/session/compose-store.ts");
      const state = await get("/src/features/connection/connection-store.ts");
      const pane = "b1:p1";
      const bookmark = () => localStorage.getItem("pairfob:last-pane:v1");
      const wire = catalog.liveSession();
      const snapshot = wire.snapshot.bind(wire);
      const replace = change => {
        wire.snapshot = async () => {
          const data = await snapshot();
          const row = data.panes.find(p => p.pane_id === pane);
          change(row, data);
          return data;
        };
      };
      const fresh = async () => {
        await connection.refreshSnapshot();
        await window.qa.render();
        if (!owner.catalogVerified()) throw Error("No authenticated snapshot");
      };
      const open = async () => { await connection.openPane(pane); await window.qa.render(); };
      window.rec = { pane, owner, session, nav, compose, catalog, state, get, fresh, open, replace, bookmark };
      window.qa.clearCalls();
    });
  };
  const reload = async () => { await page.reload(); await boot(); };
  const fresh = () => page.evaluate(() => window.rec.fresh());
  const open = () => page.evaluate(() => window.rec.open());
  const noWrites = async () => assert(await page.evaluate(() => !window.qa.calls.some(c =>
    ["promptAgent", "sendKeys", "sendText", "terminalInput", "createTab", "createConversation"].includes(c.method))),
    "recovery wrote to the computer");
  await page.goto(url.href);
  await boot();
  const card = page.locator(".resume-pane-open");
  const saved = () => page.waitForFunction(() => window.rec.bookmark());
  const restored = () => page.waitForFunction(() => window.rec.nav.currentScreen() === "pane"
    && window.rec.session.openPaneId() === window.rec.pane);
  const quiet = async () => {
    await page.waitForTimeout(125);
    assert(!await card.count() && await page.evaluate(() => window.rec.nav.currentScreen() === "home"),
      "opened automatically or offered an unverified destination");
    await noWrites();
  };
  await fresh();
  await quiet();
  await open();
  await saved();
  const keys = await page.evaluate(() => Object.keys(JSON.parse(window.rec.bookmark())).sort().join(","));
  assert(keys === "at,daemonId,deviceId,digest,paneId", "unexpected data in bookmark");
  await reload();
  await quiet();
  await fresh();
  await card.waitFor();
  const hit = await card.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.height >= 44 && el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)) &&
      document.documentElement.scrollWidth <= innerWidth;
  });
  assert(hit, "return button is obscured");
  await press(card);
  await restored();
  await saved();
  await noWrites();
  await reload();
  await page.evaluate(() => window.rec.replace(row => { row.agent_instance_id = "different"; }));
  await fresh();
  await quiet();
  // Without a per-agent binding, only a labelled terminal can be offered.
  const terminal = () => page.evaluate(() => window.rec.replace((row, data) => {
    delete row.agent_instance_id;
    row.history_available = false;
    data.session = null;
  }));
  await terminal();
  await fresh();
  await open();
  await saved();
  await reload();
  await terminal();
  await fresh();
  await card.waitFor();
  assert((await card.innerText()).includes(lang === "zh" ? "核对" : "check"), "unverified agent treated as a session");
  await press(page.locator(".resume-pane-dismiss"));
  await fresh();
  await quiet();
  assert(await page.evaluate(() => !window.rec.bookmark()), "dismissed shortcut remained");
  await page.evaluate(() => window.endRecoveryTest());
  return { cold: true, changedAgent: "rejected", terminal: "review", dismissed: true };
})
