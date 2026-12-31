/** Exercise the actual browser's key cloning and transactions on loopback.
 * All other databases and network calls retain the normal QA isolation. */
(async function checkDraftStorage(page, { name }) {
  const url = new URL("/qa/index.html?scene=home-busy", page.url());
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw Error("Loopback only");
  const scope = "qa-vault-" + Math.random().toString(36).slice(2);
  const tabs = await Promise.all([page.context().newPage(), page.context().newPage()]);
  const probeUrl = new URL(`/${scope}`, url).href;
  try {
    for (const tab of tabs) {
      await tab.route(probeUrl, route => route.fulfill({ contentType: "text/html", body: "<title>vault</title>" }));
      await tab.goto(probeUrl);
      await tab.evaluate(async scope => {
        const disk = window.indexedDB;
        const preferences = window.localStorage;
        Object.defineProperty(window, "indexedDB", { value: {
          open: (key, ...args) => disk.open(scope + key, ...args),
        } });
        Object.defineProperty(window, "localStorage", { value: {
          getItem: key => preferences.getItem(scope + key),
          setItem: (key, value) => preferences.setItem(scope + key, value),
          removeItem: key => preferences.removeItem(scope + key),
        } });
        window.vault = await import("/src/lib/draft-vault.ts");
        window.storage = await import("/src/lib/draft-storage.ts");
        window.cleanup = () => {
          preferences.removeItem(scope + storage.DRAFT_PREFERENCE);
          preferences.removeItem(scope + storage.DRAFT_REVOCATION);
          disk.deleteDatabase(scope + storage.DRAFT_DB);
        };
      }, scope + "-race-");
    }
    const [late, winner] = tabs;
    await late.evaluate(async () => {
      const started = Promise.withResolvers();
      crypto.subtle.decrypt = () => new Promise((_, reject) => {
        window.failProbe = () => reject(Error("probe timeout"));
        started.resolve();
      });
      window.pending = vault.enableDraftStorage(true).then(() => false, () => true);
      await started.promise;
      if (storage.draftPreference() !== null) throw Error("unverified generation visible");
    });
    await winner.evaluate(async () => {
      const generation = await vault.enableDraftStorage(true);
      window.address = await vault.draftAddress("pane", "computer", generation);
      await vault.saveSealedDraft(address, "other tab", () => true);
      window.receipt = await vault.findSealedDraft(address);
      if (!receipt) throw Error("concurrent save failed");
    });
    await late.evaluate(async () => {
      failProbe();
      if (!await pending) throw Error("self-test failure ignored");
      delete crypto.subtle.decrypt;
    });
    await winner.evaluate(async () => {
      if (storage.configuredGeneration() !== address.generation || await vault.openSealedDraft(address, receipt) !== "other tab") {
        throw Error("failed tab destroyed winner's draft");
      }
    });
    const shared = await late.evaluate(async () => {
      const settings = await import("/src/features/session/recovery/draft-settings.ts");
      window.queue = await import("/src/features/session/recovery/draft-queue.ts");
      await settings.setDraftRecovery(true);
      window.target = queue.targetFor({ identity: "pane", daemonId: "computer" }, "full", settings.activeDraftGeneration());
      queue.queueDraft(target, "selection from A");
      await target.writing;
      if (!target.version) throw Error("missing local receipt");
      window.holdEncryption = async write => {
        const started = Promise.withResolvers();
        const wait = Promise.withResolvers();
        const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
        crypto.subtle.encrypt = async (...args) => {
          started.resolve();
          await wait.promise;
          return encrypt(...args);
        };
        const result = write();
        window.finishWrite = () => {
          delete crypto.subtle.encrypt;
          wait.resolve();
          return result;
        };
        await started.promise;
      };
      window.owned = target.version;
      await holdEncryption(() => {
        queue.queueDraft(target, "delayed replacement A");
        queue.flushDraft(target);
        return target.writing;
      });
      return target.address;
    });
    await winner.evaluate(async shared => {
      await vault.saveSealedDraft(shared, "newer draft B", () => true);
      window.newer = await vault.findSealedDraft(shared);
    }, shared);
    await late.evaluate(async () => {
      await finishWrite();
      if (target.version !== owned) throw Error("stale write took ownership");
      queue.queueDraft(target, "");
      await target.writing;
      const other = await vault.draftAddress("delayed", "computer", target.generation);
      await holdEncryption(() => vault.saveSealedDraft(other, "delayed A", () => true));
    });
    await winner.evaluate(async shared => {
      if (await vault.openSealedDraft(shared, newer) !== "newer draft B") throw Error("stale clear erased newer draft");
      await new Promise(resolve => setTimeout(resolve, 20));
      await vault.saveSealedDraft(address, "fresh B", () => true);
      window.fresh = await vault.findSealedDraft(address);
    }, shared);
    await late.evaluate(async () => {
      if (!await finishWrite()) throw Error("unrelated draft failed to commit");
    });
    await winner.evaluate(async shared => {
      if (await vault.openSealedDraft(address, fresh) !== "fresh B") throw Error("late prune erased newer session");
      await vault.disableDraftStorage(shared.generation);
    }, shared);
    await late.evaluate(async () => {
      const started = Promise.withResolvers();
      const wait = Promise.withResolvers();
      window.resume = wait.resolve;
      const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
      crypto.subtle.decrypt = async (...args) => {
        started.resolve();
        await wait.promise;
        return decrypt(...args);
      };
      window.stale = vault.enableDraftStorage();
      await started.promise;
    });
    await winner.evaluate(async () => {
      const generation = await vault.enableDraftStorage();
      if (!generation) throw Error("second enable failed");
      await vault.disableDraftStorage(generation);
    });
    await late.evaluate(async () => {
      resume();
      if (await stale || storage.draftPreference() !== "off") throw Error("stale enable revived an opted-out vault");
      if (await storage.draftTransaction("readonly", ({ vault }, done) => done(!!vault))) throw Error("key returned after off");
    });
  } finally {
    await tabs[0].evaluate(() => window.cleanup?.());
    await Promise.all(tabs.map(tab => tab.close()));
  }
  url.searchParams.set("vault", scope);
  await page.addInitScript(({ scope }) => {
    if (new URL(location.href).searchParams.get("vault") === scope) window.draftTestDB = window.indexedDB;
  }, { scope });
  await page.goto(url.href);
  await page.waitForFunction(() => window.qa);
  return page.evaluate(async ({ name, scope }) => {
    await window.qa.ready;
    const get = path => import(performance.getEntriesByType("resource").find(e => new URL(e.name).pathname === path)?.name || path);
    const db = await get("/src/lib/draft-storage.ts");
    const vault = await get("/src/lib/draft-vault.ts");
    const settings = await get("/src/features/session/recovery/draft-settings.ts");
    const jobs = await get("/src/features/session/recovery/draft-queue.ts");
    const environment = await get("/qa/environment.ts");
    const check = (ok, why) => { if (!ok) throw new Error(name + ": " + why); };
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const disk = window.draftTestDB;
    const blocked = window.indexedDB.open;
    check(window.indexedDB !== disk, "the fixture must isolate storage");
    const database = scope + db.DRAFT_DB;
    const transaction = fn => db.draftTransaction("readwrite", ({ rows }, done) => {
      const all = rows.getAll();
      all.onsuccess = () => done(fn(rows, all.result));
    });
    const length = () => transaction((_, rows) => rows.length);
    const change = update => transaction((rows, entries) => {
      const entry = entries[0];
      update(entry);
      rows.put(entry);
    });
    const eventually = async (n, why) => {
      for (let i = 0; i < 35; i++) {
        if (await length() === n) return;
        await sleep(45);
      }
      throw Error(why);
    };
    let release;
    const restart = async () => {
      release?.();
      release = settings.bindDraftSettings();
      for (let attempt = 0; attempt < 100 && settings.draftSettings().busy; attempt++) await sleep(25);
      check(!settings.draftSettings().busy, "initialization stalled");
    };
    try {
      await restart();
      check(!settings.draftSettings().error && !settings.activeDraftGeneration() && db.draftPreference() === null, "blocked default");
      await settings.setDraftRecovery(true);
      check(settings.draftSettings().error === "unavailable" && !db.configuredGeneration(), "blocked storage silently enabled");
      window.indexedDB.open = (key, ...args) => key === db.DRAFT_DB ? disk.open(database, ...args) : blocked(key, ...args);
      await Promise.all([restart(), vault.enableDraftStorage(true)]);
      const generation = settings.activeDraftGeneration();
      check(generation && generation === db.configuredGeneration(), "default key clone failed");
      const address = await vault.draftAddress("owner", "computer", generation);
      const other = await vault.draftAddress("other", "computer", generation);
      const save = (target, text) => vault.saveSealedDraft(target, text, () => true);
      const find = target => vault.findSealedDraft(target);
      await save(address, "before");
      check(await vault.enableDraftStorage(true) === generation, "late tab rotated key");
      await restart();
      const first = await find(address);
      check(await vault.openSealedDraft(address, first) === "before", "key clone");
      check(!await find(other), "scope confusion");
      await save(address, "after");
      check(!await vault.openSealedDraft(address, first), "old preview decrypted a replacement");
      check(!await vault.eraseSealedDraft(address, first.version), "late discard erased a replacement");
      const second = await find(address);
      check(second.version !== first.version, "nonce reuse");
      // Authenticity covers the address, age and bytes of the encrypted record.
      const reject = async (target, receipt, why) => {
        let opened = null;
        try { opened = await vault.openSealedDraft(target, receipt); } catch {}
        check(!opened, why);
      };
      await change(entry => { entry.at--; });
      await reject(address, second, "age tampering");
      await save(address, "sample");
      await change(entry => { new Uint8Array(entry.ciphertext)[0] ^= 1; });
      await reject(address, await find(address), "ciphertext tampering");
      await save(address, "sample");
      await change(entry => { entry.id = other.id; });
      await reject(other, await find(other), "record moved to a new scope");
      await db.forgetComputerDrafts("computer");
      check(await length() === 0, "unpair left records");
      await save(address, "expired");
      environment.advanceClock(db.DRAFT_TTL);
      check(!await find(address) && await length() === 0, "expiry not enforced");
      const owner = { identity: "pane", daemonId: "queue" };
      const target = jobs.targetFor(owner, "agent", generation);
      jobs.queueDraft(target, "old");
      jobs.queueDraft(target, "new");
      jobs.flushDraft(target);
      await eventually(1, "flush lost");
      const queued = await target.address;
      check(await vault.openSealedDraft(queued, await find(queued)) === "new", "out of order edit");
      for (let index = 0; index < 64; index++) jobs.targetFor({ ...owner, identity: `empty:${index}` }, "agent", generation);
      const remounted = jobs.targetFor(owner, "agent", generation);
      jobs.queueDraft(remounted, "");
      await eventually(0, "empty views evicted a saved receipt");
      jobs.queueDraft(target, "saved again");
      await target.writing;
      jobs.queueDraft(target, "late save");
      jobs.flushDraft(target);
      jobs.queueDraft(target, "");
      await eventually(0, "send or clear left a saved draft");
      jobs.queueDraft(target, "revoked");
      await db.forgetComputerDrafts("queue");
      await sleep(260);
      check(await length() === 0, "stale write survived forget");
      for (let i = 0; i < 35; ++i) {
        environment.advanceClock(10);
        await save(await vault.draftAddress(String(i), i < 34 ? "first" : "second", generation), "text");
      }
      check(await length() === 32, "unbounded history");
      check(!await find(await vault.draftAddress("0", "first", generation)), "oldest entry not evicted");
      await db.forgetComputerDrafts("first");
      check(await length() === 1, "forget removed another computer");
      const late = jobs.targetFor({ identity: "q", daemonId: "another" }, "guided", generation);
      jobs.queueDraft(late, "disabled");
      await settings.setDraftRecovery(false);
      await restart();
      check(localStorage.getItem(db.DRAFT_PREFERENCE) === "off" && !settings.activeDraftGeneration(), "opt-out lost");
      check(await length() === 0 && await db.draftTransaction("readonly", ({ vault }, done) => done(!vault)), "disabled vault remained");
      await settings.setDraftRecovery(true);
      check(settings.activeDraftGeneration() !== generation, "key was not rotated");
      await sleep(260);
      check(await length() === 0, "disable then enable revived a draft");
      await settings.setDraftRecovery(false);
      localStorage.removeItem(db.DRAFT_PREFERENCE);
      await restart();
      check(db.draftPreference() === "off" && !settings.activeDraftGeneration(), "legacy opt-out was lost");
      await settings.setDraftRecovery(true);
      check(settings.activeDraftGeneration(), "legacy opt-in failed");
      await settings.setDraftRecovery(false);
      return { writeCAS: true, latePrune: true, emptyViews: 64, legacyOff: true, staleClear: true, staleEnable: true,
        concurrentFailure: true, tamperRejected: 3, limit: 32, ageHours: 24, revoked: true, rotated: true, blocked: true, automatic: true, off: true };
    } finally {
      release?.();
      window.indexedDB.open = blocked;
      disk.deleteDatabase(database);
    }
  }, { name, scope });
})
