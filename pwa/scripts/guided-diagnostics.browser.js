async page => {
  const browser = page.context().browser();
  const origin = new URL(page.url()).origin;
  const results = [];
  for (const width of [390, 820, 1024, 1440]) {
    const hasTouch = width !== 1440;
    const context = await browser.newContext({ hasTouch, isMobile: width === 390,
      viewport: { width, height: width === 390 ? 844 : hasTouch ? 768 : 900 } });
    const target = await context.newPage();
    const press = locator => hasTouch ? locator.tap() : locator.click();
    const assert = (ok, message) => { if (!ok) throw new Error(`${width}: ${message}`); };
    try {
      await target.goto(`${origin}/qa/index.html?scene=guided&lang=zh`);
      await target.waitForFunction(() => window.qa?.snapshot().ready);
      await target.evaluate(async () => {
        const catalog = await import("/src/features/computers/catalog-store.ts");
        const session = catalog.liveSession();
        const diagnostics = await import("/src/lib/protocol/connection-diagnostics.ts");
        const machine_no = diagnostics.diagnosticMachine(catalog.currentDaemonId());
        session.diagnosticContext = () => ({ machine_no, transport: "relay" });
        const display = await import("/src/features/session/display-diagnostics.ts");
        for (let sample = 0; sample < 10; sample++) display.noteDisplayDelay("guided_patch_slow", 120);
        diagnostics.recordConnectionDiagnostic({ machine_no, event: "direct_failed", reason: "channel_timeout", relay_active: true });
        diagnostics.recordConnectionDiagnostic({ machine_no: diagnostics.diagnosticMachine("fixture-secret"), event: "direct_ready" });
        const capabilities = await import("/src/features/operations/capabilities-store.ts");
        const store = await import("/src/features/session/session-store.ts");
        const view = await import("/src/features/session/guided/view.ts");
        const term = await import("/src/features/session/guided/term.ts");
        await document.fonts.ready;
        capabilities.applyCapabilities({ ...capabilities.operationCapabilities(), terminal_client_scroll: true }, ["codex"]);
        store.applyPaneRead(Array.from({ length: 110 }, (_, index) => `fixture ${index}`).join("\n"), "a".repeat(64));
        view.patchSessionScreen();
        term.stickBottom();
        window.qa.clearCalls();
      });
      const host = target.locator(".term");
      const end = await host.evaluate(element => element.scrollHeight - element.clientHeight);
      assert(end > 100, "fixture has no local scroll space");
      const box = await host.boundingBox();
      const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      if (hasTouch) await press(target.locator(".scroll-up:visible").first());
      else {
        await target.mouse.move(center.x, center.y);
        await target.mouse.wheel(0, -120);
      }
      await target.waitForFunction(max => document.querySelector(".term").scrollTop < max - 15, end, { timeout: 3000 });
      if (hasTouch) await press(target.locator(".scroll-down:visible").first());
      else await target.mouse.wheel(0, 120);
      await target.waitForFunction(max => document.querySelector(".term").scrollTop === max, end, { timeout: 3000 });
      if (hasTouch) {
        const tools = await context.newCDPSession(target);
        for (const type of ["touchStart", "touchMove", "touchEnd"]) {
          const point = type === "touchStart" ? center : { ...center, y: center.y - 95 };
          await tools.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [point] });
        }
      } else {
        await target.mouse.move(center.x, center.y);
        await target.mouse.wheel(0, 150);
      }
      await target.waitForTimeout(250);
      assert(!await target.evaluate(() => window.qa.calls.some(call =>
        ["terminalOpen", "terminalScroll", "sendText", "sendKeys", "terminalInput"].includes(call.method))), "local scroll escaped");

      await target.evaluate(async () => {
        const gate = await import("/src/features/session/guided/send-gate.ts");
        const catalog = await import("/src/features/computers/catalog-store.ts");
        const session = catalog.liveSession();
        const original = session.paneRead.bind(session);
        session.paneRead = async (pane, lines, format) => {
          if (format !== "text") return original(pane, lines, format);
          return window.qa.calls.some(call => call.method === "sendText")
            ? { text: "› 模拟截图咨询\n\n  [Image #1]\n\n  GPT-6.3 Astra · fixture", hash: "c".repeat(64) }
            : { text: "› Ask Codex", hash: "b".repeat(64) };
        };
        gate.connectSendAttachments({ state: () => ({ readyPaths: ["/private/fixture-secret.png"], pending: 0, blocked: 0 }),
          subscribe: () => () => {}, markSent() {}, retryBlocked() {}, dropBlocked() {}, acceptPaste: () => false });
        window.qa.clearCalls();
      });
      const field = target.locator("textarea[name=pairfob-compose]:visible").first();
      await press(field);
      await field.fill("模拟截图咨询");
      await press(target.locator(".send-btn:visible").first());
      await target.waitForFunction(() => window.qa.calls.some(call => call.method === "sendKeys"), null, { timeout: 5000 });
      const sent = await target.evaluate(() => window.qa.calls.filter(call => ["sendText", "sendKeys"].includes(call.method)));
      assert(sent.length === 2 && sent[0].args[1] === "模拟截图咨询\n\n/private/fixture-secret.png", "wrong text or replay");
      const guard = sent[1].args[2];
      assert(sent[1].args[1].join() === "enter" && guard.intent === "submit" && guard.expected_signature === "c".repeat(64)
        && guard.expected_prompt === "› 模拟截图咨询\n\n  [Image #1]", "missing literal or signature");
      await target.evaluate(async () => (await import("/src/features/settings/actions.ts")).openSettingsSection("connection"));
      const download = target.waitForEvent("download");
      await press(target.getByRole("button", { name: "导出", exact: true }));
      const stream = await (await download).createReadStream();
      let raw = "";
      for await (const chunk of stream) raw += chunk.toString();
      const { records, summary, current_transport } = JSON.parse(raw);
      const selected = summary.machines.find(machine => machine.machine_no === summary.selected_machine_no);
      assert(selected?.guarded_sent === 1 && current_transport === "relay", "missing active computer submit summary");
      assert(selected.attempts.length === 1 && selected.findings.join().includes("Relay"), "mixed P2P attempts");
      assert(selected.slow_display_samples === 1, "slow display samples missing or unbounded");
      assert(!/fixture-secret|模拟截图咨询|Image #1|c{64}/.test(raw), "content in diagnostic export");
      assert(records.some(record => record.event === "guided_local_scroll" && record.client_scroll), "no scroll evidence");
      assert(records.some(record => record.event === "guided_sent" && record.reason === "image_matched"
        && record.echo_reads === 2 && record.text_acked && record.enter_attempted), "no submit evidence");
      results.push({ width, localScroll: true, imageSubmit: true, export: true });
    } finally { await context.close(); }
  }
  return results;
}
