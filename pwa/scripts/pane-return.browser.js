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
      const allowed = ["pairfob:last-pane:v1", "pairfob:draft-recovery:v1", "pairfob:draft-revocation:v1"];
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
  const drafts = async () => {
    const settings = page.locator(".draft-preference [role=switch]");
    const openSettings = async () => {
      await press(page.locator(".tab-bar-item:visible, .rail-nav-item:visible").last());
      await settings.waitFor();
    };
    await openSettings();
    await page.waitForFunction(() => {
      const toggle = document.querySelector(".draft-preference [role=switch]");
      return !toggle.disabled;
    });
    assert(await settings.getAttribute("aria-checked") === "true",
      "recovery not enabled by default " + await page.locator(".draft-preference").innerText());

    const activate = async (mode, live = false) => {
      await fresh();
      await page.evaluate(async ({ mode, live }) => {
        const { get, pane } = window.rec;
        const choices = await get("/src/features/settings/preferences-store.ts");
        choices.setPaneTermMode(pane, mode);
        choices.setPaneComposeLive(pane, live);
      }, { mode, live });
      await open();
      const actual = await page.evaluate(() => {
        const { session } = window.rec;
        return session.isAgentChat() ? "agent" : session.isFullTerminal() ? "full" : "guided";
      });
      assert(actual === mode, "fixture opened " + actual + " instead of " + mode);
    };
    const storage = async () => page.evaluate(async () => {
      const api = await window.rec.get("/src/lib/draft-storage.ts");
      return api.draftTransaction("readonly", ({ rows, vault }, done) => {
        const read = rows.getAll();
        read.onsuccess = () => done({
          vault: !!vault,
          nonExportable: vault?.key.extractable === false && vault.key.algorithm.name === "AES-GCM",
          rows: read.result.map(row => ({
            keys: Object.keys(row).sort().join(","),
            encrypted: row.ciphertext instanceof ArrayBuffer && row.iv.length === 12,
            size: row.ciphertext.byteLength,
            version: String(row.iv),
          })),
        });
      });
    });
    const count = async (n, why) => {
      for (let i = 0; i < 30; ++i) {
        if ((await storage()).rows.length === n) return;
        await page.waitForTimeout(70);
      }
      throw Error(name + ": " + why + ", rows=" + (await storage()).rows.length);
    };
    const checkStorage = async sample => {
      const data = await storage();
      assert(data.nonExportable && data.rows.length === 1, "key missing or exportable");
      const row = data.rows[0];
      assert(row.keys === "at,ciphertext,daemonId,id,iv" && row.encrypted &&
        row.size === new TextEncoder().encode(sample).length + 16, "unexpected stored fields");
      const leaked = await page.evaluate(value => {
        const stores = [window.recoveryDisk, localStorage, sessionStorage];
        return stores.some(s => Array.from({ length: s.length }, (_, i) => s.getItem(s.key(i))).some(v => v.includes(value)))
          || location.href.includes(value) || JSON.stringify(window.qa.calls).includes(value);
      }, sample);
      assert(!leaked, "draft leaked outside its encrypted entry");
      return row.version;
    };
    const review = page.locator(".draft-return-review");
    const insert = page.locator(".draft-return-insert");
    const clearOfControls = async () => {
      const layout = await page.locator(".draft-return").evaluate(draft => {
        const box = draft.getBoundingClientRect();
        const targets = document.querySelectorAll(".full-terminal-scroll button,.term-jump,.agent-jump");
        return {
          onScreen: box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight,
          blocked: [...targets].some(button => {
            const r = button.getBoundingClientRect();
            return r.width && r.height && r.left < box.right && box.left < r.right &&
              r.top < box.bottom && box.top < r.bottom;
          }),
          small: [...draft.querySelectorAll("button")].some(b => b.offsetWidth < 44 || b.offsetHeight < 44),
        };
      });
      assert(layout.onScreen && !layout.blocked && !layout.small, "draft hit targets " + JSON.stringify(layout));
    };
    const field = page.locator(".agent-dock textarea:visible,.dock-form textarea:visible,.full-terminal-compose-input:visible").first();
    const body = page.locator(".draft-return pre");
    const checkKeyboardLayers = async mode => {
      await press(field);
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, "height", { configurable: true, value: Math.round(innerHeight * 0.55) });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await page.waitForTimeout(400);
      await page.evaluate(async mode => {
        if (mode === "guided") {
          const { get, session } = window.rec;
          const view = await get("/src/features/session/guided/view.ts");
          const term = await get("/src/features/session/guided/term.ts");
          const rows = Array.from({ length: 100 }, (_, index) => `history ${index}`).join("\n");
          session.applyPaneRead(rows, "overlay-test");
          view.patchSessionScreen();
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const host = term.termElement();
          term.restoreTermScroll(host, { top: 0, left: 0, bottom: true });
          host.scrollTop -= 100;
          await new Promise(requestAnimationFrame);
          session.applyPaneRead(rows + "\nnew output", "overlay-next");
          view.patchSessionScreen();
        }
      }, mode);
      await page.waitForTimeout(450);
      if (mode === "guided") await page.locator(".term-jump").waitFor({ timeout: 2000 });
      const result = await page.evaluate(() => {
        const strip = document.querySelector(".keyboard-strip.is-shown");
        const rail = [...document.querySelectorAll(".full-terminal-scroll button")].filter(el => el.offsetWidth);
        const targets = [...rail, ...document.querySelectorAll(".draft-return button, .keyboard-strip.is-shown button, .term-jump:not([hidden]), .dock-form textarea, .send-btn, .full-terminal-compose-input, .full-terminal-compose-send")];
        const blocked = targets.filter(el => {
          const box = el.getBoundingClientRect();
          return box.width && [0.2, 0.5, 0.8].some(fraction => !el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height * fraction)));
        }).map(el => el.className);
        return { blocked, strip: !!strip, rail: rail.length, draft: !!document.querySelector(".draft-return-review") };
      });
      assert(result.draft && !result.blocked.length && result.strip === touch && (!touch || result.rail === 4), `${mode} keyboard layers ${JSON.stringify(result)}`);
      if (touch && mode === "guided") {
        const term = page.locator(".term");
        await term.evaluate(host => { host.scrollTop = host.scrollHeight; });
        await page.waitForFunction(() => document.querySelector(".term.is-pad-lifted"), null, { timeout: 2000 });
        await term.evaluate(host => { host.scrollTop = 0; });
        await page.waitForTimeout(220);
        assert(await term.evaluate(host => {
          const first = host.querySelector(".term-line");
          return !host.classList.contains("is-pad-lifted") && !!document.querySelector(".keyboard-strip.is-shown")
            && first.textContent === "history 0" && first.getBoundingClientRect().top >= host.getBoundingClientRect().top - 1;
        }), "keyboard clipped first history line");
      }
      await field.blur();
      await page.evaluate(() => {
        delete visualViewport.height;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await page.waitForTimeout(400);
    };
    const tested = [];
    for (const mode of ["agent", "guided", "full"]) {
      await reload();
      await activate(mode);
      await field.waitFor();
      const sample = "私人草稿 " + mode + " 🌿\nsecond line";
      await field.fill(sample);
      await count(1, mode + " not captured");
      const version = await checkStorage(sample);
      if (mode === "agent") {
        const index = await page.evaluate(async () => {
          const api = await window.rec.get("/src/lib/draft-storage.ts");
          const computer = window.rec.catalog.currentDaemonId(), generation = api.configuredGeneration();
          const size = async (id, key, at) => (await api.draftIndex(id, key, at)).size;
          return Promise.all([size(computer, generation), size("other-computer", generation),
            size(computer, "another-key"), size(computer, generation, Date.now() + api.DRAFT_TTL)]);
        });
        assert(index.join() === "1,0,0,0", "wrong computer, key or expired index entry");
      }
      const edited = sample + "!";
      await field.fill(edited);
      await page.waitForTimeout(420);
      assert(await checkStorage(edited) !== version, "edit reused a nonce");
      await noWrites();
      await reload();
      const tag = page.locator('.card-main[data-pane-id="b1:p1"] .draft-mark');
      assert(!await tag.count(), "a retained card exposed a draft");
      await fresh();
      await tag.waitFor({ state: "attached", timeout: 5000 });
      assert(!await page.evaluate(text => document.body.textContent.includes(text), sample), "home exposed the draft");
      if (lang === "zh") {
        assert((await tag.textContent()).includes({ agent: "对话", guided: "控制", full: "终端" }[mode]), "wrong draft mode");
      }
      if (mode === "agent") {
        const group = page.locator(".herd-group").filter({ has: tag });
        const toggle = group.locator(".group-title");
        if (await toggle.getAttribute("aria-expanded") === "true") await press(toggle);
        await group.locator(".group-draft").waitFor({ state: "visible", timeout: 3500 });
      }
      await press(page.locator(".herd-search:visible,.rail-search:visible").first());
      await page.locator(".palette-input").fill(lang === "zh" ? "草稿" : "draft");
      const result = page.locator('.palette-row[data-pane-id="b1:p1"] .draft-mark');
      await result.waitFor({ timeout: 5000 });
      assert(await result.textContent() === await tag.textContent(), "search disagrees with the list");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("dialog.command-palette[open]"));
      await page.evaluate(() => window.rec.owner.retireCatalogProof());
      await tag.waitFor({ state: "detached", timeout: 3000 });
      await activate(mode);
      await review.waitFor();
      await clearOfControls();
      if (mode !== "agent") await checkKeyboardLayers(mode);
      assert(await field.inputValue() === "" && !await body.count(), "automatic draft disclosure");
      const height = () => page.locator(".full-terminal-host").first().evaluate(el => el.getBoundingClientRect().height);
      const before = mode === "full" ? await height() : 0;
      await press(review);
      await insert.waitFor();
      await clearOfControls();
      assert(await body.textContent() === edited, "wrong plaintext");
      assert(await field.inputValue() === "", "review wrote into the field");
      if (mode === "full") assert(before === await height(), "preview resized terminal");
      if (touch) assert(!await field.evaluate(el => el === document.activeElement), "review raised the keyboard");
      if (mode !== "agent") {
        await page.evaluate(async () => { window.gate = await window.rec.get("/src/features/session/guided/send-gate.ts"); });
        const [picker] = await Promise.all([page.waitForEvent("filechooser"), press(page.locator(".attach-btn:visible").first())]);
        await picker.setFiles({ name: "upload.txt", mimeType: "text/plain", buffer: Buffer.from("test") });
        await page.locator(".attach-chip").waitFor();
        await press(page.locator(mode === "guided" ? ".dock-form .send-btn" : ".full-terminal-compose-send"));
        await page.waitForFunction(() => window.gate.sendGateSnapshot().waiting, null, { timeout: 1200 });
      }
      await press(insert);
      await page.waitForFunction(value => window.rec.compose.composeDraft() === value, edited);
      if (mode !== "agent") {
        assert(await page.evaluate(() => !window.gate.sendGateSnapshot().waiting && !document.querySelector(".attach-chip-badge.is-ok")), "restored while still armed");
        await page.locator(".attach-chip-badge.is-ok").waitFor();
        await page.waitForTimeout(220);
      }
      assert(await field.inputValue() === edited, "insertion missed field");
      if (touch) assert(!await field.evaluate(el => el === document.activeElement), "restore raised the keyboard");
      await noWrites();
      await field.fill("");
      await count(0, "manual clear did not erase");
      tested.push(mode);
    }
    await reload();
    await activate("guided");
    // Exercise the DOM composition boundary. This is not an iOS keyboard.
    await field.evaluate(el => {
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      el.value = "zhong";
      el.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, inputType: "insertCompositionText" }));
    });
    await page.waitForTimeout(320);
    await count(0, "in-progress composition saved");
    await field.evaluate(el => {
      el.value = "中文";
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
    });
    await count(1, "committed composition missing");
    await checkStorage("中文");
    await page.evaluate(() => window.rec.state.setNetworkOnline(false));
    await field.fill("previously verified, now offline");
    await page.waitForTimeout(420);
    await checkStorage("previously verified, now offline");
    await field.fill("");
    await count(0, "offline clear lost");
    await page.evaluate(() => window.rec.state.setNetworkOnline(true));
    await fresh();
    await noWrites();
    await field.fill("saved in guided only");
    await count(1, "no guided record");
    await reload();
    await page.evaluate(() => window.rec.replace(row => { row.agent_instance_id = "another-owner"; }));
    await fresh();
    await page.waitForTimeout(220);
    assert(!await page.locator(".draft-mark").count(), "reused pane exposed a stale draft");
    await reload();
    await activate("agent");
    await page.waitForTimeout(320);
    assert(!await review.count(), "guided draft leaked to agent chat");
    await reload();
    await activate("guided");
    await review.waitFor();
    await press(review);
    await body.waitFor();
    await field.fill("my newer input");
    assert(!await insert.count(), "old preview still actionable after a new edit");
    await page.waitForTimeout(360);
    await reload();
    await activate("guided");
    await press(review);
    await body.waitFor();
    assert(await body.textContent() === "my newer input", "newer text lost");
    await press(page.locator(".draft-return-discard"));
    await count(0, "discard failed");
    await noWrites();
    await field.fill("temporary material");
    await count(1, "could not stage a draft for disable");
    await reload();
    await openSettings();
    await press(settings);
    await count(0, "switch left drafts");
    assert(!(await storage()).vault, "switch left the encryption key");
    await reload();
    assert(await page.evaluate(() => localStorage.getItem("pairfob:draft-recovery:v1") === "off"), "opt-out lost on reload");
    await activate("guided");
    await field.fill("disabled");
    await page.waitForTimeout(350);
    await count(0, "disabled draft stored");
    assert(!await review.count(), "recovery offered after deletion");
    const leave = () => page.evaluate(async () => {
      const drafts = await window.rec.get("/src/features/session/drafts/compose-drafts.ts");
      drafts.adoptScreen("home");
      await window.qa.render();
    });
    const mark = page.locator('.card-main[data-pane-id="b1:p1"] .draft-mark');
    await leave();
    await mark.waitFor({ state: "attached", timeout: 4000 });
    assert(!await mark.evaluate(el => el.closest(".card-main").textContent.includes("disabled")),
      "in-memory draft exposed in card");
    await open();
    await field.waitFor();
    assert(await field.inputValue() === "disabled", "in-memory draft missing on return");
    await field.fill("");
    await leave();
    await mark.waitFor({ state: "detached", timeout: 4000 });
    await count(0, "in-memory marker enabled storage");
    await noWrites();
    return tested;
  };
  const modes = await drafts();
  await page.evaluate(() => window.endRecoveryTest());
  return { modes, cold: true, changedAgent: "rejected", terminal: "review", dismissed: true };
})
