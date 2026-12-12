/** Isolated computers share a window and history. New turns can push the mark past the first page. */
(async function checkReadingReturn(page, { name, touch }) {
  const assert = (ok, message) => { if (!ok) throw Error(name + ": " + message); };
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const press = async selector => {
    const button = page.locator(selector);
    if (touch) await button.tap();
    else await button.click();
  };
  await page.goto(new URL("/qa/index.html?lang=" + (name.endsWith("-en") ? "en" : "zh") + "&scene=chat-pi-long", page.url()).href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  await page.evaluate(async () => {
    await window.qa.refreshChat();
    await document.fonts.ready;
    const get = path => import(performance.getEntriesByType("resource").find(e => new URL(e.name).pathname === path)?.name || path);
    const connection = await get("/src/features/connection/controller.ts");
    const catalog = await get("/src/features/computers/catalog-store.ts");
    const session = await get("/src/features/session/session-store.ts");
    const chat = await get("/src/features/session/chat/agent-chat-controller.ts");
    const wire = catalog.liveSession();
    const pane = session.openPaneId();
    const base = catalog.computersStore.get().credential;
    if (!wire || !pane || !base) throw Error("Missing reading fixture");
    const state = window.readingFixture = { count: 100, older: 0, wait: false };
    const machines = [0, 1].map(i => ({
      ...base, daemonId: "d_0123456789abcdefabc" + i, deviceId: "dev_abcdefg" + i, label: "qa" + i,
    }));
    const connect = async pair => ({
      ...wire, close() {}, onEvent() { return () => {}; },
      async agentTrace(_id, cursor, limit) {
        const count = pair.daemonId === machines[0].daemonId ? state.count : 100;
        const end = cursor ? Number(cursor) : count * 2;
        const first = Math.max(0, end - limit);
        if (cursor) {
          state.older++;
          if (state.wait) await new Promise(resolve => { state.finish = resolve; });
        }
        const turns = Array.from({ length: count }, (_, i) => [
          { type: "user", text: "Turn " + (i + 1) + " inspect the change." },
          { type: "assistant", text: "Reply " + (i + 1) + " 本条用于验证返回原阅读位置，前后页面没有共用正文缓存。" },
        ]);
        return { items: turns.flat().slice(first, end), nextCursor: first ? String(first) : null, truncated: false };
      },
    });
    state.select = async id => {
      await connection.establish(machines[id], connect);
      await window.qa.render();
      await connection.openPane(pane, null, { inPlace: true });
      await window.qa.render();
      if (!document.querySelector(".agent-stream")) chat.enterAgentChat();
      await window.qa.refreshChat();
      await window.qa.render();
    };
    window.qa.clearCalls();
  });
  const select = async id => { await page.evaluate(i => window.readingFixture.select(i), id); await settle(); };
  const stream = page.locator(".agent-stream:visible").first();
  const older = () => page.evaluate(() => window.readingFixture.older);
  const offset = () => stream.evaluate(s => {
    const node = [...s.querySelectorAll("[data-trace-anchor]")].find(n => n.innerText.startsWith("Turn 20 "));
    return node ? node.getBoundingClientRect().top - s.getBoundingClientRect().top : null;
  });
  const atTail = () => stream.evaluate(s => s.scrollHeight - s.scrollTop - s.clientHeight < 4);
  const offer = page.locator(".agent-find-place");
  await select(0);
  const top = await offset();
  assert(top !== null, "fixture turn not drawn");
  await stream.evaluate((s, delta) => { s.scrollTop += delta + 5; }, top);
  await page.waitForFunction(() => !!document.querySelector(".agent-jump"));
  await settle();
  const mark = await offset();
  assert(Math.abs(mark + 5) <= 2, "fixture not scrolled " + mark);
  await select(1);
  assert(!await offer.count(), "another computer offered this position");
  await page.evaluate(() => { window.readingFixture.count += 40; });
  await select(0);
  await offer.waitFor({ state: "visible" });
  assert(await older() === 0 && await atTail() && await offset() === null, "miss must wait at latest for the reader");
  await press(".agent-find-place");
  await offer.waitFor({ state: "detached" });
  await settle();
  const found = await offset();
  assert(found !== null && Math.abs(found - mark) <= 2 && await older() === 1, "wrong position " + found + "/" + mark);
  await select(1);
  await page.evaluate(() => { window.readingFixture.count += 120; });
  await select(0);
  await press(".agent-find-place");
  await settle();
  assert(await older() === 2 && await atTail() && await offer.isVisible(), "unexpected automatic pagination");
  await page.evaluate(() => { window.readingFixture.wait = true; });
  await press(".agent-find-place");
  await page.waitForFunction(() => !!window.readingFixture.finish);
  await press(".agent-reading-return button:last-child");
  await page.evaluate(() => window.readingFixture.finish());
  await page.waitForFunction(() => document.querySelector(".agent-stream")?.getAttribute("aria-busy") === "false");
  await settle();
  assert(await atTail() && !await offer.count() && await older() === 3, "late page moved the reader");
  assert(!await page.evaluate(() => window.qa.calls.some(call =>
    ["sendText", "sendKeys", "terminalInput", "promptAgent"].includes(call.method))), "reading issued input");
  return { restored: true, cancelled: true, older: await older() };
})
