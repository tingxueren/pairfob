/** Real compose, snapshot and pane read controllers over disposable QA sessions. */
(async function checkRecoveryProgress(page, { name, touch }) {
  const assert = (yes, msg) => { if (!yes) throw Error(name + ": " + msg); };
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.goto(new URL("/qa/index.html?scene=chat-complete&lang=zh", page.url()).href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  const results = [];
  for (const [scene, source, selector] of [
    ["chat-complete", "AgentTrace", ".agent-compose textarea"],
    ["guided", "PaneRead", "textarea[name=pairfob-compose]"],
    ["home-populated", "Snapshot", ""],
  ]) {
    await page.evaluate(scene => window.qa.setScene(scene), scene);
    if (selector) {
      const field = page.locator(selector + ":visible").first();
      if (touch) await field.tap();
      else await field.click();
      await field.fill("诊断里不应出现这段话");
    }
    for (let run = 0; run < 2; run++) {
      const id = await page.evaluate(async () => {
        const { RecoveryDiagnostics } = await import("/src/lib/protocol/recovery-diagnostics.ts");
        const { liveSession } = await import("/src/features/computers/catalog-store.ts");
        const { reconnectLiveSessions } = await import("/src/features/connection/controller.ts");
        const qa = window.qa;
        const timer = new RecoveryDiagnostics();
        const active = liveSession();
        active.connectionRecovery = timer.context;
        qa.clearCalls();
        timer.start();
        qa.setConnectionPhase("verifying");
        qa.emit({ type: "checking" });
        reconnectLiveSessions();
        reconnectLiveSessions();
        window.finishRecovery = () => {
          qa.setConnectionPhase("connected");
          timer.ready();
          qa.emit({ type: "connected" });
        };
        return timer.context()().recovery_id;
      });
      await settle();
      const detail = () => page.evaluate(async id => {
        const { connectionDiagnostics } = await import("/src/lib/protocol/connection-diagnostics.ts");
        return connectionDiagnostics().filter(x => x.recovery_id === id);
      }, id);
      const before = await detail();
      assert(before.map(x => x.event).join() === "recovery_start,recovery_cached_view", source + " cached " + JSON.stringify(before));
      await page.evaluate(() => window.finishRecovery());
      await settle();
      await page.evaluate(async source => {
        const { refreshSnapshot, refreshPaneRead } = await import("/src/features/connection/controller.ts");
        for (let i = 0; i < 2; i++) {
          if (source === "AgentTrace") await window.qa.refreshChat();
          else if (source === "PaneRead") await refreshPaneRead();
          else await refreshSnapshot();
        }
      }, source);
      await settle();
      const rows = await detail();
      const byEvent = event => rows.filter(x => x.event === event);
      assert(byEvent("recovery_first_data").length === 1 && byEvent("recovery_first_data")[0].code === source,
        source + " first read " + JSON.stringify(rows));
      assert(byEvent("recovery_send_ready").length === (selector ? 1 : 0), source + " send readiness " + JSON.stringify(rows));
      assert(!JSON.stringify(rows).includes("诊断里"), "draft reached diagnostics");
      assert(rows.every(x => Number.isFinite(x.recovery_elapsed_ms) && x.recovery_elapsed_ms >= 0), "invalid timing");
      assert(await page.evaluate(() => !window.qa.calls.some(c => c.kind === "mutation")), source + " sent a mutation");
      results.push(source);
    }
  }
  return { runs: results.length, sources: [...new Set(results)] };
})
