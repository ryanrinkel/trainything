/**
 * Gate E1: the last verdict ends the queue once, on a slow link too.
 *
 * Over a tunnel the verdict's round trip is long. While it was in flight the
 * loop used to ask `next` as well (no card, not done: "fetch one"), and when
 * that request reached the server first it handed the last card back, so the
 * reviewer saw it bounce in again where the Done screen belonged. Here the
 * verdict is held for half a second: nothing may ask `next` meanwhile, the
 * card must not come back, and Done must show.
 */
import { fail, launch, ok, startQueue, topCard } from './harness.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4797';
const browser = await launch();
const { context, page } = await startQueue(browser, base, 'tpairs', { touch: false });
const last = await topCard(page);

// Armed just before the key press: the stray `next` left the page in the same
// tick as the verdict, before any route handler had run.
let judging = false;
let nextWhileJudging = 0;
await page.route('**/judge*', async (route) => {
  await new Promise((resolve) => setTimeout(resolve, 500));
  await route.continue();
});
page.on('request', (request) => {
  if (judging && /\/next(\?|$)/.test(request.url())) nextWhileJudging += 1;
});
page.on('requestfinished', (request) => {
  if (/\/judge(\?|$)/.test(request.url())) judging = false;
});

judging = true;
await page.keyboard.press('ArrowLeft');
await page.locator('.done').waitFor({ timeout: 3000 }).catch(() => fail('last card: Done never showed'));
await page.waitForTimeout(600);
if (nextWhileJudging > 0) fail(`last card: ${nextWhileJudging} next request(s) raced the verdict`);
if ((await page.locator('.rv-card.is-top').count()) > 0) fail(`last card: ${last} came back after Done`);
if ((await page.locator('.done').count()) !== 1) fail('last card: Done did not stay');

await context.close();
await browser.close();
ok('gate E1: the last verdict ends the queue once; nothing races it');
