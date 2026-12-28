/** A dock press must not send an IME candidate or interrupt the running pane. QA only. */
(async function checkComposeSafety(page, { name, touch }) {
  const assert = (v, why) => { if (!v) throw new Error(name + ": " + why); };
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const press = loc => touch ? loc.tap() : loc.click();
  const calls = () => page.evaluate(() => window.qa.calls.filter(c =>
    ["sendKeys", "sendText", "promptAgent", "terminalInput"].includes(c.method)));
  await page.goto(new URL("/qa/index.html?lang=zh&scene=chat", page.url()).href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  for (const [scene, selector] of [
    ["chat", ".agent-compose textarea"],
    ["guided", "textarea[name=pairfob-compose]"],
    ["terminal-frame", ".full-terminal-compose-input"],
  ]) {
    await page.evaluate(n => window.qa.setScene(n), scene);
    const field = page.locator(selector + ":visible").first();
    const button = page.locator(".send-btn:visible,.full-terminal-compose-send:visible").first();
    await press(field);
    await settle();
    if (scene === "chat") assert(await button.getAttribute("data-send-kind") === "stop", "fixture needs a working agent");
    await field.evaluate(field => {
      window.qa.clearCalls();
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles:true }));
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles:true, data:'' }));
      field.value = '模拟听写';
      field.dispatchEvent(new InputEvent('input', { bubbles:true, inputType:'insertReplacementText', data:field.value }));
    });
    await settle();
    assert(!(await calls()).length && await field.inputValue() === '模拟听写', scene + ' submitted replacement text');
    await field.fill('');
    await field.evaluate(field => {
      field.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
      field.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', keyCode:229, isComposing:true, bubbles:true}));
      field.value = '候选';
      field.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true, data:field.value}));
      field.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:field.value}));
      field.dispatchEvent(new KeyboardEvent('keyup', {key:'Enter', bubbles:true}));
    });
    await settle();
    assert(!(await calls()).length && await field.inputValue() === '候选', scene + ' sent candidate Enter');
    await field.fill('');
    await field.evaluate(f => {
      window.qa.clearCalls();
      f.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      f.value = "ni";
      f.dispatchEvent(new InputEvent("input", { inputType: "insertCompositionText", isComposing: false, bubbles: true }));
      f.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", code: "Enter", isComposing: true, bubbles: true, cancelable: true}));
    });
    await settle();
    assert(await button.isDisabled() && await button.getAttribute("data-send-kind") === "send", scene + " unguarded action");
    const box = await button.boundingBox();
    assert(box, scene + " missing action");
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (touch) await page.touchscreen.tap(x, y);
    else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.waitForTimeout(550);
      await page.mouse.up();
    }
    await field.evaluate(f => f.form.requestSubmit());
    await settle();
    assert(!(await calls()).length && await field.inputValue() === "ni", scene + " wrote during composition");
    await field.evaluate(f => {
      f.value = "你！";
      f.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "！", isComposing: false }));
    });
    await settle();
    assert(!(await calls()).length && await button.isEnabled(), scene + " replayed an old press or kept the IME locked");
    await field.evaluate(field => {
      field.value += "\n粘贴";
      field.dispatchEvent(new InputEvent("input", {inputType: "insertFromPaste", data: "\n粘贴", bubbles: true}));
    });
    await settle();
    assert(!(await calls()).length && await field.inputValue() === "你！\n粘贴", scene + " submitted a multiline paste");
    await field.fill("你！");
    await press(button);
    const count = scene === "chat" ? 1 : 2;
    await page.waitForFunction(n => window.qa.calls.filter(c =>
      ["sendKeys", "sendText", "promptAgent", "terminalInput"].includes(c.method)).length >= n, count, { timeout: 5000 });
    await settle();
    const sent = await calls();
    assert(sent.length === count, scene + " duplicate input");
    if (scene === "chat") {
      assert(sent[0].method === "promptAgent" && sent[0].args[0].text === "你！", "wrong prompt");
    } else if (scene === "guided") {
      assert(sent[0].method === "sendText" && sent[0].args[1] === "你！"
        && sent[1].method === "sendKeys" && sent[1].args[1].join() === "enter", "wrong guided submission");
    } else {
      const data = sent.map(c => new TextDecoder().decode(new Uint8Array(c.args[2])));
      assert(sent.every(c => c.method === "terminalInput") && data[0] === "你！" && data[1] === "\r", "wrong terminal bytes");
    }
  }
  return { name, protectedDocks: 3 };
})
