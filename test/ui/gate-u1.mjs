/**
 * Gate U1 (plan-queue-ui §6): in every mode, at a small phone with its
 * toolbars showing, a tall phone and a landscape phone, with a long text card
 * and with the note sheet open, the question is fully inside the viewport --
 * and so are the controls, because the screen never scrolls as a whole.
 *
 *   node test/ui/gate-u1.mjs http://127.0.0.1:4797
 *
 * Expects the queues `test/ui/seed.sh` makes. Chromium comes from
 * PLAYWRIGHT_CHROMIUM, or Playwright's cache.
 */
import { launch, fail, ok, settle } from './harness.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4797';
const VIEWPORTS = [
  [390, 560],
  [390, 844],
  [844, 390],
];
// lines: its second card is the ~300-word one, and its prompt clamps
const QUEUES = ['sprites', 'lines', 'pairs', 'tpairs', 'choose', 'select', 'match'];

const browser = await launch();
let checks = 0;

async function inViewport(page, selector, what) {
  const box = await page.locator(selector).first().boundingBox();
  const vp = page.viewportSize();
  if (box === null) fail(`${what}: ${selector} is not on the page`);
  const inside = box.y >= 0 && box.x >= 0 && box.y + box.height <= vp.height + 0.5 && box.x + box.width <= vp.width + 0.5;
  if (!inside) fail(`${what}: ${selector} at ${JSON.stringify(box)} is outside ${vp.width}x${vp.height}`);
  checks += 1;
}

async function pageScrolls(page, what) {
  const scrolls = await page.evaluate(() => document.scrollingElement.scrollHeight > innerHeight + 1);
  if (scrolls) fail(`${what}: the page itself scrolls`);
}

for (const slug of QUEUES) {
  for (const [w, h] of VIEWPORTS) {
    const what = `${slug} @ ${w}x${h}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(`${base}/r/${slug}`);
    await page.getByRole('button', { name: /^(start|continue)$/i }).click();
    await page.locator('.rv-card.is-top').waitFor();
    if (slug === 'lines') {
      // the long card is second
      await page.keyboard.press('s');
      await page.waitForFunction(() => document.querySelector('.rv-card.is-top .text-count')?.textContent?.startsWith('1,'));
    }
    await inViewport(page, '#rv-prompt', what);
    await inViewport(page, '.rv-controls', what);
    await pageScrolls(page, what);

    await page.keyboard.press('n');
    await page.locator('#note-field').waitFor();
    await page.locator('#note-field').fill('a note that is long enough to wrap onto a second line of the field');
    await settle(page, '.rv-sheet');
    await inViewport(page, '#rv-prompt', `${what}, note open`);
    await inViewport(page, '.rv-sheet', `${what}, note open`);
    await pageScrolls(page, `${what}, note open`);

    // a phone keyboard takes ~40% of the height: the card gives it up, not the prompt
    await page.setViewportSize({ width: w, height: Math.round(h * 0.6) });
    await page.waitForTimeout(100);
    await inViewport(page, '#rv-prompt', `${what}, note open, keyboard up`);
    await ctx.close();
  }
}

await browser.close();
ok(`gate U1: ${checks} checks across ${QUEUES.length} queues and ${VIEWPORTS.length} viewports`);
