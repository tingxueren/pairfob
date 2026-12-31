async (page, profile) => {
  await page.waitForFunction(() => window.qa?.snapshot().ready);
  const first = await page.evaluate(async () => {
    const { Terminal } = await import('/src/features/session/full-terminal/full-terminal-xterm.ts');
    const original = Terminal.prototype.open;
    const {fullTerminalPerf} = await import('/src/features/session/full-terminal/full-terminal-perf.ts');
    const stats = window.motionStats = { writes: [], input: [], rendered: [], grids: [], waiting: [], queued: [] };
    const record = fullTerminalPerf.writeStarted.bind(fullTerminalPerf);
    fullTerminalPerf.writeStarted = (...args) => {
      stats.queued.push(performance.now());
      return record(...args);
    };
    Terminal.prototype.open = function (...args) {
      window.motionTerm = this;
      original.apply(this, args);
      this.onResize(({cols, rows}) => stats.grids.push([cols, rows]));
      const write = this.write.bind(this);
      this.write = (data, done) => {
        const start = performance.now();
        stats.waiting.push(start - stats.queued.shift());
        write(data, () => { stats.writes.push(performance.now() - start); done?.(); });
      };
    };
    await window.qa.setScene('terminal-core');
    const term = window.motionTerm;
    const start = performance.now();
    const ready = new Promise(resolve => {
      const listener = term.onRender(() => {
        if (term.buffer.active.baseY < 100) return;
        listener.dispose();
        resolve(performance.now() - start);
      });
    });
    window.qa.terminalFrame('row\r\n'.repeat(400), {cols: term.cols, rows: term.rows});
    return ready;
  });
  const host = await page.locator('.full-terminal-host').boundingBox();
  const devtools = await page.context().newCDPSession(page);
  const horizontal = host.x + host.width / 2;
  const top = host.y + host.height / 3;
  const touch = (type, offset) => devtools.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{x: horizontal, y: top + offset}],
  });
  const results = {first: Math.round(first)};
  for (const mode of ['static', 'stream', 'tui']) {
    if (mode === 'tui') {
      await page.evaluate(() => window.qa.terminalFrame('\x1b[?1049h\x1b[?1000h\x1b[?1006h', {full:false}));
      await page.waitForFunction(() => window.motionTerm.modes.mouseTrackingMode !== 'none');
      if (!profile.touch) await page.waitForTimeout(200);
    }
    await page.evaluate(mode => {
      window.qa.clearCalls();
      const term = window.motionTerm;
      const stats = window.motionStats;
      stats.input = []; stats.rendered = []; stats.writes = []; stats.waiting = []; stats.frames = 0;
      stats.lines = [];
      if (mode === 'stream') window.lineWatch = term.onLineFeed(() => {
        const buffer = term.buffer.active;
        stats.lines.push(buffer.getLine(buffer.baseY + buffer.cursorY - 1)?.translateToString(true));
      });
      let started, moved;
      const eventName = navigator.maxTouchPoints ? 'touchmove' : 'wheel';
      const input = event => { if (event.isTrusted) started = performance.now(); };
      document.addEventListener(eventName, input, true);
      const scroll = term.onScroll(() => {
        if (started === undefined) return;
        stats.input.push(performance.now() - started);
        moved = started;
        started = undefined;
      });
      const render = term.onRender(() => {
        if (moved !== undefined) stats.rendered.push(performance.now() - moved);
        moved = undefined;
      });
      const report = term.onData(() => {
        if (started !== undefined) stats.input.push(performance.now() - started);
        started = undefined;
      });
      const timer = mode === 'stream' && setInterval(() => {
        for (let index = 0; index < 8; index++) {
          const number = ++stats.frames;
          if (!window.qa.terminalFrame(`日志 ${number}a\r\n日志 ${number}b\r\n`, {full:false})) throw Error('missing bridge');
        }
      }, 32);
      window.stopMotion = () => {
        clearInterval(timer);
        document.removeEventListener(eventName, input, true);
        scroll.dispose(); render.dispose(); report.dispose();
      };
    }, mode);
    await page.mouse.move(horizontal, top);
    if (profile.touch) await touch('touchStart', 0);
    for (let step = 1; step <= 64; step++) {
      if (profile.touch) await touch('touchMove', 32 * (4 - Math.abs(step % 8 - 4)));
      else await page.mouse.wheel(0, step % 8 < 4 ? -50 : 50);
    }
    if (profile.touch) await touch('touchEnd');
    results[mode] = await page.evaluate(async mode => {
      window.stopMotion();
      const term = window.motionTerm;
      await new Promise(done => {
        const drain = () => window.motionStats.queued.length ? requestAnimationFrame(drain) : term.write('', done);
        drain();
      });
      if (mode === 'stream') {
        window.lineWatch.dispose();
        const {frames, writes, waiting, lines} = window.motionStats;
        if (!frames || frames !== writes.length - 1 || !waiting.slice(0,-1).every(Number.isFinite)) throw Error('incomplete write samples');
        if (lines.length !== frames * 2) throw Error(`line count ${lines.length}/${frames * 2}`);
        for (let index = 0; index < frames * 2; index++) {
          const line = lines[index];
          if (line !== `日志 ${1 + Math.floor(index/2)}${index%2 ? 'b' : 'a'}`) throw Error(`out of order at ${index}/${frames * 2}`);
        }
      }
      const sample = values => {
        const sorted = values.map(value => Math.round(value * 10) / 10).sort((left, right) => left - right);
        return sorted.length < 20 ? sorted : [sorted.length, sorted[Math.ceil(sorted.length / 2)-1], sorted[Math.ceil(sorted.length * .95)-1]];
      };
      const {input, rendered, writes, waiting} = window.motionStats;
      const remote = window.qa.calls.filter(call => ['terminalInput','terminalScroll'].includes(call.method)).length;
      return {input:sample(input), render:sample(rendered), queue:sample(waiting.slice(0,-1)), writes:sample(writes.slice(0,-1)), remote};
    }, mode);
    if (mode !== 'tui' && !results[mode].render.length) throw Error(`missing ${mode} render samples`);
    if ((mode === 'tui') !== !!results[mode].remote || !results[mode].input.length) throw new Error(`unexpected ${mode} routing`);
  }
  results.guided = await page.evaluate(async () => {
    await window.qa.setScene('guided');
    const {openPaneId} = await import('/src/features/session/session-store.ts');
    const {setComposeLive} = await import('/src/features/session/compose-store.ts');
    const {insertCompose, flushLiveInput} = await import('/src/features/session/guided/compose.ts');
    const {applySnapshot} = await import('/src/features/dashboard/catalog-store.ts');
    const {liveSession} = await import('/src/features/computers/catalog-store.ts');
    const data = await liveSession().snapshot();
    const selected = data.panes.find(row => row.pane_id === openPaneId());
    const costs = [];
    for (const count of [1, 100, 200]) {
      const panes = Array.from({length:count-1}, (_, index) => ({...selected, pane_id:`sample-${index}`, terminal_id:`fixture-${index}`}));
      applySnapshot({...data, panes:[...panes, selected]});
      setComposeLive(true);
      window.qa.clearCalls();
      const times = [];
      for (let index = 0; index < 100; index++) {
        const start = performance.now();
        insertCompose('x');
        times.push(performance.now() - start);
      }
      await flushLiveInput();
      const text = window.qa.calls.filter(call => call.method === 'sendText').map(call => call.args[1]).join('');
      if (text !== 'x'.repeat(100) || window.qa.calls.some(call => call.method === 'sendKeys')) throw Error('guided input mismatch');
      times.sort((left, right) => left - right);
      costs.push({panes:count, samples:times.length, p50:times[49], p95:times[94]});
    }
    return costs;
  });
  return results;
}
