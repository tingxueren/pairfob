async (page, {name, touch}) => {
  const assert = (condition, reason) => { if (!condition) throw Error(`${name}: ${reason}`); };
  const press = locator => touch ? locator.tap() : locator.click();
  const origin = new URL(page.url());
  if (!['localhost', '127.0.0.1'].includes(origin.hostname)) throw Error('loopback QA only');
  await page.goto(new URL('/qa/index.html?scene=chat-complete&lang=zh', origin).href);
  await page.waitForFunction(() => window.qa?.snapshot().ready);
  await page.evaluate(async () => {
    const {liveSession} = await import('/src/features/computers/catalog-store.ts');
    const {applySnapshot} = await import('/src/features/dashboard/catalog-store.ts');
    const {noteFreshCatalog} = await import('/src/features/session/recovery/owner.ts');
    const {applyTrace} = await import('/src/features/session/chat/trace-store.ts');
    const {applyCapabilities} = await import('/src/features/operations/capabilities-store.ts');
    window.caseFixture = async (instance, status, writes = true) => {
      await window.qa.setScene('chat-complete');
      const active = liveSession();
      const snapshot = await active.snapshot();
      const row = snapshot.panes.find(item => item.pane_id === 'w1:p1');
      Object.assign(row, {terminal_id: 'term', agent_instance_id: instance, agent_status: status, agent: 'codex'});
      active.snapshot = async () => structuredClone(snapshot);
      applySnapshot(snapshot);
      noteFreshCatalog(active);
      const config = await active.getConfig();
      applyCapabilities({...config.capabilities, trace_writes: writes, prompt_agent: writes}, ['codex']);
      const items = [
        {type:'user', text:'核对示例结果'},
        ...Array.from({length: 26}, (_, index) => ({type:'tool', name:'Read', label:`sample-${index}.ts`, output:'source'})),
        {type:'tool', name:'exec_command', input:'bun test sample', label:'bun test sample', output:'fixture exit 1', toolState:'error'},
        {type:'tool', name:'apply_patch', label:'src/app.ts', output:'edited', toolState:'done'},
        {type:'tool', name:'exec_command', label:'bun test sample', output:'fixture exit 0', toolState:'done'},
        {type:'assistant', text:'示例结论：修复后重试已结束。'},
      ];
      window.showTrace = entries => applyTrace({agentTraceItems: entries, agentTraceLoadState:'ready',
        agentTraceTail:entries.length, agentTraceSig: JSON.stringify(entries)});
      window.showTrace(items);
      await window.qa.render();
      window.qa.clearCalls();
    };
    await window.caseFixture('first', 'idle');
  });
  const field = page.locator('.agent-compose textarea:visible').first();
  const prompts = () => page.evaluate(() => window.qa.calls.filter(call => call.method === 'promptAgent').length);
  await press(field);
  await field.fill('仅核对原文');
  await page.evaluate(() => {
    window.qa.hold('promptAgent');
    window.qa.failNext('promptAgent', 'unknown_outcome');
    const form = document.querySelector('.agent-compose textarea').form;
    form.requestSubmit(); form.requestSubmit();
  });
  await page.waitForFunction(() => window.qa.calls.some(call => call.method === 'promptAgent'));
  await page.evaluate(() => window.qa.release('promptAgent'));
  const review = page.locator('details[data-prompt-progress]');
  await press(review.locator('summary'));
  assert(await review.locator('pre').textContent() === '仅核对原文', 'missing original');
  assert(await prompts() === 1 && !await field.inputValue(), 'unknown replayed or duplicated');
  await field.fill('旧请求');
  await page.evaluate(() => {
    window.qa.hold('promptAgent');
    window.qa.failNext('promptAgent', 'unknown_outcome');
    document.querySelector('.agent-compose textarea').form.requestSubmit();
  });
  await page.waitForFunction(() => window.qa.calls.filter(call => call.method === 'promptAgent').length === 2);
  await page.evaluate(async () => {
    const {liveSession} = await import('/src/features/computers/catalog-store.ts');
    const {applySnapshot} = await import('/src/features/dashboard/catalog-store.ts');
    const data = await liveSession().snapshot();
    data.panes.find(row => row.pane_id === 'w1:p1').agent_instance_id = 'replacement';
    liveSession().snapshot = async () => structuredClone(data);
    applySnapshot(data);
    await window.qa.render();
    window.qa.release('promptAgent');
    await new Promise(requestAnimationFrame);
  });
  assert(!await review.count() && !await field.inputValue() && await prompts() === 2, 'late result crossed occupant');
  await page.evaluate(() => window.caseFixture('second', 'idle', false));
  assert(!await review.count() && !await field.inputValue(), 'prompt crossed occupant');
  assert(!await page.locator('.turn-files').count(), 'files offered without trace_writes');
  await page.evaluate(() => window.showTrace([{type:'user', text:'问'}, {type:'assistant', text:'答'}]));
  await page.locator('.agent-assistant-final').filter({hasText:'答'}).waitFor();
  assert(!await page.locator('.work-card,.turn-evidence').count(), 'empty process card');
  await page.evaluate(() => window.caseFixture('third', 'idle'));
  const conclusion = page.locator('.agent-assistant-final').filter({hasText:'示例结论'});
  await conclusion.waitFor();
  const failure = page.locator('.turn-failure');
  assert((await failure.innerText()).includes('bun test sample'), 'failure missing next to result');
  await press(failure);
  await page.locator('.step-sheet[open]').filter({hasText:'fixture exit 1'}).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  assert((await page.locator('.turn-files').textContent()).includes('工作区改动'), 'unproven turn attribution');
  await page.evaluate(async () => {
    const {liveSession} = await import('/src/features/computers/catalog-store.ts');
    liveSession().agentTurnWrites = async () => ['src/styles.scss'];
  });
  await press(page.locator('.turn-files'));
  await page.locator('.workspace-change:visible').filter({hasText:'styles.scss'}).filter({has:page.locator('.workspace-turn-mark')}).first().waitFor();
  assert(!await page.locator('.workspace-change:visible').filter({hasText:'app.ts'}).filter({has:page.locator('.workspace-turn-mark')}).count(), 'old turn file mislabeled');
  await page.evaluate(async () => {
    const {liveSession} = await import('/src/features/computers/catalog-store.ts');
    const {rereadTurnWrites} = await import('/src/features/workspace/turn-writes.ts');
    liveSession().agentTurnWrites = async () => ['src/app.ts'];
    rereadTurnWrites();
  });
  const change = page.locator('.workspace-change:visible').filter({hasText:'app.ts'}).filter({has:page.locator('.workspace-turn-mark')}).first();
  await press(change);
  await page.locator('.workspace-diff-line:visible').first().waitFor();
  await page.evaluate(async () => {
    const {liveSession} = await import('/src/features/computers/catalog-store.ts');
    const {refreshWorkspace, loadGitDiff} = await import('/src/features/workspace/actions.ts');
    const active = liveSession();
    const original = active.gitDiff.bind(active);
    active.gitDiff = async (...args) => {
      const result = await original(...args);
      return {...result, patch:result.patch.replace('Ready', 'ChangedFixture'), revision:'b'.repeat(64)};
    };
    await refreshWorkspace();
    await loadGitDiff('src/app.ts', 'worktree');
  });
  await page.locator('.workspace-diff-line:visible').filter({hasText:'ChangedFixture'}).first().waitFor();
  assert(!await prompts() && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'unexpected input or overflow');
  await page.evaluate(() => window.qa.setScene('chat-needs-you'));
  const option = page.locator('.needs-option').first();
  await press(option);
  await page.evaluate(() => {
    window.qa.clearCalls();
    window.qa.failNext('sendKeys', 'stale_prompt');
  });
  await press(page.locator('.needs-send'));
  await page.locator('.needs-outcome.is-warn').waitFor();
  assert(await page.locator('.needs-send').isDisabled(), 'old selection survived refusal');
  await press(option);
  await page.evaluate(() => {
    const old = document.querySelector('.needs-send');
    window.qa.setConnectionPhase('verifying');
    window.qa.emit({type:'checking'});
    old.click();
  });
  await page.waitForFunction(() => !document.querySelector('.needs-send'));
  assert(await page.evaluate(() => window.qa.calls.filter(call => call.method === 'sendKeys').length === 1), 'stale approval replay');
  await press(page.locator('.needs-go'));
  await page.locator('.term:visible').first().waitFor();
  return {unknown:1, evidence:1, diff:2, staleReplays:0};
}
