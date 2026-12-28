/** Four local QA sessions. Same pane id everywhere, never a live credential or computer. */
(async function checkAllComputers(page, { name, touch }) {
  const check = (ok, why) => { if (!ok) throw Error(name + ": " + why); };
  const press = l => touch ? l.tap() : l.click();
  const url = new URL("/qa/index.html?scene=home-busy&lang=" + (name.endsWith("-en") ? "en" : "zh"), page.url());
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw Error("Fixtures require loopback");
  await page.goto(url.href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(async () => {
    await window.qa.ready;
    await document.fonts.ready;
    const get = path => import(performance.getEntriesByType("resource").find(e => new URL(e.name).pathname === path)?.name || path);
    const catalog = await get("/src/features/computers/catalog-store.ts");
    const ctrl = await get("/src/features/connection/controller.ts");
    const state = await get("/src/features/session/session-store.ts");
    const nav = await get("/src/app/navigation-store.ts");
    const connection = await get("/src/features/connection/connection-store.ts");
    const pageModel = await get("/src/pages/home/computer-attention.ts");
    const base = catalog.credential(), wire = catalog.liveSession();
    const pairs = ["Studio", "Laptop", "Office", "Mini"].map((alias, i) => ({
      ...base, alias, daemonId: "d_0123456789abcdefabc" + i, deviceId: "dev_abcdefg" + i,
    }));
    const slots = pairs.map(() => ({ reads: 0, owner: 1, wait: null }));
    const clients = new Map();
    const pane = "b1:p1";
    const connect = async pair => {
      if (clients.has(pair.daemonId)) throw Error("Repeated handshake");
      const i = pairs.findIndex(p => p.daemonId === pair.daemonId);
      const listeners = new Set();
      slots[i].emit = type => listeners.forEach(listener => listener({type}));
      const stub = { ...wire, close() {}, onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        paneRead: async () => ({text:`Review ${i}\n$ fixture-${i}\n› 1. Allow\n  2. Deny`, hash:'a'.repeat(64)}),
        getConfig: async () => ({ ...await wire.getConfig(), daemon_id: pair.daemonId, hostname: pair.alias }),
        snapshot: async () => {
          slots[i].reads++;
          if (slots[i].wait) await slots[i].wait;
          const data = await wire.snapshot();
          const task = data.panes.find(p => p.pane_id === pane);
          Object.assign(task, { label: slots[i].same ? 'Review Shared' : "Review " + i, terminal_id: "tty-" + i, agent: "codex",
            agent_instance_id: "occupant-" + slots[i].owner, agent_status: slots[i].revoked ? "idle" : i === 1 ? "done" : "blocked",
            completion_id: i === 1 ? "finish" : undefined, history_available: true });
          data.panes = [task];
          return data;
        },
      };
      clients.set(pair.daemonId, stub);
      return stub;
    };
    catalog.setComputers(pairs);
    const choose = async i => {
      await ctrl.establish(pairs[i], connect);
      ctrl.stopPolling();
      await window.qa.render();
    };
    window.allQA = { connection, slots, pairs, clients, choose, state, nav, catalog, pane, ctrl,
      read: () => pageModel.readComputerAttention(), current: () => pairs.findIndex(p => p.daemonId === catalog.currentDaemonId()) };
    window.qa.clearCalls();
    await choose(0);
  });
  const overview = page.locator(".all-computers");
  await overview.waitFor({ timeout: 4000 });
  const status = () => page.evaluate(() => window.allQA.read().map(r =>
    [r.name, r.waiting, r.finished, !!r.verifiedAt, !!r.targets[0]?.proof]));
  check(await overview.evaluate(el => el.offsetHeight >= 44 && el.scrollWidth <= el.clientWidth + 1), "compact switch target");
  const start = await status();
  check(start.length === 4 && start.filter(row => !row[3]).length === 3, "unseen computers counted " + JSON.stringify(start));
  const preview = page.locator('.inbox-first:visible').first();
  check((await preview.textContent()).includes('Studio') && (await preview.textContent()).includes('Review 0'), 'missing machine and task');
  await page.evaluate(() => {
    const state = window.allQA;
    state.slots[0].wait = new Promise(resolve => { state.resume = resolve; });
    void state.ctrl.refreshSnapshot();
  });
  await press(preview);
  await page.evaluate(() => window.allQA.resume());
  await page.waitForFunction(() => window.allQA.nav.currentScreen() === 'pane' && window.allQA.current() === 0);
  check(await page.evaluate(() => window.allQA.state.openPaneId() === window.allQA.pane), 'quick preview opened wrong request');
  await page.evaluate(async () => { for (const i of [1, 2, 3]) await window.allQA.choose(i); });
  const seen = await status();
  check(seen.every(r => r[3] && r[4] && r[1] + r[2] === 1), "retained states " + JSON.stringify(seen));
  check(seen.find(r => r[0] === "Laptop")[2] === 1, "unread completion missing");
  const counts = () => page.evaluate(() => window.allQA.slots.map(s => s.reads).join(","));
  const open = async () => {
    await press(overview);
    await page.locator(".computer-inbox[open]").waitFor({ timeout: 4000 });
    await page.waitForTimeout(290);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll(".computer-inbox .menu-choice")].every(el => el.offsetHeight >= 44)),
    "inbox layout");
  };
  const pick = async i => press(page.locator(".computer-inbox .menu-choice").filter({ hasText: "Review " + i }));
  await page.evaluate(() => { window.allQA.connection.setNetworkOnline(false); });
  const offline = await counts();
  await open();
  await pick(0);
  await page.waitForFunction(() => !document.querySelector("dialog[open]"));
  await page.waitForTimeout(305);
  check(await counts() === offline && await page.evaluate(() => window.allQA.current() === 3), "offline tap switched computers");
  await page.evaluate(() => { window.allQA.connection.setNetworkOnline(true); });
  const before = await counts();
  await open();
  check(await counts() === before, "opening the inbox polled computers");
  check(await page.locator('.computer-inbox .card-status.is-blocked').count() === 3, 'missing blocked summaries');
  const currentTask = page.locator('.computer-inbox .menu-choice').filter({hasText:'Review 3'}).first();
  await page.evaluate(async () => {
    const state = window.allQA;
    state.slots[3].revoked = true;
    await state.ctrl.refreshSnapshot();
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.computer-inbox .menu-choice')].some(item => item.disabled && item.textContent.includes('Review 3')));
  await page.evaluate(async () => {
    const state = window.allQA;
    state.slots[3].revoked = false;
    state.slots[3].emit('checking');
  });
  check(await currentTask.isDisabled(), 'checking left an actionable request');
  await page.evaluate(async () => {
    const state = window.allQA;
    const slot = state.slots[3];
    const {composeBlock} = await import('/src/features/session/compose-connection.ts');
    const {queueKey} = await import('/src/features/session/guided/keys.ts');
    state.blocked = () => {
      if (!composeBlock()) return false;
      queueKey('enter');
      return !window.qa.calls.some(call => call.method === 'sendKeys');
    };
    slot.wait = new Promise(resolve => { state.finishOld = resolve; });
    state.earlierReads = slot.reads;
    slot.emit('connected');
  });
  await page.waitForFunction(() => window.allQA.slots[3].reads > window.allQA.earlierReads);
  check(await page.evaluate(() => {
    const state = window.allQA;
    const slot = state.slots[3];
    slot.emit('checking');
    slot.wait = new Promise(resolve => { state.finishFresh = resolve; });
    slot.emit('connected');
    state.finishOld();
    return state.blocked();
  }), 'reconnected before recovery');
  await page.waitForFunction(() => window.allQA.slots[3].reads > window.allQA.earlierReads + 1);
  check(await page.evaluate(() => window.allQA.blocked()), 'stale snapshot unlocked writes');
  await page.evaluate(() => window.allQA.finishFresh());
  await page.waitForFunction(() => window.allQA.read()[0].verifiedAt && window.allQA.read()[0].waiting);
  check(await currentTask.isEnabled(), 'restored request stayed disabled');
  if (await page.locator(".rail .all-computers:visible").count()) {
    await pick(3);
    await page.waitForFunction(() => window.allQA.current() === 3 && window.allQA.nav.currentScreen() === "pane");
    await open();
  }
  await page.evaluate(() => {
    const body = document.querySelector('.computer-inbox[open] .sheet-body');
    body.addEventListener('click', () => { window.savedInboxTop = body.scrollTop; }, {capture:true, once:true});
    body.scrollTop = 60;
  });
  await pick(0);
  await page.waitForFunction(() => window.allQA.current() === 0 && window.allQA.nav.currentScreen() === "pane", null, { timeout: 5800 });
  check(await page.evaluate(() => window.allQA.state.openPaneId() === window.allQA.pane), "wrong pane");
  await press(page.locator('.inbox-next:visible').first());
  await page.waitForFunction(() => window.allQA.current() === 2 && window.allQA.nav.currentScreen() === 'pane');
  await press(page.locator('.inbox-return:visible').first());
  await page.locator('.computer-inbox[open]').waitFor();
  const first = await page.locator('.computer-inbox[open] .menu-section-title').first().textContent();
  check(first.includes('Mini'), 'lost inbox order: ' + first);
  await page.waitForTimeout(300);
  const position = await page.evaluate(() => {
    const body = document.querySelector('.computer-inbox[open] .sheet-body');
    return [window.savedInboxTop, body.scrollTop, body.scrollHeight - body.clientHeight];
  });
  check(Math.abs(position[1] - Math.min(position[0], position[2])) < 2, 'lost list offset ' + position);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await page.evaluate(async () => {
    window.allQA.slots[2].owner++;
    await window.allQA.choose(3);
  });
  await open();
  await pick(2);
  await page.waitForFunction(() => window.allQA.current() === 2);
  await page.waitForTimeout(400);
  check(await page.evaluate(() => window.allQA.nav.currentScreen() === "home" && window.allQA.clients.size === 4),
    "a changed occupant was opened");
  // A user moving on during a slow switch must not be taken to a pane
  // when the delayed read arrives. The cached destination paints immediately.
  await page.evaluate(() => {
    const q = window.allQA;
    q.ctrl.stopPolling();
    q.slots[0].wait = new Promise(done => { q.finish = done; });
    q.prior = q.slots[0].reads;
  });
  await open();
  await pick(0);
  await page.waitForFunction(() => window.allQA.current() === 0 && window.allQA.slots[0].reads > window.allQA.prior);
  check(await page.evaluate(() => window.allQA.nav.currentScreen() === "home"), "opened a cached result before refresh");
  await press(page.locator(".herd-search:visible,.rail-search:visible").first());
  await page.locator(".palette-input").waitFor({ timeout: 4600 });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog[open]"));
  await page.evaluate(() => { window.allQA.finish(); });
  await page.waitForFunction(() => window.allQA.read()[0].verifiedAt > 0);
  await page.waitForTimeout(310);
  check(await page.evaluate(() => window.allQA.nav.currentScreen() === "home"), "a newer gesture lost to the pending jump");
  const search = async query => {
    await press(page.locator(".herd-search:visible,.rail-search:visible").first());
    const input = page.locator(".palette-input:visible");
    await input.waitFor({ timeout: 4000 });
    await page.waitForTimeout(290);
    await input.fill(query);
    await page.waitForTimeout(290);
  };
  const hits = page.locator(".palette-row.is-session:visible");
  const priorSearch = await counts();
  await search("Review");
  check(await hits.count() === 4, "search missed a retained computer");
  check(await hits.first().getAttribute("data-daemon-id") === null, "current computer did not lead search");
  await page.locator(".palette-input:visible").fill("Laptop");
  await page.waitForTimeout(290);
  check(await hits.count() === 1 && await hits.first().getAttribute("data-daemon-id") ===
    await page.evaluate(() => window.allQA.pairs[1].daemonId), "computer name did not find its sessions");
  check(await page.locator(".palette-computer:visible").count() === 1, "cached result has no computer label");
  check(await counts() === priorSearch, "search polled another computer");
  check(await hits.first().evaluate(el => el.getBoundingClientRect().height >= 44 &&
    document.documentElement.scrollWidth <= innerWidth), "cross-computer result layout");
  await page.evaluate(() => window.allQA.connection.setNetworkOnline(false));
  await press(hits.first());
  await page.waitForFunction(() => !document.querySelector("dialog[open]"));
  await page.waitForTimeout(310);
  check(await counts() === priorSearch && await page.evaluate(() => window.allQA.current() === 0),
    "offline search switched computers");
  await page.evaluate(() => {
    window.allQA.connection.setNetworkOnline(true);
    window.allQA.slots[1].owner++;
  });
  await search("Laptop");
  await press(hits.first());
  await page.waitForFunction(() => window.allQA.current() === 1);
  await page.waitForTimeout(420);
  check(await page.evaluate(() => window.allQA.nav.currentScreen() === "home"), "search opened a changed occupant");
  await page.evaluate(async () => { await window.allQA.choose(0); });
  await search("Laptop");
  // The result must work from touch and from the palette's keyboard selection.
  if (touch) await press(hits.first());
  else await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.allQA.current() === 1 && window.allQA.nav.currentScreen() === "pane");
  check(await page.evaluate(() => window.allQA.state.openPaneId() === window.allQA.pane), "search opened another pane");
  await page.evaluate(async () => { await window.allQA.choose(0); });
  await open();
  await page.evaluate(() => { window.allQA.slots[3].revoked = true; });
  await pick(3);
  await page.waitForFunction(() => window.allQA.current() === 3 && window.allQA.read()[0].verifiedAt && !window.allQA.read()[0].waiting);
  check(await page.evaluate(() => window.allQA.nav.currentScreen() === 'home'), 'revoked request opened a pane');
  await page.evaluate(() => window.allQA.choose(0));
  await page.evaluate(async () => {
    const state = window.allQA;
    state.slots[0].same = state.slots[2].same = true;
    await state.ctrl.refreshSnapshot();
    await state.choose(2);
    state.ctrl.startPolling();
  });
  await open();
  const shared = page.locator('.computer-inbox .menu-choice').filter({hasText:'Review Shared'});
  check(await shared.count() === 2, 'same-name requests missing');
  await press(shared.first());
  await page.waitForFunction(() => window.allQA.nav.currentScreen() === 'pane');
  check(await page.evaluate(() => window.allQA.current() === 2), 'wrong same-name machine');
  await page.locator('.term:visible,.needs-screen:visible').filter({hasText:'fixture-2'}).first().waitFor();
  // Unpairing or changing the matched device must remove the old projection.
  check(await page.evaluate(async () => {
    const q = window.allQA;
    q.catalog.setComputers(q.pairs.map((p, i) => i === 1 ? { ...p, deviceId: "new-device" } : p));
    await window.qa.render();
    const laptop = q.read().find(r => r.name === "Laptop");
    return !laptop.verifiedAt && !laptop.targets.length;
  }), "re-paired machine exposed old inbox");
  check(await page.evaluate(() => !window.qa.calls.some(c => ["promptAgent", "sendKeys", "sendText", "terminalInput",
    "createTab", "createConversation"].includes(c.method))), "switch issued user input");
  return { computers: 4, reused: true, changedOwner: "stopped", revoked: "stopped", position };
})
