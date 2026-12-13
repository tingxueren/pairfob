/** Code layout must settle before the transcript restores its reading position. */
(async function checkTranscriptLayout(page, { name, touch }) {
  const check = (ok, why) => { if (!ok) throw Error(name + ": " + why); };
  const url = new URL("/qa/index.html?scene=chat-complete&lang=zh", page.url());
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw Error("Fixtures require loopback");
  await page.goto(url.href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(async () => {
    await window.qa.ready;
    await document.fonts.ready;
    const get = path => import(performance.getEntriesByType("resource").find(e => new URL(e.name).pathname === path)?.name || path);
    const catalog = await get("/src/features/computers/catalog-store.ts");
    const ctrl = await get("/src/features/connection/controller.ts");
    const chat = await get("/src/features/session/chat/agent-chat-controller.ts");
    const reading = await get("/src/features/session/chat/chat-reading.ts");
    const wire = catalog.liveSession();
    ctrl.stopPolling();
    const fence = String.fromCharCode(96).repeat(3);
    const items = Array.from({ length: 100 }, (_, i) => [
      { type: "user", text: "Question " + (i + 1) + " 请核对界面和交互。".repeat(7 + i % 12) },
      { type: "assistant", text: "Reply " + (i + 1) + (i % 5 === 0 ? "\n\n" + fence + "sh\nbun test\n" + fence : " 已核对本项变更。") },
    ]).flat();
    const reads = [];
    wire.agentTrace = async (_id, cursor, limit) => {
      const end = cursor === null ? items.length : Number(cursor);
      const first = Math.max(0, end - limit);
      reads.push([cursor === null ? "tail" : "older", limit]);
      return { items: structuredClone(items.slice(first, end)), nextCursor: first ? String(first) : null, truncated: false };
    };
    window.layoutQA = { chat, reading, reads };
    window.qa.clearCalls();
    await chat.refreshAgentTrace();
    await window.qa.render();
  });
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await settle();
  const stream = page.locator(".agent-stream:visible").first();
  const initial = await stream.evaluate(node => ({
    n: node.querySelectorAll(".agent-assistant").length,
    gap: node.scrollHeight - node.scrollTop - node.clientHeight,
    copies: node.querySelectorAll(".md-copy").length,
  }));
  check(initial.n === 25 && initial.copies === 5 && initial.gap < 2, "tail layout " + JSON.stringify(initial));
  const before = await stream.evaluate(node => {
    const first = node.querySelector(".agent-user");
    window.layoutQA.anchor = first.textContent;
    node.scrollTop = 0;
    return first.getBoundingClientRect().top - node.getBoundingClientRect().top;
  });
  await page.waitForFunction(() => document.querySelectorAll(".agent-assistant").length === 100);
  await settle();
  const after = await stream.evaluate(node => {
    const first = [...node.querySelectorAll(".agent-user")].find(row => row.textContent === window.layoutQA.anchor);
    return first.getBoundingClientRect().top - node.getBoundingClientRect().top;
  });
  check(Math.abs(before - after) < 2, "older code blocks moved reading position " + before + "/" + after);
  check(await page.evaluate(() => JSON.stringify(window.layoutQA.reads) === JSON.stringify([["tail", 50], ["older", 200]])),
    "unexpected page reads");
  const checkFolds = async () => {
    const errors = await page.evaluate(() => [...document.querySelectorAll(".agent-user")].filter(row => {
      const text = row.querySelector(".agent-user-text");
      const long = text.scrollHeight > parseFloat(getComputedStyle(text).lineHeight) * 8 + 2;
      return long !== !!row.querySelector(".agent-user-more");
    }).length);
    check(errors === 0, "prompt folding did not follow the reading size");
  };
  for (const size of [22, 12.5, 16]) {
    await page.evaluate(size => window.layoutQA.reading.setChatFontSize(size), size);
    await settle();
    await checkFolds();
  }
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: Math.max(360, viewport.width - 50), height: viewport.height });
  await settle();
  await checkFolds();
  await page.setViewportSize(viewport);
  await settle();
  const lastCopy = page.locator(".agent-stream .md-copy").last();
  if (touch) await lastCopy.tap(); else await lastCopy.click();
  check(await page.evaluate(() => window.qa.calls.some(call => call.method === "clipboard.writeText" && call.args[0] === "bun test")),
    "copy changed the code");
  check(await page.evaluate(() => !window.qa.calls.some(call => ["sendKeys", "sendText", "promptAgent", "terminalInput"].includes(call.method))),
    "layout check sent input");
  return { initial: 25, older: 100, anchorDrift: after - before, fonts: 3, copied: true };
})
