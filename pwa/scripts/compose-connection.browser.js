/** Faults affect only the isolated QA sockets. Every edit below is a synthetic draft. */
(async function checkComposeConnection(page, { name, touch, lang = name.endsWith("-en") ? "en" : "zh" }) {
  const assert = (ok, why) => { if (!ok) throw Error(name + ": " + why); };
  const press = loc => touch ? loc.tap() : loc.click();
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const inputs = () => page.evaluate(() => window.qa.calls.filter(c =>
    ["sendKeys", "sendText", "promptAgent", "terminalInput"].includes(c.method)).map(c => c.method));
  const set = async next => {
    await page.evaluate(next => {
      const qa = window.qa;
      if (next === "offline" || next === "connected") qa.setConnected(next === "connected");
      else qa.setConnectionPhase(next);
      qa.emit({ type: next === "verifying" ? "checking" : next === "offline" ? "disconnected" :
        next === "connecting" ? "reconnecting" : "connected" });
    }, next);
    await settle();
  };
  await page.goto(new URL("/qa/index.html?lang=" + lang + "&scene=chat-complete", page.url()).href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  for (const [scene, selector] of [
    ["chat-complete", ".agent-compose textarea"],
    ["guided", "textarea[name=pairfob-compose]"],
    ["terminal-frame", ".full-terminal-compose-input"],
  ]) {
    await page.evaluate(n => window.qa.setScene(n), scene);
    const field = page.locator(selector + ":visible").first();
    const button = page.locator(".send-btn:visible,.full-terminal-compose-send:visible").first();
    await press(field);
    await field.fill("保留未发送的文字");
    await page.evaluate(() => window.qa.clearCalls());
    for (const state of ["verifying", "connecting", "offline"]) {
      await set(state);
      assert(await button.isDisabled() && await button.getAttribute("data-connection-block") === state,
        scene + " missing connection status " + state);
      assert(await field.isEditable(), scene + " disabled the draft while " + state);
      await field.fill("测试草稿 " + state);
      await page.waitForTimeout(225);
      const fits = await button.evaluate(b => {
        const label = b.querySelector(".send-label");
        const box = b.getBoundingClientRect();
        return label.textContent.trim().length > 0 && box.right <= innerWidth + 1 && box.left >= -1 &&
          label.scrollWidth <= b.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1;
      });
      assert(fits, scene + " clipped connection label " + state);
      const box = await button.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      if (touch) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await field.evaluate(f => f.form.requestSubmit());
      if (!touch) await field.press("Enter");
      await settle();
      assert(!(await inputs()).length, scene + " wrote while " + state);
      assert(await field.inputValue() === "测试草稿 " + state, scene + " lost draft while " + state);
    }
    await set("connected");
    await page.waitForTimeout(280);
    assert(!(await inputs()).length && await button.isEnabled(), scene + " auto-send or stuck after reconnect");
    assert(!await button.getAttribute("data-connection-block"), scene + " retained stale status");
    await press(button);
    const count = scene === "chat-complete" ? 1 : 2;
    await page.waitForFunction(n => window.qa.calls.filter(c =>
      ["sendKeys", "sendText", "promptAgent", "terminalInput"].includes(c.method)).length >= n, count, { timeout: 4500 });
    await settle();
    assert((await inputs()).length === count, scene + " duplicated explicit send");
  }
  await page.evaluate(() => window.qa.setScene("guided-live"));
  const input = page.locator("textarea[name=pairfob-compose]:visible").first();
  await press(input);
  await page.evaluate(() => window.qa.clearCalls());
  await set("verifying");
  await input.fill("未联网");
  await set("connected");
  await input.press("End");
  await page.keyboard.insertText("之后");
  await page.waitForTimeout(250);
  assert(!(await inputs()).length && await input.inputValue() === "未联网之后",
    "a subsequent live keystroke flushed the offline draft");
  for (const held of ["paneRead", "sendText", "unknown_outcome", "disconnected"]) {
    await page.evaluate(() => window.qa.setScene("guided"));
    const field = page.locator("textarea[name=pairfob-compose]:visible").first();
    await press(field);
    await field.fill("确认后提交");
    await page.evaluate(held => {
      window.qa.clearCalls();
      if (held === "unknown_outcome" || held === "disconnected") window.qa.failNext("sendText", held);
      else window.qa.hold(held);
    }, held);
    await press(page.locator(".send-btn:visible").first());
    const target = held === "paneRead" ? "paneRead" : "sendText";
    await page.waitForFunction(m => window.qa.calls.some(c => c.method === m), target, { timeout: 4500 });
    await set("verifying");
    await set("connected");
    await page.evaluate(m => window.qa.release(m), held);
    await page.waitForTimeout(350);
    const calls = await inputs();
    const unsent = held === "paneRead" || held === "disconnected";
    assert(calls.join() === (held === "paneRead" ? "" : "sendText"), held + " resumed a guarded write or Enter");
    assert(await field.inputValue() === (unsent ? "确认后提交" : ""), held + " recovered the wrong draft");
  }
  for (const fault of ["double", "unknown_outcome"]) {
    await page.evaluate(() => window.qa.setScene("chat-complete"));
    const draft = page.locator(".agent-compose textarea:visible").first();
    const submit = page.locator(".agent-compose .send-btn:visible").first();
    await press(draft);
    await draft.fill("只提交一次");
    await page.evaluate(fault => {
      window.qa.clearCalls();
      if (fault === "double") window.qa.hold("promptAgent");
      else window.qa.failNext("promptAgent", fault);
    }, fault);
    const box = await submit.boundingBox();
    const pointer = () => touch ? page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2) :
      page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await pointer();
    if (fault === "double") {
      await pointer();
      await page.evaluate(() => window.qa.release("promptAgent"));
    }
    await page.waitForFunction(() => window.qa.calls.some(c => c.method === "promptAgent"), null, { timeout: 4500 });
    await page.waitForTimeout(300);
    await set("verifying");
    await set("connected");
    await page.waitForTimeout(250);
    const writes = await page.evaluate(() => window.qa.calls.filter(c => c.kind === "mutation").map(c => c.method));
    assert(writes.length === 1 && writes[0] === "promptAgent", fault + " submitted more than once");
    assert(await draft.inputValue() === "", fault + " put a possibly sent message back into the draft");
  }
  return { protectedDocks: 3, blockedStates: 3, manualRecovery: true, duplicateWrites: 0 };
})
