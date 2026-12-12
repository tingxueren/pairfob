/** Isolated QA computers share a pane id, transcript and hostname, but never a draft. */
(async function checkComputerRotation(page, { name, touch }) {
  const assert = (ok, reason) => { if (!ok) throw new Error(name + ": " + reason); };
  const press = loc => touch ? loc.tap() : loc.click();
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.goto(new URL("/qa/index.html?lang=zh&scene=chat-pi-long", page.url()).href);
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
    const base = catalog.computersStore.get().credential;
    const wire = catalog.liveSession();
    const pane = session.openPaneId();
    if (!pane || !wire || !base) throw Error("Missing fixture session");
    const clients = new Map();
    const connect = async pair => {
      if (clients.has(pair.daemonId)) throw Error("Repeated handshake");
      const stub = { ...wire, close() {}, onEvent() { return () => {}; } };
      clients.set(pair.daemonId, stub);
      return stub;
    };
    const machines = [0, 1, 2, 3].map(i => ({
      ...base, daemonId: "d_0123456789abcdefabc" + i, deviceId: "dev_abcdefg" + i, label: "qa" + i,
    }));
    window.qa.clearCalls();
    window.switchFixture = async i => {
      const pair = machines[i];
      const warm = clients.has(pair.daemonId);
      const pending = connection.establish(pair, connect);
      if (warm && catalog.liveSession() !== clients.get(pair.daemonId)) throw Error("No synchronous handoff");
      await pending;
      await window.qa.render();
      await connection.openPane(pane, null, { inPlace: true });
      await window.qa.render();
      if (!document.querySelector(".agent-stream")) {
        chat.enterAgentChat();
        await window.qa.render();
      }
      await window.qa.refreshChat();
      await window.qa.render();
      if (session.openPaneId() !== pane || catalog.liveSession() !== clients.get(pair.daemonId)) throw Error("Wrong pane");
    };
  });
  const stream = page.locator(".agent-stream:visible").first();
  const field = page.locator(".agent-compose textarea:visible").first();
  const anchor = () => stream.evaluate(s => {
    const top = s.getBoundingClientRect().top;
    const nodes = [...s.querySelectorAll("[data-trace-anchor]")];
    const current = nodes.find(n => n.getBoundingClientRect().bottom > top);
    if (!current) throw Error("No visible turn");
    const matches = nodes.filter(n => n.dataset.traceAnchor === current.dataset.traceAnchor &&
      n.dataset.traceOrdinal === current.dataset.traceOrdinal);
    if (matches.length !== 1) throw Error("Ambiguous anchor");
    return { node: nodes.indexOf(current), offset: current.getBoundingClientRect().top - top };
  });
  const marks = new Map();
  let restored = 0;
  for (const i of [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 0, 2, 0, 3]) {
    await page.evaluate(id => window.switchFixture(id), i);
    await stream.waitFor();
    await settle();
    const draft = "这台电脑的草稿 " + i;
    const previous = marks.get(i);
    if (previous) {
      const current = await anchor();
      assert(previous.node === current.node && Math.abs(previous.offset - current.offset) <= 2,
        "wrong reading position on " + i + " " + JSON.stringify({ previous, current }));
      assert(await field.inputValue() === draft, "wrong draft on " + i);
      restored++;
    } else {
      assert(await field.inputValue() === "", "unexpected inherited draft");
      await press(field);
      await field.fill(draft);
      await field.blur();
      await settle();
      await stream.evaluate((s, i) => { s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * (0.20 + i * 0.13)); }, i);
      await page.waitForFunction(() => !!document.querySelector(".agent-jump"));
      await settle();
      marks.set(i, await anchor());
    }
  }
  assert(new Set([...marks.values()].map(mark => mark.node)).size === 4, "fixture needs four distinct anchors");
  assert(!await page.evaluate(() => window.qa.calls.some(c =>
    ["sendKeys", "sendText", "promptAgent", "terminalInput"].includes(c.method))), "switching issued input");
  return { computers: marks.size, restored };
})
