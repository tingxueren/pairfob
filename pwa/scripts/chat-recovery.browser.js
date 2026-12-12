/** Run against the isolated QA app. Never attach a real terminal or send live input. */
(async function checkChatRecovery(page, { name, touch }) {
  const assert = (ok, message) => { if (!ok) throw new Error(name + ": " + message); };
  const press = loc => touch ? loc.tap() : loc.click();
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.goto(new URL("/qa/index.html?lang=zh&scene=chat-complete", page.url()).href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  const field = page.locator(".agent-compose textarea:visible").first();
  const send = page.locator(".agent-compose .send-btn");
  await press(field);
  await field.fill("草稿");
  await field.evaluate(f => {
    f.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    f.value += "ni";
    f.dispatchEvent(new InputEvent("input", { inputType: "insertCompositionText", isComposing: false, bubbles: true }));
  });
  await settle();
  assert(await send.isDisabled(), "send/stop must be disabled while composing");
  const box = await send.boundingBox();
  assert(box, "missing compose action");
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await settle();
  const prompts = () => page.evaluate(() => window.qa.calls.filter(c => c.method === "promptAgent").map(c => c.args[0].text));
  assert(!(await prompts()).length, "sent a stale draft during composition");
  await press(field);
  await field.evaluate(f => {
    f.value = "草稿你好";
    f.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "好", isComposing: false, bubbles: true }));
  });
  await settle();
  await press(send);
  await page.waitForFunction(() => window.qa.calls.some(c => c.method === "promptAgent"), undefined, { timeout: 5000 });
  const submitted = await prompts();
  assert(submitted.length === 1 && submitted[0] === "草稿你好", "missing, partial or duplicate prompt");

  await page.evaluate(async () => {
    await window.qa.setScene("chat-pi-long");
    await window.qa.refreshChat();
    await document.fonts.ready;
  });
  await settle();
  const stream = page.locator(".agent-stream");
  const place = await stream.evaluate(s => {
    s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.36);
    return s.scrollTop;
  });
  assert(place > 32, "long transcript missing");
  const jump = page.locator(".agent-jump");
  await jump.waitFor({ state: "visible" });
  assert((await jump.innerText()).includes("回到最新"), "marked already read text as unread");
  await page.evaluate(async () => {
    const path = "/src/features/session/chat/agent-chat-controller.ts";
    const url = performance.getEntriesByType("resource").find(e => new URL(e.name).pathname === path)?.name;
    const controller = await import(url || path);
    controller.leaveAgentChat();
    await window.qa.render();
    controller.enterAgentChat();
    await window.qa.render();
  });
  await settle();
  const restored = await stream.evaluate(s => s.scrollTop);
  assert(Math.abs(restored - place) <= 2, "re-entry moved from " + place + " to " + restored);
  if (touch) assert(!(await field.evaluate(f => f === document.activeElement)), "raised keyboard while reading");
  await page.evaluate(async () => { window.qa.appendChatTurn(); await window.qa.refreshChat(); });
  await settle();
  assert((await jump.innerText()) !== "回到最新", "missing unread indicator");
  await press(jump);
  await page.waitForFunction(() => {
    const s = document.querySelector(".agent-stream");
    return s.scrollHeight - s.scrollTop - s.clientHeight < 32;
  });
  const snapshot = await page.evaluate(() => window.qa.snapshot());
  assert(!snapshot.errors.length && !snapshot.overflow.documentX, "QA error or overflow");
  return { name, submitted: submitted.length, place, restored, jumped: true };
})
