async page => {
  const browser = page.context().browser();
  const origin = new URL(page.url()).origin;
  const results = [];
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  for (const profile of [
    { name: "phone", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    { name: "compact-tablet", viewport: { width: 820, height: 768 }, hasTouch: true, isMobile: false },
    { name: "tablet", viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: false },
    { name: "desktop", viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false },
  ]) {
    const { name, ...options } = profile;
    const context = await browser.newContext(options);
    const target = await context.newPage();
    const devtools = await context.newCDPSession(target);
    try {
      await target.goto(`${origin}/qa/index.html?scene=guided&motion=1`);
      await target.waitForFunction(() => window.qa?.snapshot().ready);
      const touch = (type, x, y) => devtools.send("Input.dispatchTouchEvent", {
        type, touchPoints: type === "touchEnd" ? [] : [{ x, y }],
      });
      const guided = await target.evaluate(async () => {
        await document.fonts.ready;
        const store = await import("/src/features/session/session-store.ts");
        const view = await import("/src/features/session/guided/view.ts");
        const term = await import("/src/features/session/guided/term.ts");
        const host = term.termElement();
        window.patchRows = (first, count) => {
          const rows = Array.from({ length: count }, (_, index) => `fixture row ${first + index}`);
          store.applyPaneRead(rows.join("\n"), `${first}:${count}`);
          if (view.patchSessionScreen() !== "patched") throw new Error("guided patch deferred");
        };
        window.readGuided = () => ({
          first: [...host.querySelectorAll('.term-line')].find(row => row.getBoundingClientRect().bottom > host.getBoundingClientRect().top + 1)?.textContent,
          top: host.scrollTop, max: host.scrollHeight - host.clientHeight, follow: store.paneFollow(),
          unread: store.paneUnread(), line: host.querySelector(".term-line").offsetHeight,
        });
        window.qa.clearCalls();
        window.patchRows(0, 100);
        term.restoreTermScroll(host, { top: 0, left: 0, bottom: true });
        host.scrollTop -= 16;
        await new Promise(requestAnimationFrame);
        const small = window.readGuided();
        window.patchRows(0, 101);
        await new Promise(requestAnimationFrame);
        return { small, appended: window.readGuided() };
      });
      assert(guided.small.max - guided.small.top === 16 && !guided.small.follow, `${name}: frame undid small pan`);
      assert(guided.small.top === guided.appended.top && guided.appended.unread, `${name}: snapshot stole scroll`);
      const box = await target.locator(".term").boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 3;
      if (profile.hasTouch) {
        await touch("touchStart", x, y);
        for (const delta of [22, 50, 80, 110]) await touch("touchMove", x, y + delta);
        await target.waitForFunction(top => window.readGuided().top < top - 40, guided.appended.top);
        await target.waitForTimeout(160);
        const heldStill = await target.evaluate(() => {
          const before = window.readGuided();
          window.patchRows(1, 101);
          const after = window.readGuided();
          return before.top === after.top && before.first === after.first && before.first;
        });
        assert(heldStill, `${name}: rolling snapshot wrote under finger`);
        await target.waitForTimeout(160);
        await touch("touchEnd");
        await target.waitForTimeout(260);
        const released = await target.evaluate(() => window.readGuided());
        assert(released.first === heldStill, `${name}: ${heldStill} changed after release ${JSON.stringify(released)}`);
        await target.evaluate(() => {
          const term = document.querySelector('.term');
          const inside = new Touch({identifier:1, target:term});
          const outside = new Touch({identifier:2, target:document.body});
          term.dispatchEvent(new TouchEvent('touchstart', {touches:[inside], changedTouches:[inside]}));
          document.body.dispatchEvent(new TouchEvent('touchstart', {touches:[inside, outside], changedTouches:[outside]}));
          term.dispatchEvent(new TouchEvent('touchend', {touches:[outside], changedTouches:[inside]}));
          window.patchRows(1, 102);
          document.body.dispatchEvent(new TouchEvent('touchend', {touches:[], changedTouches:[outside]}));
        });
        await target.waitForFunction(() => document.querySelector('.term-line:last-child')?.textContent.includes('fixture row 102'));
        await target.evaluate(() => window.patchRows(1, 101));
      } else {
        await target.mouse.move(x, y);
        await target.mouse.wheel(0, -100);
      }
      await target.waitForFunction(top => window.readGuided().top < top - 40, guided.appended.top);
      const firstRow = profile.hasTouch ? 3 : 2;
      const rolling = await target.evaluate(async first => {
        const before = window.readGuided();
        window.patchRows(first, 101);
        await new Promise(requestAnimationFrame);
        return { before, after: window.readGuided() };
      }, firstRow);
      assert(rolling.before.top - rolling.after.top === 2 * rolling.before.line, `${name}: rolling rows shifted under reader`);
      await target.evaluate(first => {
        document.querySelector('.term').scrollTop = 0;
        window.patchRows(first + 1, 101);
      }, firstRow);
      assert(await target.locator('.term-jump').evaluate(button => /移出|expired/.test(button.textContent)), `${name}: missing history boundary`);
      if (profile.hasTouch) await target.locator(".term-jump").tap();
      else await target.locator(".term-jump").click();
      await target.evaluate(first => window.patchRows(first, 103), firstRow);
      await target.waitForFunction(() => {
        const state = window.readGuided();
        return state.top === state.max && state.follow && !state.unread;
      });
      const caughtUp = await target.evaluate(first => {
        window.patchRows(first, 104);
        return window.readGuided();
      }, firstRow);
      assert(caughtUp.max === caughtUp.top && caughtUp.follow, `${name}: jump did not restore follow`);
      assert(!await target.evaluate(() => window.qa.calls.some(call => ["terminalScroll", "terminalInput", "sendText", "sendKeys"].includes(call.method))), `${name}: local guided pan escaped`);
      if (profile.hasTouch) {
        await target.evaluate(() => window.patchRows(500, 3));
        await touch('touchStart', x, y);
        await touch('touchMove', x, y + 72);
        await target.waitForFunction(() => window.qa.calls.some(call => call.method === 'terminalScroll'), null, {timeout: 3000});
        const updated = await target.evaluate(() => {
          window.patchRows(600, 3);
          return window.readGuided().first;
        });
        await touch('touchEnd');
        assert(updated?.includes('fixture row 600'), `${name}: guided TUI frozen under finger`);
        assert(!await target.evaluate(() => window.qa.calls.some(call => ['terminalInput','sendText','sendKeys'].includes(call.method))), `${name}: TUI pan sent keys`);
      }
      await target.setViewportSize({ width: profile.viewport.width + 45, height: profile.viewport.height - 48 });
      await target.evaluate(async () => {
        window.scrollController = await import("/src/features/session/full-terminal/full-terminal.ts");
        window.scrollCapabilities = await import("/src/features/operations/capabilities-store.ts");
        const engine = await import("/src/features/session/full-terminal/full-terminal-xterm.ts");
        const originalOpen = engine.Terminal.prototype.open;
        engine.Terminal.prototype.open = function (...args) {
          window.scrollRenderer = this;
          window.scrollCapabilities.clearCapabilities();
          return originalOpen.apply(this, args);
        };
        await window.qa.setScene("terminal-core");
      });
      // Core marks only its first DATA frame full. Resize after that frame while
      // GetConfig has not yet published global grants; no historical byte may drop.
      await target.evaluate(() => {
        if (window.scrollRenderer.options.scrollback !== 1000) throw new Error("history capacity lost while config pending");
        const grid = { cols: window.scrollRenderer.cols, rows: window.scrollRenderer.rows };
        if (!window.qa.terminalFrame("history_initial\r\n", grid)) throw new Error("fixture terminal not open");
      });
      await target.waitForFunction(() => window.scrollController.fullTerminalScreenText("w1:p1").includes("history_initial"));
      await target.setViewportSize(profile.viewport);
      await target.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const renderer = window.scrollRenderer;
        // Deliberately old grid, then the newly requested grid, both deltas.
        const call = window.qa.calls.filter(call => ["terminalOpen", "terminalResize"].includes(call.method)).at(-1);
        const offset = call.method === "terminalResize" ? 2 : 1;
        const next = { cols: call.args[offset], rows: call.args[offset + 1] };
        window.qa.terminalFrame("history_old_grid\r\n", { cols: renderer.cols + 30, rows: renderer.rows + 3, full: false });
        window.qa.terminalFrame("history_new_grid\r\n", { ...next, full: false });
        window.qa.terminalFrame("live_after_resize\r\n", { ...next, full: false });
      });
      await target.waitForFunction(() => {
        const text = window.scrollController.fullTerminalScreenText("w1:p1");
        return ["history_initial", "history_old_grid", "history_new_grid", "live_after_resize"].every(value => text.includes(value));
      });
      await target.evaluate(() => {
        const grid = { cols: window.scrollRenderer.cols, rows: window.scrollRenderer.rows, full: false };
        window.qa.terminalFrame(Array.from({ length: 300 }, (_, index) => "history_" + String(index).padStart(4, "0") + "\r\n").join(""), grid);
      });
      await target.waitForFunction(() => window.scrollController.fullTerminalScreenText("w1:p1").includes("history_0299"));
      await target.evaluate(() => window.scrollCapabilities.applyCapabilities({
        ...window.scrollCapabilities.operationCapabilities(), terminal_client_scroll: true,
      }, []));
      const read = () => target.evaluate(() => window.scrollController.fullTerminalScreenText("w1:p1"));
      const before = await read();
      await target.evaluate(() => window.qa.clearCalls());
      const host = await target.locator(".full-terminal-host").boundingBox();
      assert(host, `${name}: terminal host missing`);
      const horizontal = host.x + Math.min(host.width / 2, 190);
      const vertical = host.y + host.height * 0.38;
      const history = () => target.evaluate(() => {
        const renderer = window.scrollRenderer;
        const { baseY, viewportY } = renderer.buffer.active;
        return { baseY, viewportY, line: renderer.element.querySelector(".xterm-screen").getBoundingClientRect().height / renderer.rows };
      });
      if (profile.hasTouch) {
        const start = await history();
        await touch("touchStart", horizontal, vertical);
        for (const rows of [1, 2, 3, 2, 1, 0]) {
          await touch("touchMove", horizontal, vertical + start.line * (rows - 0.1));
          assert((await history()).viewportY === start.viewportY - rows, `${name}: finger lost at ${rows} rows`);
        }
        await touch("touchEnd");
      }
      const gesture = async () => {
        if (profile.hasTouch) {
          await devtools.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: horizontal, y: vertical }] });
          for (let distance = 20; distance <= 160; distance += 20) {
            await devtools.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: horizontal, y: vertical + distance }] });
          }
          await devtools.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } else {
          await target.mouse.move(horizontal, vertical);
          await target.mouse.wheel(0, -220);
        }
      };
      await gesture();
      await target.waitForFunction(previous => window.scrollController.fullTerminalScreenText("w1:p1") !== previous, before);
      if (profile.hasTouch) {
        const stopped = await history();
        await touch('touchStart', horizontal, vertical);
        await touch('touchEnd');
        await target.waitForTimeout(180);
        assert((await history()).viewportY === stopped.viewportY, `${name}: moved after brake`);
        assert(!await target.evaluate(() => window.qa.calls.some(call => ['terminalInput','terminalScroll'].includes(call.method))), `${name}: brake became a click`);
      }
      const after = await read();
      assert(/history_\d+/.test(after), `${name}: history viewport lost`);
      const held = await history();
      if (profile.hasTouch) {
        const initialRows = await target.evaluate(() => window.scrollRenderer.rows);
        await target.evaluate(() => {
          window.closeGrids = [];
          window.scrollRenderer.onResize(({ rows }) => window.closeGrids.push(rows));
        });
        const resizeKeyboard = async open => {
          const count = await target.evaluate(open => {
            const count = window.qa.calls.filter(call => call.method === "terminalResize").length;
            const controller = window.scrollController;
            if (open) {
              controller.setFullTerminalComposeLive(true);
              controller.fullTerminalControlOptions().keyboard.open(true);
            } else controller.fullTerminalControlOptions().keyboard.close();
            const height = open ? Math.round(innerHeight * 0.55) : innerHeight;
            Object.defineProperty(visualViewport, "height", { configurable: true, value: height });
            visualViewport.dispatchEvent(new Event("resize"));
            return count;
          }, open);
          await target.waitForFunction(count => window.qa.calls.filter(call => call.method === "terminalResize").length > count, count);
          await target.evaluate(() => window.qa.terminalFrame("\x1b[0m", { full: false }));
          await target.waitForFunction(({ open, initialRows }) => {
            const rows = window.scrollRenderer.rows;
            const requested = window.qa.calls.filter(call => call.method === "terminalResize").at(-1).args[3];
            return rows === requested && (open ? rows < initialRows : rows === initialRows);
          }, { open, initialRows });
        };
        await resizeKeyboard(true);
        const shortened = await history();
        assert(shortened.baseY - shortened.viewportY === held.baseY - held.viewportY, `${name}: keyboard lost history offset`);
        await target.evaluate(() => window.qa.terminalFrame("keyboard_output\r\n", { full: false }));
        await target.waitForFunction(base => window.scrollRenderer.buffer.active.baseY > base, shortened.baseY);
        assert((await history()).viewportY === shortened.viewportY, `${name}: keyboard output moved history`);
        await target.evaluate(() => { window.closeGrids.length = 0; });
        await resizeKeyboard(false);
        const grids = await target.evaluate(() => window.closeGrids);
        assert(grids.every(rows => rows === initialRows), `${name}: transient close grids ${grids} instead of ${initialRows}`);
        assert((await history()).viewportY === held.viewportY, `${name}: keyboard close lost first row`);
      }
      const base = (await history()).baseY;
      await target.evaluate(() => {
        for (let line = 0; line < 4; line++) window.qa.terminalFrame(`more_output_${line}\r\n`, { full: false });
      });
      await target.waitForFunction(base => window.scrollRenderer.buffer.active.baseY === base + 4, base);
      assert((await history()).viewportY === held.viewportY && (await read()).split("\n")[0] === after.split("\n")[0], `${name}: output moved history`);
      if (profile.hasTouch) {
        await touch("touchStart", horizontal, vertical);
        await touch("touchMove", horizontal, vertical - 180);
        await touch("touchEnd");
        await touch("touchStart", horizontal, vertical);
        await touch("touchMove", horizontal, vertical - 180);
        await touch("touchEnd");
      } else await target.mouse.wheel(0, 480);
      await target.waitForFunction(() => window.scrollRenderer.buffer.active.viewportY === window.scrollRenderer.buffer.active.baseY);
      await target.evaluate(() => window.qa.terminalFrame("tail_after_return\r\n", { full: false }));
      await target.waitForFunction(() => window.scrollController.fullTerminalScreenText("w1:p1").includes("tail_after_return"));
      const tail = await history();
      assert(tail.baseY === tail.viewportY && tail.baseY > held.baseY + 1, `${name}: return did not follow output`);
      assert(!await target.evaluate(() => window.qa.calls.some(call => ["terminalScroll", "terminalInput"].includes(call.method))), `${name}: main history sent remote input`);

      // Chromium's real mouse uses pixel units; dispatch DOM line/page units too.
      await target.evaluate(() => window.scrollRenderer.scrollToBottom());
      for (const mode of [1, 2]) {
        const previous = await target.evaluate(() => window.scrollRenderer.buffer.active.viewportY);
        const delta = mode === 1 ? 3 : await target.evaluate(() => Math.max(1, window.scrollRenderer.rows - 1));
        await target.locator(".full-terminal-host").dispatchEvent("wheel", { deltaMode: mode, deltaY: mode === 1 ? -3 : -1, bubbles: true, cancelable: true });
        await target.waitForFunction(({ previous, delta }) => window.scrollRenderer.buffer.active.viewportY === Math.max(0, previous - delta), { previous, delta });
      }
      assert(!await target.evaluate(() => window.qa.calls.some(call => ["terminalScroll", "terminalInput"].includes(call.method))), name + ": line/page wheel sent remote input");

      await target.waitForTimeout(200);
      await target.mouse.move(horizontal, vertical);
      await target.evaluate(() => {
        window.scrollRenderer.scrollToBottom();
        window.scrollRenderer.scrollLines(-2);
        window.wheelTimes = [];
        document.addEventListener("wheel", event => {
          if (event.isTrusted) window.wheelTimes.push(performance.now());
        }, true);
      });
      await target.mouse.wheel(0, 120);
      await target.waitForFunction(() => window.scrollRenderer.buffer.active.viewportY === window.scrollRenderer.buffer.active.baseY);
      await target.evaluate(() => {
        window.qa.terminalFrame("\x1b[?1000h\x1b[?1006h", { full: false });
      });
      await target.waitForFunction(() => window.scrollRenderer.modes.mouseTrackingMode === "vt200");
      await target.mouse.wheel(0, 120);
      await target.mouse.wheel(0, 120);
      await target.waitForTimeout(210);
      const burst = await target.evaluate(() => window.wheelTimes.slice(0, 3));
      assert(burst.length === 3 && burst[1] - burst[0] < 160 && burst[2] - burst[1] < 160, `${name}: not one wheel burst ${burst}`);
      assert(!await target.evaluate(() => window.qa.calls.some(call => ["terminalScroll", "terminalInput"].includes(call.method))), `${name}: protocol change leaked wheel`);
      await target.mouse.wheel(0, 120);
      await target.waitForFunction(() => window.qa.calls.some(call => call.method === "terminalInput"));
      await target.waitForTimeout(210);
      await target.evaluate(() => {
        window.qa.clearCalls();
        window.scrollRenderer.scrollLines(-2);
      });
      const start = await history();
      assert(start.baseY - start.viewportY === 2, `${name}: history not held at press`);
      if (profile.hasTouch) {
        await touch("touchStart", horizontal, vertical);
        for (const offset of [60, 95, 130]) await touch("touchMove", horizontal, vertical - offset);
        assert((await history()).viewportY === start.baseY, `${name}: finger never reached bottom`);
        await touch("touchMove", horizontal, vertical - 20);
        assert((await history()).viewportY <= start.baseY - 4, `${name}: reverse pan at bottom swallowed`);
        await touch("touchMove", horizontal, vertical - 160);
        await touch("touchEnd");
        assert((await history()).viewportY === start.baseY, `${name}: reverse drag lost history target`);
        await target.evaluate(() => window.scrollRenderer.scrollLines(-2));
      }
      await target.mouse.move(horizontal, vertical);
      await target.mouse.wheel(0, 120);
      await target.waitForFunction(() => window.scrollRenderer.buffer.active.viewportY === window.scrollRenderer.buffer.active.baseY);
      await target.mouse.wheel(0, 120);
      await target.mouse.wheel(0, 120);
      await target.waitForTimeout(230);
      assert(!await target.evaluate(() => window.qa.calls.some(call => ["terminalScroll", "terminalInput"].includes(call.method))), `${name}: local history pan leaked at bottom`);
      await gesture();
      await target.waitForFunction(() => window.qa.calls.some(call => call.method === "terminalInput"));
      await target.evaluate(() => window.qa.terminalFrame("\x1b[?1000l\x1b[?1006l", { full: false }));
      await target.waitForFunction(() => window.scrollRenderer.modes.mouseTrackingMode === "none");
      await target.evaluate(() => window.qa.clearCalls());

      if (profile.hasTouch) await touch('touchStart', horizontal, vertical);
      await target.evaluate(() => window.qa.terminalFrame("\x1b[?1049h\x1b[?1000h\x1b[?1006hTUI ready", { full: false }));
      await target.waitForFunction(() => window.scrollController.fullTerminalScreenText("w1:p1").includes("TUI ready"));
      if (profile.hasTouch) {
        await touch('touchMove', horizontal, vertical + 90);
        await touch('touchEnd');
        assert(!await target.evaluate(() => window.qa.calls.some(call => call.method === 'terminalInput')), `${name}: gesture crossed into TUI`);
      }
      await target.evaluate(() => window.qa.clearCalls());
      await target.waitForTimeout(200);
      await gesture();
      await target.waitForFunction(() => window.qa.calls.some(call => call.method === "terminalInput"));
      const reports = await target.evaluate(() => window.qa.calls.filter(call => call.method === "terminalInput").map(call => call.args[2]));
      const bytes = String.fromCharCode(...reports.flat());
      assert(/^(?:\x1b\[<64;\d+;\d+M)+$/.test(bytes), `${name}: expected only upward SGR wheel reports`);
      assert(!await target.evaluate(() => window.qa.calls.some(call => ["terminalScroll", "terminalClose"].includes(call.method))), `${name}: mouse scrolling interrupted control`);
      const pageKey = async (direction = "up") => {
        await target.evaluate(direction => {
          window.qa.clearCalls();
          window.scrollController.sendFullTerminalScroll(direction, 23, "page_key");
        }, direction);
        await target.waitForFunction(() => window.qa.calls.some(call => call.method === "terminalInput"));
        const bytes = await target.evaluate(() => String.fromCharCode(...window.qa.calls
          .filter(call => call.method === "terminalInput").flatMap(call => call.args[2])));
        assert(bytes === (direction === "up" ? "\x1b[5~" : "\x1b[6~"), name + ": page button did not send exactly one page key");
      };
      await pageKey(); // Mouse mode must not turn a page button into wheel reports.
      await target.evaluate(() => window.qa.terminalFrame("\x1b[?1000l\x1b[?1006l", { full: false }));
      await target.waitForFunction(() => window.scrollRenderer.modes.mouseTrackingMode === "none");
      await target.evaluate(() => window.qa.clearCalls());
      await gesture(); // No guessed arrows in a non-mouse alternate screen.
      assert(!await target.evaluate(() => window.qa.calls.some(call => ["terminalScroll", "terminalInput", "terminalClose"].includes(call.method))), name + ": alternate swipe injected input or closed control");
      await pageKey("down");
      await target.evaluate(() => window.qa.terminalFrame("\x1b[?1049l\x1b[?1h\x1b[?2004l", { full: false }));
      await target.waitForFunction(() => window.scrollRenderer.buffer.active.type === "normal" && window.scrollRenderer.modes.applicationCursorKeysMode && !window.scrollRenderer.modes.bracketedPasteMode);
      await pageKey(); // less -X-like main-screen applications consume page keys.
      await target.evaluate(() => window.qa.terminalFrame("\x1b[?2004h", { full: false }));
      await target.waitForFunction(() => window.scrollRenderer.modes.bracketedPasteMode);
      const shellBefore = await read();
      await target.evaluate(() => {
        window.qa.clearCalls();
        window.scrollController.sendFullTerminalScroll("up", 23, "page_key");
      });
      await target.waitForFunction(previous => window.scrollController.fullTerminalScreenText("w1:p1") !== previous, shellBefore);
      assert(!await target.evaluate(() => window.qa.calls.some(call => ["terminalScroll", "terminalInput"].includes(call.method))), name + ": shell page key escaped local history");
      await target.evaluate(() => {
        window.scrollController.setFullTerminalComposeLive(true);
        window.scrollController.fullTerminalControlOptions().keyboard.open(true);
      });
      await target.locator(".xterm-helper-textarea").focus();
      await target.keyboard.type("x");
      await target.waitForFunction(() => window.qa.calls.some(call => call.method === "terminalInput" && call.args[2].includes(120)));
      await target.evaluate(() => {
        window.qa.terminalFrame('stale_row\r\n'.repeat(120), { full: false });
        window.qa.terminalFrame('snapshot_after_reset\r\n', { full: true });
        window.qa.terminalFrame('ordered_tail', { full: false });
      });
      await target.waitForFunction(() => window.scrollController.fullTerminalScreenText('w1:p1').includes('ordered_tail'));
      const reset = await read();
      assert(reset.includes('snapshot_after_reset') && !reset.includes('stale_row'), `${name}: reset raced old data`);

      // A legacy daemon is a different bridge, not a temporary missing UI grant.
      await target.evaluate(async () => { await window.qa.setScene("terminal-live"); });
      await target.waitForFunction(() => window.scrollController.getFullTerminalView().stage === "live" && window.qa.calls.some(call => call.method === "terminalOpen"));
      await target.evaluate(() => {
        window.qa.terminalFrame("legacy terminal ready");
        window.qa.clearCalls();
        window.qa.failNext("terminalScroll", "unsupported");
      });
      await target.waitForFunction(() => window.scrollRenderer.modes.mouseTrackingMode === "none");
      await gesture();
      await target.waitForFunction(() => window.qa.calls.some(call => call.method === "terminalScroll"));
      await target.evaluate(() => {
        window.scrollController.setFullTerminalComposeLive(true);
        window.scrollController.fullTerminalControlOptions().keyboard.open(true);
      });
      await target.locator(".xterm-helper-textarea").focus();
      await target.keyboard.type("y");
      await target.waitForFunction(() => window.qa.calls.some(call => call.method === "terminalInput" && call.args[2].includes(121)));
      const stage = await target.evaluate(() => window.scrollController.getFullTerminalView().stage);
      assert(stage === "live", `${name}: unsupported scroll stopped control`);
      results.push({ name, guided, held, tail, before: before.split("\n")[0], after: after.split("\n")[0], mouseReports: reports.length,
        burstGaps: [burst[1] - burst[0], burst[2] - burst[1]], pageRouting: "passed", alternateSwipe: "no input", stage });
    } finally {
      await context.close();
    }
  }
  return results;
}
