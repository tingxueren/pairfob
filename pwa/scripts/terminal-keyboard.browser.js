/** Real renderer with a prompt on the last row. Only the keyboard viewport is simulated. */
(async function checkTerminalKeyboard(page, { name, touch, width, height }) {
  const assert = (ok, why) => { if (!ok) throw new Error(name + ": " + why); };
  const press = loc => touch ? loc.tap() : loc.click();
  const sideways = width > height && height <= 500;
  const pause = () => page.waitForTimeout(340); // Includes the host's 120ms height settle.
  const resizes = () => page.evaluate(() => window.qa.calls.filter(c => c.method === "terminalResize")
    .map(c => c.args.slice(2, 4)));
  await page.goto(new URL("/qa/index.html?lang=zh&scene=terminal-wide", page.url()).href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  const dock = page.locator(".full-terminal-pad:visible").first();
  const field = dock.locator(".full-terminal-compose-input");
  await press(field);
  await field.fill("中文");
  await page.waitForFunction(() => window.qa.calls.some(c => c.method === "terminalResize"));
  await pause();
  const viewport = async (available, offset = 0) => {
    await page.evaluate(({ available, offset }) => {
      Object.defineProperties(visualViewport, {
        height: { configurable: true, value: available },
        offsetTop: { configurable: true, value: offset },
      });
      visualViewport.dispatchEvent(new Event("resize"));
      visualViewport.dispatchEvent(new Event("scroll"));
    }, { available, offset });
  };
  const check = async stage => {
    const status = await dock.evaluate(pad => {
      const root = pad.closest(".full-terminal-root");
      const rect = sel => root.querySelector(sel)?.getBoundingClientRect();
      const pan = rect(".full-terminal-pan");
      const screen = rect(".xterm-screen");
      const keys = rect(".pad-panel, .keyboard-strip.is-shown");
      const tray = rect(".attach-tray");
      const rail = rect(".full-terminal-scroll");
      const hit = el => {
        const b = el.getBoundingClientRect();
        const x = b.left + b.width / 2;
        const top = visualViewport.offsetTop;
        return b.top >= top - 1 && b.bottom <= top + visualViewport.height + 1 &&
          b.height >= 44 && b.left >= -1 && b.right <= innerWidth + 1 &&
          [b.top + 5, b.bottom - 5, b.top + b.height / 2].every(y => el.contains(document.elementFromPoint(x, y)));
      };
      const rows = window.qa.calls.filter(c => c.method === "terminalResize").at(-1)?.args[3];
      return {
        field: hit(pad.querySelector(".compose-unfold") ?? pad.querySelector(".full-terminal-compose-input")),
        send: hit(pad.querySelector(".full-terminal-compose-send")),
        prompt: rows >= 5 && screen.bottom <= Math.min(pan.bottom, keys?.top ?? Infinity) + 1 &&
          screen.bottom - screen.height / rows >= pan.top - 1,
        separate: !tray || !rail || tray.left >= rail.right || tray.right <= rail.left ||
          tray.top >= rail.bottom || tray.bottom <= rail.top,
        fits: document.documentElement.scrollWidth <= innerWidth + 1,
      };
    });
    assert(Object.values(status).every(Boolean), stage + " " + JSON.stringify(status));
  };
  const initial = await resizes();
  const baseline = initial.length;
  const [columns, rows] = initial.at(-1);
  const waitForGrid = (count, restored) => page.waitForFunction(({ count, restored, columns, rows }) => {
    const changes = window.qa.calls.filter(c => c.method === "terminalResize");
    const last = changes.at(-1)?.args;
    return changes.length > count && last[2] === columns && (restored ? last[3] === rows : last[3] < rows);
  }, { count, restored, columns, rows }, { timeout: 4500 });
  const short = sideways ? 209 : Math.round(height * 0.55);
  if (touch) {
    for (const value of [height - 40, short + 48, short]) await viewport(value);
    await waitForGrid(baseline, false);
    await pause();
    assert((await resizes()).length === baseline + 1, "expected exactly one terminal resize on keyboard open");
  }
  await check("one line");
  const afterKeyboard = (await resizes()).length;
  const draft = "一行\n二行\n三行\n四行\n最后一行";
  await field.fill(draft);
  await field.evaluate(f => f.setSelectionRange(3, 5));
  if (touch) await viewport(short, 12);
  await pause();
  await check("multiline draft");
  assert(await field.evaluate(f => f === document.activeElement && f.selectionStart === 3 && f.selectionEnd === 5),
    "keyboard movement disturbed selection or focus");
  assert((await resizes()).length === afterKeyboard, "draft resized the computer");
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), press(dock.locator(".attach-btn"))]);
  await picker.setFiles({ name: "short.txt", mimeType: "text/plain", buffer: Buffer.from("test") });
  await dock.locator(".attach-chip").first().waitFor();
  await pause();
  await check("attachment");
  const unfold = dock.locator(".compose-unfold");
  if (await unfold.isVisible()) {
    await press(unfold);
    await pause();
    assert(await field.evaluate(f => f === document.activeElement && f.selectionStart === 3 && f.selectionEnd === 5),
      "unfolding lost the selection");
    await check("resumed editing");
  }
  assert((await resizes()).length === afterKeyboard, "attachment resized the computer");
  if (touch) {
    await viewport(height);
    // Wait for the initial grid, not just a timer. A late keyboard close
    // must not be misattributed to the next tap on the keypad.
    await waitForGrid(afterKeyboard, true);
  }
  await pause();
  await check("restored viewport");
  const restored = (await resizes()).length;
  assert(restored === afterKeyboard + Number(touch), "unexpected terminal resize count on keyboard close");
  await press(dock.locator(".dock-keys-btn"));
  await dock.locator(".pad-panel").waitFor();
  await pause();
  await check("keypad");
  const final = await resizes();
  assert(final.length === restored, "keypad resized the computer " + JSON.stringify(final));
  assert(await field.inputValue() === draft, "lost the draft");
  assert(!await page.evaluate(() => window.qa.calls.some(c => c.method === "terminalInput")), "unexpected terminal write");
  return { short, resizes: await resizes() };
})
