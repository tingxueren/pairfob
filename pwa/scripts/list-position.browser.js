/** Independent scroll positions for cached computers, using only local QA wires. */
(async function checkListPosition(page, { name, touch }) {
  const check = (ok, why) => { if (!ok) throw Error(name + ": " + why); };
  const press = node => touch ? node.tap() : node.click();
  const url = new URL("/qa/index.html?scene=home-busy&lang=zh&motion=1", page.url());
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw Error("Fixtures require loopback");
  await page.goto(url.href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(async () => {
    await window.qa.ready;
    await document.fonts.ready;
    const get = path => import(performance.getEntriesByType("resource").find(e => new URL(e.name).pathname === path)?.name || path);
    const catalog = await get("/src/features/computers/catalog-store.ts");
    const ctrl = await get("/src/features/connection/controller.ts");
    const prefs = await get("/src/features/settings/preferences-store.ts");
    const base = catalog.credential(), wire = catalog.liveSession();
    const pairs = ["Studio", "Laptop", "Mini"].map((alias, i) => ({
      ...base, alias, daemonId: "d_0123456789abcdefabc" + i, deviceId: "dev_abcdefg" + i,
    }));
    const clients = new Map();
    const connect = async pair => {
      if (clients.has(pair.daemonId)) throw Error("Repeated handshake");
      const i = pairs.findIndex(row => row.daemonId === pair.daemonId);
      const stub = { ...wire, close() {}, onEvent() { return () => {}; },
        getConfig: async () => ({ ...await wire.getConfig(), daemon_id: pair.daemonId, hostname: pair.alias }),
        snapshot: async () => {
          const data = await wire.snapshot();
          const template = data.panes[0];
          data.panes = Array.from({ length: [40, 23, 3][i] }, (_, n) => ({ ...template,
            pane_id: "qa:p" + n, terminal_id: "tty-" + n, label: "Session " + n,
            agent: "codex", agent_instance_id: "instance-" + i + "-" + n,
          }));
          return data;
        },
      };
      clients.set(pair.daemonId, stub);
      return stub;
    };
    catalog.setComputers(pairs);
    prefs.setShowRemote(true);
    prefs.setListGroup("flat");
    for (const i of [2, 1, 0]) { await ctrl.establish(pairs[i], connect); ctrl.stopPolling(); }
    window.listQA = { catalog, ctrl, pairs, current: () => pairs.findIndex(pair => pair.daemonId === catalog.currentDaemonId()) };
    window.qa.clearCalls();
    await window.qa.render();
  });
  await page.locator(".host-title:visible").first().waitFor();
  await page.waitForTimeout(550);
  const position = async value => page.evaluate(async value => {
    const list = document.querySelector(".herd-list");
    if (!list) throw Error("Missing list");
    let root = list;
    while (root && !(["auto", "scroll"].includes(getComputedStyle(root).overflowY) && root.scrollHeight > root.clientHeight + 6)) root = root.parentElement;
    root = root && root !== document.body ? root : document.scrollingElement;
    if (value !== undefined) {
      root.scrollTop = value;
      await new Promise(done => setTimeout(done, 100));
    }
    return { y: root.scrollTop, max: root.scrollHeight - root.clientHeight,
      count: list.querySelectorAll(".card-main[data-pane-id]").length };
  }, value);
  const choose = async i => {
    const title = page.locator(".host-title:visible").first();
    const box = await title.boundingBox();
    check(!!box, "computer title is missing");
    const point = [box.x + box.width * 0.4, box.y + box.height / 2];
    check(await title.evaluate((node, point) => node.contains(document.elementFromPoint(...point)), point), "computer title is covered");
    if (touch) await page.touchscreen.tap(...point); else await page.mouse.click(...point);
    const choice = page.locator(".menu-choice:visible").filter({ hasText: ["Studio", "Laptop", "Mini"][i] }).first();
    await choice.waitFor();
    await page.waitForTimeout(280);
    await press(choice);
    await page.waitForFunction(i => window.listQA.current() === i, i);
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    await page.waitForTimeout(600);
    await page.evaluate(() => window.listQA.ctrl.stopPolling());
  };
  const first = await position(1250);
  check(first.count === 40 && first.y > 500, "source did not scroll");
  await choose(1);
  const unseen = await position();
  check(unseen.count === 23 && unseen.y < 2, "new computer inherited another list position");
  const second = await position(430);
  await choose(0);
  const returned = await position();
  check(Math.abs(returned.y - first.y) < 2, "return from long list lost position " + JSON.stringify({ first, returned }));
  await choose(2);
  check((await position()).count === 3, "short computer did not open");
  await choose(0);
  check(Math.abs((await position()).y - first.y) < 2, "return from short list lost position");
  await choose(1);
  check(Math.abs((await position()).y - second.y) < 2, "second computer lost its own position");
  check(await page.evaluate(() => !window.qa.calls.some(call => ["sendKeys", "sendText", "promptAgent", "terminalInput"].includes(call.method))),
    "list switch sent input");
  return { source: first.y, other: second.y, restored: true };
})
