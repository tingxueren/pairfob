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
        const { requireFreshTarget } = await import("/src/features/session/recovery/owner.ts");
        const qa = window.qa;
        const timer = new RecoveryDiagnostics();
        const active = liveSession();
        active.connectionRecovery = timer.context;
        qa.clearCalls();
        timer.start();
        qa.setConnectionPhase("verifying");
        requireFreshTarget(active);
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
      assert(!(await detail()).some(row => row.event === 'recovery_send_ready'), 'socket alone enabled cached input');
      await page.evaluate(async source => {
        const { refreshSnapshot, refreshPaneRead, refreshHerdConfig } = await import("/src/features/connection/controller.ts");
        await refreshHerdConfig();
        await refreshSnapshot();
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
      results.push([source, ...["recovery_cached_view", "recovery_first_data", "recovery_send_ready"]
        .map(event => byEvent(event)[0]?.recovery_elapsed_ms ?? null)]);
    }
  }
  await page.evaluate(() => window.qa.setScene("terminal-frame"));
  const field = page.locator(".full-terminal-compose-input:visible").first();
  const send = page.locator(".full-terminal-compose-send:visible").first();
  if (touch) await field.tap();
  else await field.click();
  await field.fill("等待终端");
  const id = await page.evaluate(async () => {
    const { RecoveryDiagnostics } = await import("/src/lib/protocol/recovery-diagnostics.ts");
    const { liveSession } = await import("/src/features/computers/catalog-store.ts");
    const { publishFullTerminalView, getFullTerminalView } = await import("/src/features/session/full-terminal/full-terminal-view.ts");
    const original = getFullTerminalView();
    const recovery = new RecoveryDiagnostics();
    liveSession().connectionRecovery = recovery.context;
    window.qa.clearCalls();
    recovery.start();
    window.qa.setConnectionPhase("verifying");
    window.qa.emit({ type: "checking" });
    publishFullTerminalView({ ...original, stage: "opening", busy: true });
    window.finishRecovery = () => {
      window.qa.setConnectionPhase("connected");
      recovery.ready();
      window.qa.emit({ type: "connected" });
    };
    window.bridgeReady = () => publishFullTerminalView(original);
    return recovery.context()().recovery_id;
  });
  await settle();
  await page.evaluate(() => window.finishRecovery());
  await settle();
  const readySamples = () => page.evaluate(async id => {
    const { connectionDiagnostics } = await import("/src/lib/protocol/connection-diagnostics.ts");
    return connectionDiagnostics().filter(x => x.recovery_id === id && x.event === "recovery_send_ready").length;
  }, id);
  assert(await field.isEditable() && await send.isDisabled(), "bridge is still opening");
  assert(await readySamples() === 0, "recorded send before the bridge opened");
  await field.evaluate(f => f.form.requestSubmit());
  await page.evaluate(() => window.bridgeReady());
  await settle();
  assert(await send.isEnabled() && await readySamples() === 1, "missed the usable terminal");
  assert(await field.inputValue() === "等待终端", "lost the terminal draft");
  assert(await page.evaluate(() => !window.qa.calls.some(c => c.kind === "mutation")), "reconnect sent terminal input");
  await page.evaluate(async () => {
    const {requireFreshTarget} = await import('/src/features/session/recovery/owner.ts');
    const {liveSession} = await import('/src/features/computers/catalog-store.ts');
    const {refreshHerdConfig, refreshSnapshot} = await import('/src/features/connection/controller.ts');
    window.qa.clearCalls();
    requireFreshTarget(liveSession());
    window.qa.emit({type:'disconnected'});
    window.qa.emit({type:'connected'});
    await refreshHerdConfig();
    window.qa.hold('snapshot');
    window.newSnapshot = refreshSnapshot();
    window.dispatchEvent(new Event('resize'));
  });
  await settle();
  assert(await page.evaluate(() => !window.qa.calls.some(call => ['terminalOpen','terminalResize','terminalInput'].includes(call.method))), 'unverified PTY mutation');
  await page.evaluate(async () => { window.qa.release('snapshot'); await window.newSnapshot; });
  await page.waitForFunction(() => window.qa.calls.some(call => call.method === 'terminalOpen'));
  assert(await page.evaluate(() => !window.qa.calls.some(call => call.method === 'terminalInput')), 'replayed input');
  return { runs: results.length, timings: results, bridgeReady: true };
})
