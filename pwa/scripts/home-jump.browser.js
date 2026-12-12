/** Actual touch/click and layout. Only the visual viewport above the keys is simulated. */
(async function checkHomeJump(page, { name, width, height, touch }) {
  const check = (ok, why) => { if (!ok) throw Error(name + ": " + why); };
  const press = item => touch ? item.tap() : item.click();
  const url = new URL("/qa/index.html?scene=home-busy&lang=" + (name.endsWith("-en") ? "en" : "zh"), page.url());
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw Error("Fixtures require loopback");
  const home = async () => {
    await page.goto(url.href);
    await page.waitForFunction(() => window.qa);
    await page.evaluate(async () => { await window.qa.ready; await document.fonts.ready; window.qa.clearCalls(); });
    await page.waitForTimeout(305);
  };
  const quiet = async () => check(await page.evaluate(() => !window.qa.calls.some(c =>
    ["promptAgent", "sendKeys", "sendText", "terminalInput", "createTab", "createConversation"].includes(c.method))),
  "navigation or editing wrote to a computer");
  const landscape = height < 500 && width > height;
  const short = touch ? height - (landscape ? 201 : height < 720 ? 302 : 342) : height;
  const viewport = async (available, pan = 0) => {
    if (!touch) return;
    await page.evaluate(({ available, pan }) => {
      Object.defineProperties(visualViewport, {
        height: { configurable: true, value: available }, offsetTop: { configurable: true, value: pan },
      });
      visualViewport.dispatchEvent(new Event("resize"));
      visualViewport.dispatchEvent(new Event("scroll"));
    }, { available, pan });
    await page.waitForTimeout(425);
  };
  const fits = async (locator, why) => {
    const box = await locator.evaluate((el, touch) => {
      const b = el.getBoundingClientRect(), x = b.left + b.width / 2;
      const top = visualViewport.offsetTop;
      const ok = b.left >= -1 && b.right <= innerWidth + 1 && b.top >= top - 1 && b.bottom <= top + visualViewport.height + 1
        && (!touch || b.height >= 44) && document.documentElement.scrollWidth <= innerWidth + 1
        && [b.top + 3, b.bottom - 3, b.top + b.height / 2].every(y => el.contains(document.elementFromPoint(x, y)));
      return ok ? "" : JSON.stringify([b.left, b.top, b.width, b.height, top, visualViewport.height]);
    }, touch);
    check(!box, why + " " + box);
  };
  await home();
  await press(page.locator(".tab-bar .create-fab:visible,.rail-create:visible").first());
  const label = page.locator(".create-sheet-body .create-field input.create-input:not(.is-mono):visible").last();
  await label.waitFor();
  await page.waitForTimeout(345);
  await press(label);
  await label.fill("测试会话");
  const samples = touch ? [[short, 0], ...(landscape ? [] : [[short, 200]]), [height, 0], [short, 0], [height, 0]] : [[height, 0]];
  for (const [size, offset] of samples) {
    await viewport(size, offset);
    await fits(label, "name field covered");
    await fits(page.locator(".create-submit:visible").first(), "create button covered");
    check(await label.evaluate(el => el === document.activeElement && el.value === "测试会话"), "lost focus or text");
  }
  await quiet();

  await home();
  const phone = width < 720 || (width < 900 && landscape);
  const trigger = page.locator(phone ? ".herd-search" : ".rail-search");
  await fits(trigger, "search target");
  const group = page.locator(".herd-group").filter({ has: page.locator(".group-name", { hasText: /^pairfob$/ }) }).first();
  const heading = group.locator(".group-title").first();
  if (await heading.getAttribute("aria-expanded") === "true") await press(heading);
  await page.waitForTimeout(345);
  check(await group.locator(".herd-group-fold").evaluate(el => el.inert && el.getBoundingClientRect().height <= 1),
    "group not folded");
  await press(trigger);
  const field = page.locator(".palette-input");
  await field.waitFor();
  await viewport(short);
  await field.fill("ios");
  await page.waitForTimeout(280);
  const hit = page.locator(".palette-row.is-session");
  check(await hit.count() === 1, "expected one folded session");
  await fits(field, "search box");
  await fits(hit, "search result behind keyboard");
  const target = await hit.getAttribute("data-pane-id");
  if (touch) {
    await viewport(short - 14, 14);
    await fits(hit, "search result after focus pan");
    await press(hit);
  } else {
    await page.keyboard.press("Enter");
  }
  await viewport(height);
  await page.waitForFunction(() => document.querySelector(".pane-root") && !document.querySelector("dialog.command-palette[open]"));
  check(await page.evaluate(async target => {
    const path = "/src/features/session/session-store.ts";
    const session = await import(performance.getEntriesByType("resource").find(e => new URL(e.name).pathname === path)?.name || path);
    return session.openPaneId() === target;
  }, target), "wrong result opened");
  await quiet();
  return { samples: samples.length, folded: true };
})
