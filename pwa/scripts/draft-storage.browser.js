/** Exercise the actual browser's key cloning and transactions on loopback.
 * All other databases and network calls retain the normal QA isolation. */
(async function checkDraftStorage(page, { name }) {
  const url = new URL("/qa/index.html?scene=home-busy", page.url());
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw Error("Loopback only");
  const scope = "qa-vault-" + Math.random().toString(36).slice(2);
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
    try {
      await settings.setDraftRecovery(true);
      check(settings.draftSettings().error && !db.configuredGeneration(), "blocked storage silently enabled");
      window.indexedDB.open = (key, ...args) => key === db.DRAFT_DB ? disk.open(database, ...args) : blocked(key, ...args);
      await settings.setDraftRecovery(true);
      const generation = settings.activeDraftGeneration();
      check(generation, "key clone failed");
      const address = await vault.draftAddress("owner", "computer", generation);
      const other = await vault.draftAddress("other", "computer", generation);
      const save = (target, text) => vault.saveSealedDraft(target, text, () => true);
      const find = target => vault.findSealedDraft(target);
      await save(address, "before");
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
      await settings.setDraftRecovery(true);
      check(settings.activeDraftGeneration() !== generation, "key was not rotated");
      await sleep(260);
      check(await length() === 0, "disable then enable revived a draft");
      await settings.setDraftRecovery(false);
      return { tamperRejected: 3, limit: 32, ageHours: 24, revoked: true, rotated: true, blocked: true };
    } finally {
      window.indexedDB.open = blocked;
      disk.deleteDatabase(database);
    }
  }, { name, scope });
})
