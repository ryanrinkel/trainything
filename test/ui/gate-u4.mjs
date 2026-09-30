/**
 * Gate U4 (plan-queue-ui §5.7): undo after a swipe, after a button and after
 * a key each leave no judgment behind and put the same card back on top. The
 * last card of a queue can be taken back from the Done screen. (The "six
 * seconds is too late" case went with the clock: plan-note §5.1, gate N2.)
 */
import { cardCentre, drag, fail, launch, ok, reviewerId, same, startQueue, topCard, verdictsBy, waitForNext } from './harness.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4797';
const browser = await launch();
const { context, page } = await startQueue(browser, base, 'swipe', { touch: true });
const me = await reviewerId(page, 'swipe');

async function undoBrings(id, how, what) {
  if (how === 'row') await page.locator('.rv-below .rv-undo').getByRole('button', { name: /undo/i }).click();
  else await page.keyboard.press('z');
  await page.waitForFunction((want) => document.querySelector('.rv-card.is-top')?.dataset.card === want, id, { timeout: 3000 }).catch(() =>
    fail(`${what}: the card did not come back`),
  );
  await page.waitForTimeout(150);
  same(await verdictsBy('swipe', me), {}, `${what}: judgment left behind`);
}

// after a swipe, by the control in the row under the card
let id = await topCard(page);
const c = await cardCentre(page);
await drag(page, 'touch', c, -0.5 * c.width, 0, 400);
await waitForNext(page, id, 'swipe');
await undoBrings(id, 'row', 'undo after a swipe');

// after a button, by Z
await page.getByRole('button', { name: 'Accept' }).click();
await waitForNext(page, id, 'button');
await undoBrings(id, 'z', 'undo after a button');

// after a key, by Z, straight away (the verdict may still be in flight)
await page.keyboard.press('ArrowLeft');
await page.keyboard.press('z');
await page.waitForFunction((want) => document.querySelector('.rv-card.is-top')?.dataset.card === want, id, { timeout: 3000 }).catch(() =>
  fail('undo after a key: the card did not come back'),
);
await page.waitForTimeout(300);
same(await verdictsBy('swipe', me), {}, 'undo after a key: judgment left behind');

await context.close();

// the last card, from the Done screen
{
  const { context: ctx, page: p } = await startQueue(browser, base, 'tpairs', { touch: false });
  const who = await reviewerId(p, 'tpairs');
  const last = await topCard(p);
  await p.keyboard.press('ArrowLeft');
  await p.locator('.done').waitFor();
  await p.keyboard.press('z');
  await p.waitForFunction((want) => document.querySelector('.rv-card.is-top')?.dataset.card === want, last, { timeout: 3000 }).catch(() =>
    fail('undo from Done: the card did not come back'),
  );
  same(await verdictsBy('tpairs', who), {}, 'undo from Done: verdicts');
  await ctx.close();
}

await browser.close();
ok('gate U4: undo after swipe, button and key; from Done');
