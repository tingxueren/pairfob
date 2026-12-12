/** QA UI check with the real recovery driver and a scripted Ping (no live socket). */
(async function checkForegroundResume(page, { touch = false, name = "phone", output } = {}) {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  await page.goto(new URL("/qa/index.html?scene=guided-draft&lang=en", page.url()).href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  const field = page.locator(".pane-root textarea:visible").first();
  if (touch) await field.tap();
  else await field.click();
  await field.fill("Keep this unfinished draft through app switches");
  if (!touch) { await page.keyboard.press("End"); await page.keyboard.type("."); }
  const draft = await field.inputValue();
  const result = await page.evaluate(async () => {
    const { DirectSessionDriver } = await import("/src/lib/protocol/session-direct.ts");
    const events = [], pending = [];
    let pings = 0;
    const transport = {
      kind: "relay", diagnose() {}, directChannel: () => null,
      rpc: () => { pings++; return new Promise(resolve => pending.push(resolve)); },
      suspend() { throw new Error("a healthy return must not disconnect"); },
    };
    const driver = new DirectSessionDriver({
      stopped: false, networkAvailable: true, networkMode: "relay", options: { p2p: false },
      getTransport: () => transport, prepareRelay() {}, standbyRelay: () => false, cancelPreparedRelay() {},
      emit(event) {
        events.push(event.type);
        window.qa.setConnectionPhase(event.type === "connected" ? "connected" : "verifying");
        window.qa.emit(event);
      },
    });
    const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
    try {
      for (let turn = 0; turn < 5; turn++) {
        driver.setPageHidden(true); driver.setPageHidden(false);
        if (!driver.probe(transport, "probe")) throw new Error("a new return must verify its path");
        if (events.at(-1) !== "checking") throw new Error("input was enabled before verification");
        pending.shift()({}); await settle();
        if (driver.probe(transport, "probe")) throw new Error("duplicate foreground hint reverified the connection");
      }
      await window.qa.render();
      return { pings, events };
    } finally { driver.dispose(); }
  });
  assert(result.pings === 5, "each return must use exactly one Ping");
  assert(result.events.length === 10 && result.events.at(-1) === "connected", "unexpected recovery transitions");
  assert(await field.inputValue() === draft, "the draft changed while recovering");
  const snapshot = await page.evaluate(() => window.qa.snapshot());
  assert(snapshot.errors.length === 0, JSON.stringify(snapshot.errors));
  assert(!snapshot.calls.some(call => ["sendText", "sendKeys", "terminalInput"].includes(call.method)), "recovery sent input");
  assert(snapshot.overflow.documentX === 0, "page overflow after recovery");
  if (output) await page.screenshot({ path: `${output}/foreground-${name}.png`, fullPage: true });
  return { profile: name, returns: 5, pings: result.pings, draftPreserved: true, errors: snapshot.errors };
})
