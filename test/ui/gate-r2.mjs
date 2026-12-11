/**
 * Gate R2 (and the embed half of R1): the landing page, with the demo queue
 * framed in it.
 *
 * Against `site/public/` served statically. The visible text is 250 words or
 * fewer. At 360, 768 and 1280 px, light and dark, nothing overflows. With
 * scripts off the page still reads, the poster shows and the form posts.
 * The framed queue posts one message when it is ready, one per verdict and one
 * per undo, each line equal to `labelsJsonl`'s, and the readback panel shows
 * them; inside the frame Done leaves its own JSONL out. A message from another
 * origin, or from anything that is not the frame, is ignored. A thumb dragged
 * up over the card scrolls the page. By keyboard alone a visitor can copy the
 * command, judge all five cards and send the form.
 */
import { cardCentre, drag, fail, launch, ok, same } from './harness.mjs';
import { serve } from './static.mjs';
import { expectedLines } from './try-deck.mjs';

const site = await serve();
const browser = await launch();
const errors = (page, what) => page.on('pageerror', (err) => fail(`${what}: page error: ${err.message}`));

// --- the words ---------------------------------------------------------------------
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  errors(page, 'words');
  await page.goto(`${site.base}/`);
  const words = (await page.evaluate(() => document.body.innerText)).split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  if (words.length > 250) fail(`the page has ${words.length} words; the limit is 250`);
  same(await page.locator('h1').textContent(), 'Keep Humans in the loop.', 'the headline');
  await page.close();
  ok(`the page is ${words.length} words`);
}

// --- nothing overflows ---------------------------------------------------------------
for (const width of [360, 768, 1280]) {
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme });
    const page = await context.newPage();
    errors(page, `${width} ${scheme}`);
    await page.goto(`${site.base}/`);
    await page.locator('#demo.live').waitFor({ timeout: 5000 }).catch(() => fail(`${width} ${scheme}: the framed queue never went live`));
    const over = await page.evaluate(() => {
      const wide = document.documentElement.clientWidth;
      const out = [];
      if (document.documentElement.scrollWidth > wide) out.push(`page scrolls sideways: ${document.documentElement.scrollWidth}px`);
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('.trap')) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && (r.right > wide + 0.5 || r.left < -0.5)) out.push(`${el.tagName}.${el.className}: ${Math.round(r.left)}..${Math.round(r.right)}`);
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible' && el.clientWidth > 0 && getComputedStyle(el).display !== 'inline') {
          out.push(`${el.tagName}.${el.className}: content ${el.scrollWidth}px in ${el.clientWidth}px`);
        }
      }
      return out;
    });
    if (over.length > 0) fail(`${width} ${scheme}: ${over.slice(0, 4).join('; ')}`);
    await context.close();
  }
}
ok('nothing overflows at 360, 768 and 1280 px, light and dark');

// --- scripts off ----------------------------------------------------------------------
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(`${site.base}/`);
  for (const text of ['Keep Humans in the loop.', 'npx trainything', 'How it works', '$15']) {
    if ((await page.getByText(text, { exact: false }).count()) === 0) fail(`scripts off: "${text}" is missing`);
  }
  const poster = page.locator('.phone img');
  if (!(await poster.isVisible())) fail('scripts off: the poster is not shown');
  same(await page.locator('#demo').evaluate((el) => getComputedStyle(el).opacity), '0', 'scripts off: the empty frame is hidden');
  same(await page.getAttribute('#join', 'method'), 'post', 'scripts off: the form method');
  same(await page.getAttribute('#join', 'action'), '/api/waitlist', 'scripts off: the form action');
  await context.close();
  ok('with scripts off the page reads, the poster shows and the form posts');
}

