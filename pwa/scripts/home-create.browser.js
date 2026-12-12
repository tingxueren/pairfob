/** Keep the dashboard's create action out of the list's touch targets. */
(async function checkHomeCreate(page, { name, width, height, touch }) {
  const check = (ok, why) => { if (!ok) throw Error(name + ": " + why); };
  const press = locator => touch ? locator.tap() : locator.click();
  const language = name.endsWith("-en") ? "en" : "zh";
  const url = new URL("/qa/index.html?scene=home-busy&lang=" + language, page.url());
  await page.goto(url.href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(async () => { await window.qa.ready; await document.fonts.ready; });
  const phone = width < 720 || (width < 900 && height < 500);
  const fab = page.locator(".tab-bar .create-fab");
  const noWrites = () => page.evaluate(() => !window.qa.calls.some(c =>
    ["createConversation", "createTab", "sendKeys", "sendText", "terminalInput"].includes(c.method)));
  if (!phone) {
    check(!await page.locator(".tab-bar,.create-fab").count(), "wide screen acquired a bottom bar");
    const rail = page.locator(".rail-create:visible").first();
    await press(rail);
    await page.locator(".create-submit:visible").first().waitFor();
    check(await noWrites(), "opening rail create wrote to a computer");
    return { rail: true };
  }
  const scene = name => page.evaluate(async n => {
    await window.qa.setScene(n);
    await document.fonts.ready;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, name);
  await fab.waitFor();
  await page.waitForTimeout(350);
  const metrics = () => page.evaluate(() => {
    const nav = document.querySelector(".tab-bar");
    const bar = nav.getBoundingClientRect();
    const button = nav.querySelector(".create-fab");
    const box = button.getBoundingClientRect();
    const targets = [...nav.querySelectorAll("button")];
    return {
      count: targets.length,
      fit: box.top >= bar.top && box.bottom <= bar.bottom && bar.bottom <= innerHeight + 1 &&
        document.documentElement.scrollWidth <= innerWidth && nav.scrollWidth <= nav.clientWidth + 1,
      reachable: targets.every(t => {
        const r = t.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44 && t.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }),
      label: !!button.getAttribute("aria-label"),
      tabs: targets.slice(0, 3).map(t => t.getBoundingClientRect().x),
      x: box.x, y: box.y, height: bar.height,
    };
  });
  const initial = await metrics();
  check(initial.fit && initial.reachable && initial.label && initial.count === 4, JSON.stringify(initial));
  let samples = 0;
  if (width === 390 && height === 844 && touch) {
    const buttons = await page.evaluate(() => {
      window.hitLog = [];
      const stop = e => {
        window.hitLog.push(e.target.closest(".group-tool")?.getAttribute("aria-label"));
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      window.addEventListener("click", stop, true);
      window.endHitTest = () => window.removeEventListener("click", stop, true);
      return [...document.querySelectorAll(".group-tool")].filter(b => b.getAttribute("aria-label")?.includes("dashboard")).map(b => {
        const r = b.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2, b.getAttribute("aria-label")];
      });
    });
    check(buttons.length === 2, "dashboard controls missing");
    const expected = [];
    for (const [x, y, label] of buttons) for (const dy of [-12, 0, 12]) {
      await page.touchscreen.tap(x, y + dy);
      expected.push(label);
    }
    const log = await page.evaluate(() => { window.endHitTest(); return window.hitLog; });
    check(JSON.stringify(log) === JSON.stringify(expected), "wrong tap target " + JSON.stringify(log));
    samples = log.length;
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(380);
  const scrolled = await metrics();
  check(scrolled.reachable && scrolled.fit && initial.x === scrolled.x && initial.y === scrolled.y, "create moved on scroll");
  const tabs = page.locator(".tab-bar-item");
  for (const i of [2, 1, 0]) {
    await press(tabs.nth(i));
    await page.waitForFunction(index => document.querySelectorAll(".tab-bar-item")[index]?.getAttribute("aria-current") === "page", i);
    const lefts = await tabs.evaluateAll(items => items.map(t => t.getBoundingClientRect().x));
    check(lefts.every((x, j) => x === initial.tabs[j]), "tab targets moved");
    check(await fab.count() === (i ? 0 : 1), "create leaked to the wrong tab");
  }
  // Simulate a larger caption and a home indicator inset without altering
  // the viewport or claiming a physical iPhone safe-area test.
  const style = await page.addStyleTag({ content: ".tab-bar { padding-bottom: 34px; --text-caption: 15px; --text-secondary: 17px; }" });
  const padded = await metrics();
  check(padded.fit && padded.reachable && padded.height >= 84, "padded " + JSON.stringify(padded));
  await style.evaluate(el => el.remove());
  await scene("home-empty");
  check(await page.locator(".create-fab").count() === 0, "empty view duplicated create");
  await scene("home-empty-locked");
  check(!await fab.count(), "create without permission");
  await scene("home-offline");
  check(!await fab.count() || !await fab.isEnabled(), "offline create enabled");
  await scene("home-busy");
  await fab.waitFor();
  // A long pointer press on a newly attached action must not be lost.
  await fab.dispatchEvent("pointerdown", { isPrimary: true, pointerType: "touch", pointerId: 7, button: 0 });
  await page.locator(".create-submit:visible").first().waitFor({ timeout: 3500 });
  await fab.dispatchEvent("pointerup", { isPrimary: true, pointerType: "touch", pointerId: 7, button: 0 });
  check(await noWrites(), "hold wrote to a computer");
  await page.goto(url.href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  await press(fab);
  await page.locator(".create-submit:visible").first().waitFor({ timeout: 3500 });
  check(await noWrites(), "tap wrote to a computer");
  return { samples, barHeight: initial.height, tap: true, hold: true };
})
