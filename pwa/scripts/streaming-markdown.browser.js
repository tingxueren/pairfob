async (page, { name, touch }) => {
  const assert = (ok, reason) => { if (!ok) throw Error(`${name}: ${reason}`); };
  const press = locator => touch ? locator.tap() : locator.click();
  const origin = new URL(page.url());
  if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw Error('loopback QA only');
  await page.goto(new URL('/qa/index.html?scene=chat-complete&lang=zh', origin).href);
  await page.waitForFunction(() => window.qa?.snapshot().ready);
  await page.evaluate(async () => {
    const { liveSession } = await import('/src/features/computers/catalog-store.ts');
    const { applySnapshot } = await import('/src/features/dashboard/catalog-store.ts');
    const { noteFreshCatalog } = await import('/src/features/session/recovery/owner.ts');
    const { applyTrace } = await import('/src/features/session/chat/trace-store.ts');
    const active = liveSession(), snapshot = await active.snapshot();
    const row = snapshot.panes.find(row => row.pane_id === 'w1:p1');
    Object.assign(row, {terminal_id:'term', agent_instance_id:'streaming-markdown', agent_status:'working', agent:'codex'});
    active.snapshot = async () => structuredClone(snapshot);
    applySnapshot(snapshot);
    noteFreshCatalog(active);
    window.markdownCopies = [];
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable:true, value:async text => { window.markdownCopies.push(text); },
    });
    window.markdownSource = Array.from({length:18}, (_, index) =>
      `## Section ${index + 1}\n\n阅读段落 ${index + 1}，保留 **these words** 和文件 \`src/app.ts:12\`。\n\n\`\`\`ts\nconst result${index} = {ready: true};\nconsole.log(result${index});\n\`\`\`\n\n| Item | Value |\n| --- | --- |\n| ${index + 1} | ready |\n\n`).join('') + 'Growing tail';
    window.updateMarkdown = async (text, done = false) => {
      row.agent_status = done ? 'idle' : 'working';
      applySnapshot(snapshot);
      applyTrace({agentTraceItems:[{type:'user',text:'长回复检查'},{type:'assistant',text}],
        agentTraceLoadState:'ready',agentTraceTail:2,agentTraceSig:text});
      await window.qa.render();
    };
    await window.updateMarkdown(window.markdownSource);
    window.qa.clearCalls();
  });
  const heading = page.locator('.agent-md h2').nth(7);
  await heading.scrollIntoViewIfNeeded();
  await page.waitForFunction(async () => {
    const { chatSnapshot } = await import('/src/features/session/chat/trace-store.ts');
    return !chatSnapshot().agentTraceFollow;
  });
  await page.evaluate(() => window.qa.render());
  const before = await page.evaluate(() => {
    const root = document.querySelector('.agent-md');
    const headings = root.querySelectorAll('h2');
    const start = headings[7], end = start.parentElement.nextElementSibling.querySelector('p');
    const range = document.createRange();
    range.setStart(start.firstChild, 0);
    range.setEnd(end.firstChild, end.firstChild.length);
    const selection = getSelection();
    selection.removeAllRanges(); selection.addRange(range);
    window.markdownNodes = {heading:start, paragraph:end, code:root.querySelector('pre'), table:root.querySelector('table')};
    return { selected:selection.toString(), y:start.getBoundingClientRect().top };
  });
  for (const tail of [' and **new', ' and **new words**\n\nNext paragraph.', ' and **new words**\n\nNext paragraph.\n\nEnd.']) {
    const state = await page.evaluate(async tail => {
      await window.updateMarkdown(window.markdownSource + tail);
      const root = document.querySelector('.agent-md'), saved = window.markdownNodes;
      return { stable:saved.heading === root.querySelectorAll('h2')[7] && saved.paragraph.isConnected && saved.code === root.querySelector('pre') && saved.table === root.querySelector('table'),
        selected:getSelection().toString(), y:saved.heading.getBoundingClientRect().top };
    }, tail);
    assert(state.stable && state.selected === before.selected, 'updated earlier blocks or lost selection');
    assert(Math.abs(state.y - before.y) < 2, `moved the reading position while appending (${before.y} -> ${state.y})`);
  }
  const completedSelection = await page.evaluate(async () => {
    const code = document.querySelector('.agent-md pre code').firstChild;
    const selection = getSelection();
    selection.setBaseAndExtent(code, 12, code, 0);
    const selected = selection.toString();
    window.markdownFinal = window.markdownSource + ' and **new words**\n\nNext paragraph.\n\nEnd.';
    await window.updateMarkdown(window.markdownFinal, true);
    return selection.toString() === selected && selection.anchorNode === code && selection.anchorOffset === 12 && selection.focusOffset === 0;
  });
  assert(completedSelection, 'completion lost code selection or its direction');
  await page.evaluate(() => getSelection().removeAllRanges());
  assert(await page.locator('.agent-assistant-final').count() === 1, 'reply did not complete');
  assert(await page.locator('.agent-md .md-copy').count() === 18, 'missing or duplicate code copy buttons');
  const copy = page.locator('.agent-md .md-copy').first();
  await press(copy);
  await page.waitForFunction(() => window.markdownCopies.length === 1);
  assert(await page.evaluate(() => window.markdownCopies[0] === 'const result0 = {ready: true};\nconsole.log(result0);'), 'code copy changed bytes');
  await press(page.locator('.agent-reply-copy'));
  await page.waitForFunction(() => window.markdownCopies.length === 2);
  assert(await page.evaluate(() => window.markdownCopies[1] === window.markdownFinal), 'reply copy omitted a part');
  const field = page.locator('.agent-compose textarea:visible').first();
  await press(field);
  await field.fill('local draft');
  assert(await field.inputValue() === 'local draft', 'composer stopped accepting input');
  await page.keyboard.press('Escape');
  const result = await page.evaluate(() => {
    const root = document.querySelector('.agent-md');
    const blocks = [...root.querySelectorAll('pre,table')];
    return {overflow:document.documentElement.scrollWidth - innerWidth,
      contained:blocks.every(node => node.getBoundingClientRect().right <= root.getBoundingClientRect().right + 1),
      files:root.querySelectorAll('a[data-file-ref]').length,
      mutations:window.qa.calls.filter(call => call.kind === 'mutation').length,
      errors:window.qa.snapshot().errors};
  });
  assert(result.overflow <= 1 && result.contained, 'code or table escaped the reply width');
  assert(result.files === 18 && result.mutations === 0 && !result.errors.length, 'file links, unintended send or fixture errors');
  const checkDocumentEdges = async selector => {
    const body = page.locator(selector);
    await body.waitFor();
    const edges = await body.evaluate(root => ({
      heading:root.firstElementChild.tagName,
      top:getComputedStyle(root.firstElementChild).marginTop,
      bottom:getComputedStyle(root.lastElementChild).marginBottom,
    }));
    assert(edges.heading === 'H1' && edges.top === '0px' && edges.bottom === '0px', 'direct Markdown document lost edge margins');
  };
  await page.evaluate(() => window.qa.setScene('workspace-markdown'));
  await press(page.locator('.workspace-preview-switch button').first());
  await checkDocumentEdges('.workspace-markdown-body');
  await page.evaluate(async () => {
    await window.qa.setScene('chat-complete');
    const { openStepSheet } = await import('/src/features/session/chat/step-sheet.tsx');
    openStepSheet('w1:p1', {type:'assistant',text:'# Edge title\n\nLast paragraph.'}, true);
    await window.qa.render();
  });
  await checkDocumentEdges('.step-sheet[open] .agent-md');
  await page.keyboard.press('Escape');
  return { ...result, stableSelection:true, stableReadingPosition:true, codeCopies:18, documentEdges:true, clipboard:'QA stub, exact content checked' };
}
