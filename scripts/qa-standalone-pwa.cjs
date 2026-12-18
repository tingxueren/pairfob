// Run against loopback Vite QA fixtures. Real touch/mouse input; simulated
// standalone and visualViewport metrics do not replace physical iPhone checks.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const repo = path.resolve(__dirname, '..');
const tools = process.env.PAIRFOB_PLAYWRIGHT_MODULE || path.join(repo, '.dev/browser-tools/node_modules/playwright');
const playwright = require(tools);
const base = process.env.PAIRFOB_QA_URL || 'http://127.0.0.1:5209';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('QA URL must be loopback');
const artifacts = path.resolve(process.env.PAIRFOB_QA_ARTIFACTS || path.join(repo, '.dev/standalone-pwa-qa'));
const surfaces = [
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'tablet820', width: 820, height: 768, touch: true },
  { name: 'tablet1024', width: 1024, height: 768, touch: true },
  { name: 'desktop', width: 1440, height: 900, touch: false },
];
const results = [];
const engines = (process.env.PAIRFOB_QA_BROWSERS || 'chromium').split(',');

async function inspect(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const qa = window.qa.snapshot();
    const field = document.querySelector('textarea[name="pairfob-compose"]');
    return {
      overflow: qa.overflow, errors: qa.errors,
      standalone: root.dataset.standalone,
      inlineHeight: root.style.getPropertyValue('--vv-height'),
      keyboard: root.dataset.kb,
      app: document.querySelector('#app').getBoundingClientRect().toJSON(),
      field: field?.getBoundingClientRect().toJSON(),
      draft: field?.value, owner: field?.dataset.viewportQaOwner,
      padding: field?.closest('.dock') ? getComputedStyle(field.closest('.dock')).paddingBottom : null,
      focused: document.activeElement?.tagName,
      mutations: qa.calls.filter(call => call.kind === 'mutation'),
    };
  });
}

async function setScene(page, scene) {
  await page.evaluate(async scene => window.qa.setScene(scene), scene);
  await page.waitForFunction(() => window.qa.snapshot().ready);
}

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  for (const engine of engines) {
    const browser = await playwright[engine].launch({
      headless: true,
      ...(engine === 'chromium' ? { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } : {}),
    });
    try {
      for (const surface of surfaces) for (const standalone of [false, true]) {
        const label = `${engine}-${surface.name}-${standalone ? 'installed' : 'browser'}`;
        const context = await browser.newContext({
          viewport: { width: surface.width, height: surface.height },
          screen: { width: surface.width, height: surface.height },
          hasTouch: surface.touch, isMobile: surface.touch,
        });
        try {
          await context.addInitScript(({ standalone, height }) => {
            Object.defineProperty(navigator, 'standalone', { value: standalone, configurable: true });
            const viewport = window.visualViewport;
            window.qaViewportHeight = height - (standalone ? 59 : 0);
            Object.defineProperties(viewport, {
              height: { configurable: true, get: () => window.qaViewportHeight },
              offsetTop: { configurable: true, get: () => 0 },
              scale: { configurable: true, get: () => 1 },
            });
          }, { standalone, height: surface.height });
          const page = await context.newPage();
          page.setDefaultTimeout(60_000);
          const errors = [];
          page.on('pageerror', error => errors.push(String(error)));
          await page.goto(`${base}/qa/index.html?scene=guided&lang=zh`);
          await page.waitForFunction(() => window.qa?.snapshot().ready);
          const initial = await inspect(page);
          assert.equal(initial.standalone, standalone ? '1' : undefined, label);
          if (standalone) assert.equal(initial.inlineHeight,
            initial.focused === 'TEXTAREA' ? `${surface.height}px` : '',
            `${label}: truncated launch viewport pinned`);
          if (surface.touch) assert.notEqual(initial.focused, 'TEXTAREA', `${label}: automatic focus`);
          assert(Math.abs(initial.app.bottom - surface.height) <= 1, `${label}: bottom gap`);

          const field = page.locator('textarea[name="pairfob-compose"]');
          await field.evaluate(field => { field.dataset.viewportQaOwner = 'original'; });
          if (surface.touch) await field.tap(); else await field.click();
          await page.keyboard.type('viewport draft');
          // Use a real visualViewport event with controlled metrics: desktop
          // browser automation cannot raise the iPhone software keyboard.
          await page.evaluate(height => {
            window.qaViewportHeight = height - 320;
            window.visualViewport.dispatchEvent(new Event('resize'));
          }, surface.height);
          await page.waitForFunction(() => document.documentElement.dataset.kb === 'open');
          const opened = await inspect(page);
          assert.equal(opened.draft, 'viewport draft', `${label}: keyboard lost draft`);
          assert.equal(opened.owner, 'original', `${label}: keyboard replaced field`);
          assert.equal(opened.padding, '6px', `${label}: keyboard kept bottom safe inset`);
          assert(opened.field.bottom <= surface.height - 320 + 1, `${label}: field behind keyboard`);

          await field.evaluate(field => field.blur());
          await page.evaluate(({ standalone, height }) => {
            window.qaViewportHeight = height - (standalone ? 59 : 0);
            window.dispatchEvent(new Event('pageshow'));
            window.dispatchEvent(new Event('orientationchange'));
            document.dispatchEvent(new Event('visibilitychange'));
          }, { standalone, height: surface.height });
          await page.waitForFunction(() => document.documentElement.dataset.kb === 'closed');
          const restored = await inspect(page);
          if (standalone) assert.equal(restored.inlineHeight,
            restored.focused === 'TEXTAREA' ? `${surface.height}px` : '',
            `${label}: bottom gap after keyboard`);
          assert.equal(restored.draft, 'viewport draft', `${label}: resume lost draft`);
          assert.equal(restored.owner, 'original', `${label}: resume replaced field`);
          assert.equal(restored.mutations.length, 0, `${label}: unintended send`);
          await page.screenshot({ path: path.join(artifacts, `${label}.png`) });

          const scenes = [];
          for (const scene of ['chat-complete', 'home-populated', 'settings', 'workspace-files', 'connect', 'terminal-frame']) {
            await setScene(page, scene);
            const state = await inspect(page);
            assert.equal(state.overflow.documentX, 0, `${label}/${scene}: overflow`);
            assert.deepEqual(state.errors, [], `${label}/${scene}: fixture errors`);
            // List/settings pages scroll when their content exceeds the screen.
            if (standalone) assert(state.app.bottom >= surface.height - 1,
              `${label}/${scene}: bottom gap (${state.app.bottom} < ${surface.height})`);
            scenes.push({ scene, state });
          }
          assert.deepEqual(errors, [], `${label}: runtime errors`);
          results.push({ label, initial, opened, restored, scenes });
          console.log(`${label}: passed`);
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
  await fs.writeFile(path.join(artifacts, 'report.json'), JSON.stringify({
    passed: true,
    boundary: 'QA fixtures; real touch/mouse/keyboard input; simulated standalone and visualViewport; no live transport or physical iPhone',
    results,
  }, null, 2));
}

main().catch(async error => {
  console.error(error);
  await fs.mkdir(artifacts, { recursive: true });
  await fs.writeFile(path.join(artifacts, 'report.json'), JSON.stringify({ passed: false, error: String(error), results }, null, 2));
  process.exitCode = 1;
});