// --- the framed queue and the readback ---------------------------------------------------
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  errors(page, 'embed');
  await page.addInitScript(() => {
    if (window.top !== window) return;
    window.__messages = [];
    window.addEventListener('message', (e) => window.__messages.push({ origin: e.origin, data: e.data }));
  });
  await page.goto(`${site.base}/`);
  const demo = page.frameLocator('#demo');
  const frame = () => page.frames().find((f) => f.url().includes('/try/'));
  const panel = () => page.locator('#readback code').allTextContents();
  const top = () => frame().getAttribute('.rv-card.is-top', 'data-card');
  const settled = async (id) => {
    await frame().waitForFunction((old) => {
      const el = document.querySelector('.rv-card.is-top');
      return document.querySelector('.done') !== null || (el !== null && el.dataset.card !== old);
    }, id);
    await page.waitForTimeout(350);
  };

  await page.locator('#demo.live').waitFor();
  await page.locator('#demo').scrollIntoViewIfNeeded();
  await demo.getByRole('button', { name: /^start$/i }).click();
  await demo.locator('.rv-card.is-top').waitFor();
  same(await panel(), [], 'the panel before a verdict');
  same(await page.locator('#readback p').textContent(), 'One line per swipe.', 'the empty panel');

  // A thumb dragged up over the card scrolls the page; the card stays.
  await page.evaluate(() => document.querySelector('.phone').scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => window.scrollY);
  const box = await page.locator('#demo').boundingBox();
  await drag(page, 'touch', { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 0, -220, 300);
  await page.waitForTimeout(500);
  const moved = (await page.evaluate(() => window.scrollY)) - before;
  if (moved < 100) fail(`a vertical drag over the card scrolled the page by ${moved}px`);
  same(await top(), 'mira-01', 'the card after a vertical drag');
  await page.evaluate(() => document.querySelector('.phone').scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);

  // A sideways swipe judges, inside the frame.
  const fbox = await page.locator('#demo').boundingBox();
  const c = await frame().locator('.rv-card.is-top').boundingBox();
  await drag(page, 'touch', { x: fbox.x + c.x + c.width / 2, y: fbox.y + c.y + c.height / 2 }, 0.5 * c.width, 0, 400);
  await settled('mira-01');
  same(await panel(), expectedLines({ 'mira-01.png': 'accept' }), 'the panel after a swipe right');

  const press = async (name) => {
    const id = await top();
    await demo.getByRole('button', { name, exact: true }).click();
    await settled(id);
  };
  await press('Reject');
  // undo takes the line away again
  await demo.locator('.rv-below .rv-undo').getByRole('button', { name: /undo/i }).click();
  await frame().locator('.rv-card.is-top[data-card="mira-02"]').waitFor();
  await page.waitForTimeout(300);
  same(await panel(), expectedLines({ 'mira-01.png': 'accept' }), 'the panel after an undo');
  await press('Reject');
  await press('Accept');
  await press('Reject');
  await press('Accept');
  await demo.locator('.done').waitFor();

  const verdicts = { 'mira-01.png': 'accept', 'mira-02.png': 'reject', 'blurb-03.txt': 'accept', 'mira-04.png': 'reject', 'survey-1': 'accept' };
  const want = expectedLines(verdicts);
  same(await panel(), want, 'the panel at the end');

  const messages = (await page.evaluate(() => window.__messages)).filter((m) => m.data && m.data.source === 'trainything-try');
  if (messages.some((m) => m.origin !== site.base)) fail('a demo message came from another origin');
  const types = messages.map((m) => m.data.type);
  same(types.filter((t) => t === 'verdict').length, 6, 'verdict messages (five cards, one judged twice)');
  same(types.filter((t) => t === 'undo').length, 1, 'undo messages');
  same(types[0], 'ready', 'the first message');
  for (const m of messages.filter((x) => x.data.type === 'verdict')) {
    if (!want.includes(m.data.line)) fail(`a verdict line is not labelsJsonl's: ${m.data.line}`);
  }
  same(messages.at(-1).data.lines, want, 'the last message');
  same(messages.at(-1).data.done, true, 'the last message says done');

  if ((await demo.locator('.try-jsonl').count()) !== 0) fail('framed, Done still shows its own JSONL');
  if ((await demo.locator('.try-cmd').count()) !== 1) fail('framed, Done does not show the install command');
  ok('the frame posts ready, each verdict and the undo; the panel shows labelsJsonl lines; a vertical drag scrolls the page');

  // --- forged messages -------------------------------------------------------------------
  const forged = { source: 'trainything-try', type: 'verdict', ref: 'x', line: 'FORGED', lines: ['FORGED'], done: false };
  // from the page itself: the right origin, but not the frame
  await page.evaluate((m) => window.postMessage(m, '*'), forged);
  // from a frame on another origin
  const other = await serve({ extra: { '/forge.html': `<script>parent.postMessage(${JSON.stringify(forged)}, '*')</script>` } });
  await page.evaluate((src) => {
    const f = document.createElement('iframe');
    f.src = src;
    document.body.appendChild(f);
    return new Promise((r) => f.addEventListener('load', r));
  }, `${other.base}/forge.html`);
  await page.waitForTimeout(400);
  const seen = (await page.evaluate(() => window.__messages)).filter((m) => m.data && m.data.line === 'FORGED');
  same(seen.length, 2, 'the forged messages arrived');
  same(await panel(), want, 'the panel after forged messages');
  await other.close();
  await context.close();
  ok('a message from another origin, or not from the frame, is ignored');
}

// --- keyboard alone -------------------------------------------------------------------------
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  errors(page, 'keyboard');
  let posted = null;
  await page.route('**/api/waitlist', (route) => {
    posted = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, message: 'Thanks for your feedback.' } });
  });
  await page.goto(`${site.base}/`);
  await page.locator('#demo.live').waitFor();
  const frame = () => page.frames().find((f) => f.url().includes('/try/'));
  const active = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return el ? `${el.tagName}:${el.textContent?.trim().slice(0, 20) ?? ''}:${el.getAttribute('name') ?? ''}` : '';
    });
  const tabTo = async (test, what) => {
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press('Tab');
      if (await test()) return;
    }
    fail(`keyboard: Tab never reached ${what}`);
  };

  await tabTo(async () => (await frame().evaluate(() => document.activeElement?.textContent ?? '')) === 'Start', 'Start in the frame');
  await page.keyboard.press('Enter');
  for (const [id, key] of [['mira-01', 'ArrowRight'], ['mira-02', 'ArrowLeft'], ['blurb-03', 'ArrowRight'], ['mira-04', 'ArrowLeft'], ['survey-1', 'ArrowRight']]) {
    await frame().locator(`.rv-card.is-top[data-card="${id}"]`).waitFor();
    await page.waitForTimeout(300);
    await page.keyboard.press(key);
  }
  await frame().locator('.done').waitFor({ timeout: 3000 }).catch(() => fail('keyboard: the five cards did not finish'));
  same((await page.locator('#readback code').count()), 5, 'keyboard: lines in the panel');

  await tabTo(async () => (await active()).startsWith('BUTTON:Copy'), 'the Copy button');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  same(await page.evaluate(() => navigator.clipboard.readText()), 'npx trainything', 'the clipboard');

  await tabTo(async () => (await active()).endsWith(':email'), 'the email field');
  await page.keyboard.type('keys@example.com');
  await page.keyboard.press('Enter');
  await page.locator('#join.done .thanks').waitFor({ timeout: 3000 }).catch(() => fail('keyboard: the form did not send'));
  same(posted, { email: 'keys@example.com', website: '' }, 'keyboard: what the form sent');
  await context.close();
  ok('by keyboard alone: the command copied, five cards judged, the form sent');
}

await browser.close();
await site.close();
ok('gate R2: the landing page and its framed queue');
