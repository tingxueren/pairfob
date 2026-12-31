(async function checkTerminalTouch(page, { name, touch, height }) {
  const assert = (ok, why) => { if (!ok) throw Error(`${name}: ${why}`); };
  const callCount = method => page.evaluate(method => window.qa.calls.filter(call => call.method === method).length, method);
  const scene = mode => page.evaluate(mode => window.qa.setScene(mode), mode);
  const settle = () => page.waitForTimeout(360);
  const keyboard = async open => {
    await page.evaluate(available => {
      Object.defineProperty(visualViewport, "height", { configurable: true, value: available });
      visualViewport.dispatchEvent(new Event("resize"));
    }, open ? Math.round(height * 0.55) : height);
    await settle();
  };
  const bar = page.locator(".keyboard-strip");
  const field = page.locator(".full-terminal-compose-input");
  await page.goto(new URL("/qa/index.html?scene=guided&lang=zh", page.url()).href);
  await page.waitForFunction(() => window.qa?.snapshot().ready);
  await page.evaluate(async () => {
    const { Terminal } = await import("/src/features/session/full-terminal/full-terminal-xterm.ts");
    const open = Terminal.prototype.open;
    Terminal.prototype.open = function (...args) {
      window.touchTerm = this;
      return open.apply(this, args);
    };
    window.controller = await import("/src/features/session/full-terminal/full-terminal.ts");
  });
  if (!touch) {
    await scene("terminal-wide");
    await field.click();
    await page.keyboard.type("draft");
    await keyboard(true);
    assert(!await bar.count() && await field.inputValue() === "draft", "strip stole hardware input");
    await keyboard(false);
    const screen = await page.locator(".xterm-screen").boundingBox();
    await page.mouse.move(screen.x + 12, screen.y + 12);
    await page.mouse.down();
    await page.waitForTimeout(510);
    await page.mouse.move(screen.x + 120, screen.y + 12, { steps: 5 });
    await page.mouse.up();
    assert(await page.evaluate(() => window.touchTerm.hasSelection()) && !await page.locator(".terminal-selection").count(), "mouse selection lost");
    const context = await page.context().browser().newContext({ viewport: page.viewportSize(), hasTouch: true });
    try {
      const tablet = await context.newPage();
      await tablet.goto(page.url());
      const wideTouch = await checkTerminalTouch(tablet, { name: `${name}-touch`, touch: true, height });
      return { mouseSelection: true, hardware: true, wideTouch };
    } finally { await context.close(); }
  }
  const cdp = await page.context().newCDPSession(page);
  const dispatch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const down = (...points) => dispatch("touchStart", ...points);
  const move = (...points) => dispatch("touchMove", ...points);
  const up = () => dispatch("touchEnd");
  const resize = () => callCount("terminalResize");
  const exerciseBar = async (input, method) => {
    const live = method === "live";
    const full = method !== "sendKeys";
    if (!live) {
      await input.tap();
      await input.fill("draft");
      await input.evaluate(node => node.setSelectionRange(1, 4));
    }
    const baseline = await resize();
    await keyboard(true);
    const writes = full ? "terminalInput" : method;
    const before = await callCount(writes);
    const focus = () => input.evaluate(node => [node === document.activeElement, node.selectionStart, node.selectionEnd]);
    const saved = await focus();
    assert(saved[0], "missing focus before " + method);
    await bar.waitFor({ state: "visible", timeout: 3000 });
    assert(await bar.evaluate(node => {
      const box = node.getBoundingClientRect();
      const buttons = [...node.querySelectorAll("button")];
      return box.height <= 36 && buttons.length === 10 && buttons.every(button => {
        const rect = button.getBoundingClientRect();
        return rect.top >= box.top && rect.bottom <= box.bottom && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + 12));
      });
    }), "strip overlaps another control");
    const changes = await resize();
    assert(changes === baseline + Number(full), "keyboard opened with extra grid changes");
    for (const modifier of ["alt", "cmd"]) {
      await page.evaluate(async mod => {
        window.pad = await import("/src/features/session/keypad/keypad.ts");
        pad.pressModifier(mod);
        pad.releaseModifier(mod);
      }, modifier);
      const clear = bar.locator("button").first();
      await page.waitForFunction(() => document.querySelector(".keyboard-strip[data-latch]"), null, { timeout: 2000 });
      assert(await clear.evaluate((node, mod) => {
        const rect = node.getBoundingClientRect();
        return node.innerText.toLowerCase().includes(mod) && node.getAttribute("aria-label").toLowerCase().includes(mod)
          && node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      }, modifier), "latch obscured " + modifier);
      await clear.tap();
      assert(await page.evaluate(() => !pad.activeModifiers().length) && await callCount(writes) === before
        && JSON.stringify(await focus()) === JSON.stringify(saved) && await resize() === changes, "latch cancel changed input " + method);
    }
    const composing = type => input.evaluate((node, type) => node.dispatchEvent(new CompositionEvent(type, { bubbles: true })), type);
    await composing("compositionstart");
    for (const index of [0, 5, 4, 3]) await bar.locator("button").nth(index).tap();
    await page.waitForTimeout(100);
    assert(await callCount(writes) === before && !await bar.locator(".key-mod.on").count(), "key or modifier leaked during IME " + method);
    assert(JSON.stringify(await focus()) === JSON.stringify(saved), "IME lost focus or range " + method);
    await composing("compositionend");
    await page.waitForTimeout(60);
    if (!live) {
      const protectedFocus = await page.evaluate(() => {
        const other = document.createElement("textarea");
        document.body.append(other);
        other.focus();
        other.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        const strip = document.querySelector(".keyboard-strip");
        const buttons = strip.querySelectorAll("button");
        for (const index of [0, 3, 4, 9]) buttons[index].click();
        const safe = document.activeElement === other && !strip.classList.contains("is-shown") && !strip.querySelector(".key-mod.on");
        other.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        other.remove();
        return safe;
      });
      assert(protectedFocus && await callCount(writes) === before, "strip handled another editor's composition");
      await input.evaluate((node, saved) => { node.focus(); node.setSelectionRange(saved[1], saved[2]); }, saved);
      await bar.waitFor({ state: "visible", timeout: 2000 });
    }
    await bar.locator("button").nth(1).tap();
    await page.waitForFunction(({ before, writes }) => window.qa.calls.filter(call => call.method === writes).length > before, { before, writes });
    assert(JSON.stringify(await focus()) === JSON.stringify(saved), "tab moved selection " + method);
    await bar.locator("button").nth(3).tap();
    assert(JSON.stringify(await focus()) === JSON.stringify(saved), "modifier moved selection " + method);
    await page.keyboard.insertText("l");
    await settle();
    const delivered = await page.evaluate(({ before, writes }) => window.qa.calls.filter(call => call.method === writes)
      .slice(before).flatMap(call => call.args[writes === "terminalInput" ? 2 : 1]), { before, writes });
    assert(JSON.stringify(delivered) === JSON.stringify(full ? [9, 12] : ["tab", "ctrl+l"]), "misrouted keys " + JSON.stringify(delivered));
    assert((await focus())[0] && (live || await input.inputValue() === "draft"), "draft changed " + method);
    assert(await resize() === changes, "press resized grid");
    await bar.locator("button").last().tap();
    await keyboard(false);
    assert(!await bar.count() && await resize() === changes + Number(full), "keyboard closed with extra grid changes");
  };
  await exerciseBar(page.locator("textarea[name=pairfob-compose]:visible").first(), "sendKeys");
  await scene("terminal-wide");
  await exerciseBar(field, "terminalInput");
  const width = page.viewportSize().width;
  if (width === 820 || width === 1024) {
    await page.evaluate(async () => {
      const data = await import("/qa/data.ts");
      const board = await import("/src/features/board/layout-store.ts");
      const catalog = await import("/src/features/dashboard/catalog-store.ts");
      const snapshot = data.snapshot();
      const layout = snapshot.layouts[0];
      layout.area.width = 160;
      layout.panes[0].rect.width = 120;
      layout.panes[1].rect.x = 120;
      board.projectSnapshot(snapshot, catalog.liveAgents());
      window.controller.setTermFit("pan", 120);
    });
    await settle();
    await field.tap();
    const base = await resize();
    await keyboard(true);
    const thumb = page.locator(".full-terminal-pan-thumb");
    await thumb.waitFor({ timeout: 2500 });
    const grip = await thumb.evaluate(node => {
      const box = node.getBoundingClientRect();
      const strip = document.querySelector(".keyboard-strip.is-shown");
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (!strip || strip.getBoundingClientRect().top < box.bottom || !node.contains(document.elementFromPoint(x, y))) return null;
      return { x, y };
    });
    assert(grip && await resize() === base + 1 && await page.evaluate(() => window.touchTerm.cols === 120), "fixed-column thumb occluded or grid changed twice");
    await down(grip);
    await move({ x: grip.x + 75, y: grip.y });
    await up();
    await settle();
    assert(await page.locator(".full-terminal-pan").evaluate(node => node.scrollLeft > 20)
      && await bar.isVisible() && await resize() === base + 1, "thumb drag lost focus or resized PTY");
    await bar.locator("button").last().tap();
    await keyboard(false);
    assert(await resize() === base + 2, "fixed-column close resized twice");
    await page.evaluate(() => window.controller.setTermFit("fit"));
    await settle();
  }
  await field.fill("");
  await page.evaluate(() => window.controller.setFullTerminalComposeLive(true));
  await page.locator(".full-terminal-live-focus").tap();
  await exerciseBar(page.locator(".xterm-helper-textarea"), "live");
  await scene("terminal-core");
  const first = "https://example.org/path/".padEnd(40, "a");
  const tail = "file?q=12";
  const left = "this sentence wraps between words here";
  const right = "without losing spaces";
  await page.evaluate(({ first, tail, left, right }) => {
    const term = window.touchTerm;
    window.qa.terminalFrame(`\x1b[5;1H${first}\r\n${tail}\r\n\r\n${left}\r\n${right}`, { cols: 40, rows: term.rows });
  }, { first, tail, left, right });
  await page.waitForFunction(text => window.touchTerm.buffer.active.getLine(8)?.translateToString(true) === text, right);
  await settle();
  const point = (column, row) => page.evaluate(({ column, row }) => {
    const rect = document.querySelector(".xterm-screen").getBoundingClientRect();
    return { x: rect.left + (column + 0.5) * rect.width / window.touchTerm.cols,
      y: rect.top + (row + 0.5) * rect.height / window.touchTerm.rows };
  }, { column, row });
  const menu = page.locator(".selection-menu");
  const hold = async row => {
    await down(await point(3, row));
    await menu.waitFor({ timeout: 2200 });
  };
  const grid = await resize();
  await hold(4);
  assert(await page.evaluate(() => window.touchTerm.getSelection()) === first, "long press missed URL");
  await move(await point(tail.length - 1, 5));
  await up();
  await menu.locator("button").first().tap();
  await menu.waitFor({ state: "detached" });
  const copied = await page.evaluate(() => window.qa.calls.findLast(call => call.method === "clipboard.writeText")?.args[0]);
  assert(copied === first + tail, "URL not joined " + copied);
  const command = "echo ".padEnd(40, "a");
  for (const [head, suffix, separator] of [[first, "-suffix", ""], [first, "#fragment", ""], [first, "%20end", ""], [command, "echo next", "\n"],
    ["  systemctl start ".padEnd(40, "a"), "  systemctl status app", "\n"], ["  tool start the ".padEnd(40, "b"), "  tool status", "\n"],
    ["curl https://example.org/".padEnd(40, "a"), "docker ps", "\n"], ["docker run ".padEnd(40, "b"), "docker ps", "\n"], [first, "mytool status", "\n"]]) {
    await page.evaluate(({ head, suffix }) => window.qa.terminalFrame(`\x1b[5;1H${head}\r\n\x1b[2K${suffix}`, { cols: 40, rows: window.touchTerm.rows, full: false }), { head, suffix });
    await page.waitForFunction(text => window.touchTerm.buffer.active.getLine(5)?.translateToString(true) === text, suffix);
    await hold(4);
    await move(await point(suffix.length - 1, 5));
    await up();
    await menu.locator("button").first().tap();
    await menu.waitFor({ state: "detached" });
    const actual = await page.evaluate(() => window.qa.calls.findLast(call => call.method === "clipboard.writeText")?.args[0]);
    assert(actual === head.trimStart() + separator + suffix, "hard break " + JSON.stringify(actual));
  }
  const lastRow = await page.evaluate(() => window.touchTerm.rows - 1);
  for (const row of [0, lastRow]) {
    await page.evaluate(row => window.qa.terminalFrame(`\x1b[${row + 1};1H\x1b[2Ktest ok`, { cols: 40, rows: window.touchTerm.rows, full: false }), row);
    await page.waitForFunction(row => window.touchTerm.buffer.active.getLine(row)?.translateToString(true) === "test ok", row);
    await hold(row);
    await up();
    const handles = await page.locator(".selection-handle").evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (!node.contains(document.elementFromPoint(x, y))) throw Error("short token handle collision");
      return { x, y };
    }));
    await down(handles[row === 0 ? 0 : 1]);
    await move(await point(row === 0 ? 2 : 6, row));
    await up();
    assert(await page.evaluate(() => window.touchTerm.getSelection()) === (row === 0 ? "st" : "test ok"), "wrong short token endpoint " + row);
    await menu.locator("button").last().tap();
  }
  await hold(0);
  await move(await point(16, lastRow));
  await up();
  assert(await menu.evaluate(menu => {
    const rect = menu.getBoundingClientRect();
    const handles = [...document.querySelectorAll(".selection-handle")];
    const controls = [...handles, ...menu.querySelectorAll("button")];
    return controls.length === 5 && handles[0].getBoundingClientRect().bottom <= rect.top
      && handles[1].getBoundingClientRect().top >= rect.bottom && controls.every(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      });
  }), "full-height selection controls overlap");
  await menu.locator("button").last().tap();
  await page.evaluate(() => window.controller.setFullTerminalComposeLive(true));
  await page.locator(".full-terminal-live-focus").tap();
  const helper = page.locator(".xterm-helper-textarea");
  await helper.dispatchEvent("compositionstart", { bubbles: true });
  await hold(7);
  await up();
  await menu.locator("button").nth(1).tap();
  assert(await menu.isVisible() && await page.evaluate(() => window.touchTerm.getSelection() === "this" && document.activeElement.matches(".xterm-helper-textarea")
    && document.querySelector(".full-terminal-host.is-composing") !== null && window.controller.fullTerminalControlOptions().keyboard.isOpen()), "Live IME interrupted by insert");
  await helper.dispatchEvent("compositionend", { bubbles: true });
  const end = await page.locator(".selection-handle.is-end").boundingBox();
  assert(end.width >= 44 && end.height >= 44, "small handle");
  await down({ x: end.x + 22, y: end.y + 22 });
  await move(await point(right.length - 1, 8));
  await up();
  await menu.locator("button").nth(1).tap();
  assert(await field.inputValue() === `${left} ${right}`, "paragraph missing from draft: " + await field.inputValue());
  assert(await resize() === grid && !await callCount("terminalInput"), "selection resized or sent input");
  await page.evaluate(async () => { window.gate = await import("/src/features/session/guided/send-gate.ts"); });
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".full-terminal-pad .attach-btn").tap()]);
  await picker.setFiles({ name: "probe.txt", mimeType: "text/plain", buffer: Buffer.from("upload") });
  await page.locator(".attach-chip").waitFor();
  await page.locator(".full-terminal-compose-send").tap();
  await page.waitForFunction(() => window.gate.sendGateSnapshot().waiting, null, { timeout: 1200 });
  await hold(7);
  await up();
  await menu.locator("button").nth(1).tap();
  assert(await page.evaluate(() => !window.gate.sendGateSnapshot().waiting && !document.querySelector(".attach-chip-badge.is-ok")), "upload gate not reset before completion");
  await page.locator(".attach-chip-badge.is-ok").waitFor();
  await settle();
  assert(await field.inputValue() === `${left} ${right}\nthis` && !await callCount("terminalInput"), "upload auto-sent appended selection");
  await page.evaluate(() => window.controller.setFullTerminalComposeLive(true));
  await settle();
  assert(await field.isVisible() && await field.inputValue() === `${left} ${right}\nthis` && !await callCount("terminalInput"), "Live submitted multiline draft");
  await field.fill("");
  await page.evaluate(() => {
    window.syntheticClicks = 0;
    document.querySelector(".xterm-screen").addEventListener("mousedown", () => window.syntheticClicks++);
  });
  await hold(7);
  await up();
  const blank = await point(23, 10);
  assert(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches(".terminal-selection"), blank), "no blank selection area");
  await down(blank);
  await up();
  await menu.waitFor({ state: "detached" });
  await page.evaluate(() => window.qa.terminalFrame(Array.from({ length: 1150 }, (_, index) => `row_${index} tail\r\n`).join(""), { full: false }));
  await page.waitForFunction(() => window.touchTerm.buffer.active.baseY === 1000);
  const position = () => page.evaluate(() => window.touchTerm.buffer.active.viewportY);
  await page.evaluate(() => window.touchTerm.scrollLines(-40));
  await hold(5);
  const original = await page.evaluate(() => window.touchTerm.getSelection());
  assert(/^row_\d+$/.test(original), "missing history token " + original);
  await page.evaluate(() => window.qa.terminalFrame("new\r\n".repeat(3), { full: false }));
  await page.waitForFunction(() => window.touchTerm.buffer.active.viewportY === 957);
  assert(await menu.isVisible() && await page.evaluate(() => window.touchTerm.getSelection()) === original, "trim dismissed selection");
  await move(await point(original.length + 4, 5));
  await up();
  await menu.locator("button").first().tap();
  await menu.waitFor({ state: "detached" });
  assert(await page.evaluate(() => window.qa.calls.findLast(call => call.method === "clipboard.writeText")?.args[0]) === original + " tail", "trim moved drag anchor");
  const edgeStart = await position();
  await hold(5);
  await move(await point(3, 0));
  await page.waitForFunction(start => window.touchTerm.buffer.active.viewportY <= start - 3, edgeStart, { timeout: 1500 });
  await up();
  await menu.locator("button").last().tap();
  await menu.waitFor({ state: "detached" });
  const origin = await point(9, 4);
  await down(origin);
  await move({ x: origin.x, y: origin.y + 100 });
  await page.waitForTimeout(140);
  await up();
  const paused = await position();
  await page.waitForTimeout(170);
  assert(await position() === paused, "paused release coasted");
  await down(origin);
  for (const offset of [28, 56, 84, 112, 140]) await move({ x: origin.x, y: origin.y + offset });
  await up();
  const released = await position();
  await page.waitForFunction(row => window.touchTerm.buffer.active.viewportY < row - 1, released, { timeout: 1500 });
  await down(origin);
  const caught = await position();
  await up();
  await page.waitForTimeout(220);
  assert(await position() === caught && !await page.evaluate(() => window.syntheticClicks), "catch turned into tap or glide continued");
  assert(!await callCount("terminalInput") && !await callCount("terminalScroll"), "history reached remote");
  await down(origin);
  for (const offset of [30, 60, 90, 120]) await move({ x: origin.x, y: origin.y + offset });
  await up();
  const sliding = await position();
  await page.waitForFunction(row => window.touchTerm.buffer.active.viewportY < row, sliding, { timeout: 1500 });
  await page.locator(".full-terminal-scroll button").last().tap();
  const braked = await position();
  await settle();
  assert(await position() === braked, "rail failed to brake gesture");
  await page.evaluate(() => window.controller.setFullTerminalComposeLive(true));
  await page.locator(".full-terminal-live-focus").waitFor();
  await settle();
  await down(origin);
  for (const offset of [30, 60, 90, 120]) await move({ x: origin.x, y: origin.y + offset });
  await up();
  const fling = await position();
  await page.waitForFunction(row => window.touchTerm.buffer.active.viewportY < row, fling, { timeout: 1500 });
  await page.locator(".full-terminal-live-focus").tap();
  const opened = await position();
  await settle();
  const afterOpen = await page.evaluate(() => ({ row: window.touchTerm.buffer.active.viewportY,
    open: window.controller.fullTerminalControlOptions().keyboard.isOpen(), focus: document.activeElement.className }));
  assert(afterOpen.row === opened && afterOpen.open && afterOpen.focus.includes("xterm-helper-textarea"), `glide after ${opened}: ${JSON.stringify(afterOpen)}`);
  await keyboard(true);
  await bar.waitFor({ state: "visible", timeout: 3000 });
  const keyboardGrid = await resize();
  await page.evaluate(() => window.touchTerm.scrollToBottom());
  const lifted = () => page.waitForFunction(() => parseFloat(document.querySelector(".full-terminal-canvas").style.marginTop) < 0, null, { timeout: 2000 });
  await lifted();
  await page.evaluate(() => window.touchTerm.scrollToTop());
  assert(await page.evaluate(() => {
    const canvas = document.querySelector(".full-terminal-canvas");
    return !window.touchTerm.buffer.active.viewportY && !canvas.style.marginTop && !canvas.style.clipPath
      && canvas.querySelector(".xterm-screen").getBoundingClientRect().top >= document.querySelector(".full-terminal-pan").getBoundingClientRect().top - 1;
  }), "history first row clipped");
  await page.evaluate(() => window.touchTerm.scrollToBottom());
  await lifted();
  assert(await resize() === keyboardGrid, "history lift resized grid");
  await page.locator(".full-terminal-live-focus").tap();
  await keyboard(false);
  await page.evaluate(() => window.qa.terminalFrame("\x1b[?1000h\x1b[?1006h", { full: false }));
  await page.waitForFunction(() => window.touchTerm.modes.mouseTrackingMode === "vt200");
  const bottom = await page.evaluate(() => {
    window.touchTerm.scrollToBottom();
    window.touchTerm.scrollLines(-2);
    return window.touchTerm.buffer.active.baseY;
  });
  const button = await page.locator(".full-terminal-scroll .scroll-down").boundingBox();
  assert(await position() === bottom - 2, "hold did not start in history");
  await down({ x: button.x + button.width / 2, y: button.y + button.height / 2 });
  await page.waitForTimeout(650);
  await up();
  assert(await position() === bottom && !await callCount("terminalInput") && !await callCount("terminalScroll"), "held button escaped history");
  await page.evaluate(() => window.qa.terminalFrame("\x1b[?1000l\x1b[?1006l", { full: false }));
  await page.waitForFunction(() => window.touchTerm.modes.mouseTrackingMode === "none");
  const font = () => page.evaluate(() => window.touchTerm.options.fontSize);
  const before = await font();
  const pinch = spread => [-1, 1].map((side, id) => ({ id, x: origin.x + side * spread, y: origin.y }));
  await down(...pinch(22));
  await move(...pinch(38));
  await up();
  await settle();
  const locked = await font();
  assert(locked > before && locked <= 22, "pinch did not lock font " + JSON.stringify({ before, locked }));
  await scene("guided");
  await scene("terminal-core");
  assert(await font() === locked, "renderer forgot font");
  await page.locator(".full-terminal-chrome .icon-more").tap();
  await page.locator(".menu-stepper-btn").first().tap();
  await settle();
  assert(await font() === locked - 1 && (await page.locator(".menu-stepper-value").innerText()).includes(String(locked - 1)), "step unlocked font");
  assert(await page.getByText("重置终端字号", { exact: true }).isVisible(), "reset missing after step");
  await page.touchscreen.tap(5, 5);
  await settle();
  await scene("guided");
  await scene("terminal-core");
  assert(await font() === locked - 1, "stepped lock not restored");
  await page.locator(".full-terminal-chrome .icon-more").tap();
  await page.getByText("重置终端字号", { exact: true }).tap();
  await page.waitForFunction(before => window.touchTerm.options.fontSize === before, before);
  await scene("guided");
  await scene("terminal-core");
  assert(await font() === before, "font reset did not persist");
  if (width >= 900) {
    await page.locator(".full-terminal-chrome .icon-workspace").tap();
    const inspector = async (selector, trigger = selector) => {
      const editor = page.locator(selector).first();
      await page.locator(trigger).first().tap({ timeout: 3000 });
      await keyboard(true);
      await editor.dispatchEvent("compositionstart", { bubbles: true });
      const inputs = await callCount("terminalInput");
      assert(!await bar.isVisible() && await page.locator(".full-terminal-host").isVisible(), "strip visible in inspector");
      await bar.evaluate(node => { for (const key of node.querySelectorAll("button")) key.click(); });
      await settle();
      assert(await editor.evaluate(node => node === document.activeElement) && await callCount("terminalInput") === inputs, "inspector composition triggered terminal input");
      await editor.dispatchEvent("compositionend", { bubbles: true });
      await editor.blur();
      await keyboard(false);
    };
    await page.locator(".inspector-tab").filter({ hasText: "文件" }).tap({ timeout: 3000 });
    await inspector(".workspace-filter-input", ".workspace-filter");
    await page.locator(".inspector-tab").filter({ hasText: "更改" }).tap({ timeout: 3000 });
    await page.locator(".workspace-change").filter({ hasText: "app.ts" }).first().tap({ timeout: 3000 });
    await page.locator(".workspace-diff-line.diff-add").first().tap({ timeout: 3000 });
    await inspector("form.diff-note-inline textarea");
  }
  return { latch: true, multiline: true, fullHeightSelection: true, indented: true, hold: true, historyLift: true,
    strip: ["guided", "full", "live"], ime: true, outsideFocus: true, inspector: width >= 900, pan120: width === 820 || width === 1024,
    shortHandles: true, railBrake: true, liveInsertGuard: true, copied, punctuation: true, trim: true, uploadCancelled: true, keyboardBrake: true,
    draft: true, glideRows: released - caught, brakeClicks: 0, before, locked, stepped: locked - 1, reset: await font() };
})
