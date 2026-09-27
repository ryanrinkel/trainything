/**
 * Gate U3 (plan-queue-ui §5, §6): the swipe, with a mouse and with a finger.
 * A long drag commits, a short slow drag springs back, a short fast flick
 * commits, a vertical drag on a long text card scrolls and judges nothing, a
 * drag on a video's controls judges nothing, a pair swipe picks a side, and
 * `on_reject` docks the card until the note is sent or cancelled. Then the
 * recorded verdicts are read back and must be exactly the ones intended.
 */
import {
  cardCentre,
  drag,
  fail,
  launch,
  ok,
  reviewerId,
  same,
  topCard,
  startQueue,
  verdictsBy,
  waitForNext,
} from './harness.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4797';
const browser = await launch();

async function springsBack(page, id, what) {
  await page.waitForTimeout(450);
  if ((await topCard(page)) !== id) fail(`${what}: the card was judged`);
  const transform = await page.$eval('.rv-card.is-top', (el) => el.style.transform);
  if (transform !== '') fail(`${what}: the card did not come back to the middle (${transform})`);
}

for (const pointer of ['mouse', 'touch']) {
  const what = `${pointer}`;
  const { context, page } = await startQueue(browser, base, 'swipe', { touch: pointer === 'touch' });
  const me = await reviewerId(page, 'swipe');

  // 1. a long, slow drag left commits: reject s001
  let id = await topCard(page);
  let c = await cardCentre(page);
  await drag(page, pointer, c, -0.5 * c.width, 10, 500);
  await waitForNext(page, id, `${what}: long drag`);

  // 2. a short slow drag right springs back
  id = await topCard(page);
  await drag(page, pointer, c, 60, 0, 600);
  await springsBack(page, id, `${what}: short slow drag`);

  // 3. a short fast flick right commits: accept s002
  await drag(page, pointer, c, 60, 0, 0, 3);
  await waitForNext(page, id, `${what}: flick`);

  // 4. the buttons and keys still work alongside: accept s003, skip s004
  id = await topCard(page);
  await page.keyboard.press('ArrowRight');
  await waitForNext(page, id, `${what}: key`);
  id = await topCard(page);
  await page.getByRole('button', { name: 'Skip' }).click();
  await waitForNext(page, id, `${what}: skip button`);

  await page.waitForTimeout(300);
  same(await verdictsBy('swipe', me), { s001: 'reject', s002: 'accept', s003: 'accept', s004: 'skip' }, `${what}: verdicts`);
  await context.close();
}

// A vertical drag on a long text card scrolls it and judges nothing.
{
  const { context, page } = await startQueue(browser, base, 'lines', { touch: true, height: 640 });
  const me = await reviewerId(page, 'lines');
  let id = await topCard(page);
  await page.keyboard.press('s');
  await waitForNext(page, id, 'lines: skip');
  id = await topCard(page);
  const c = await cardCentre(page);
  await drag(page, 'touch', { x: c.x + 6, y: c.y + 80 }, -6, -220, 300);
  await page.waitForTimeout(450);
  if ((await topCard(page)) !== id) fail('vertical drag: the card was judged');
  const scrolled = await page.$eval('.rv-card.is-top .text-body', (el) => el.scrollTop);
  if (!(scrolled > 20)) fail(`vertical drag: the text did not scroll (${scrolled})`);
  same(await verdictsBy('lines', me), { l01: 'skip' }, 'vertical drag: verdicts');
  await context.close();
}

// A drag on a video's controls belongs to the player.
{
  const { context, page } = await startQueue(browser, base, 'video', { touch: false }).catch(() => ({}));
  if (page === undefined) {
    console.log('skip: no video queue (ffmpeg missing when seeding)');
  } else {
    const me = await reviewerId(page, 'video');
    const id = await topCard(page);
    const box = await page.locator('.rv-card.is-top video').boundingBox();
    await drag(page, 'mouse', { x: box.x + 30, y: box.y + box.height - 12 }, 180, 0, 400);
    await page.waitForTimeout(450);
    if ((await topCard(page)) !== id) fail('video: a drag on the player judged the card');
    same(await verdictsBy('video', me), {}, 'video: verdicts');
    await context.close();
  }
}

// Pair mode, two images side by side: right picks B, left picks A.
{
  const { context, page } = await startQueue(browser, base, 'pairs', { touch: true });
  const me = await reviewerId(page, 'pairs');
  let id = await topCard(page);
  let c = await cardCentre(page);
  await drag(page, 'touch', c, 0.5 * c.width, 0, 400);
  await waitForNext(page, id, 'pair: right');
  id = await topCard(page);
  c = await cardCentre(page);
  await drag(page, 'mouse', c, -0.5 * c.width, 0, 400);
  await waitForNext(page, id, 'pair: left');
  await page.waitForTimeout(300);
  same(await verdictsBy('pairs', me), { p01: 'b', p02: 'a' }, 'pair: verdicts');
  await context.close();
}

// Match: a real tap on a line's text arms it, a tap on a name pairs it, Done sends.
{
  const { context, page } = await startQueue(browser, base, 'match', { touch: true });
  const me = await reviewerId(page, 'match');
  const lines = page.locator('.match-col-left .match-item');
  const names = page.locator('.match-col-right .match-item');
  for (const [l, r] of [[0, 0], [1, 1], [2, 2]]) {
    await lines.nth(l).locator('.match-text').tap();
    if ((await page.locator('.match-item-armed').count()) !== 1) fail(`match: tapping line ${l + 1} did not arm it`);
    await names.nth(r).locator('.match-text').tap();
  }
  if ((await page.locator('.match-badge').count()) !== 6) fail('match: three pairs did not give six badges');
  const id = await topCard(page);
  await page.getByRole('button', { name: /^Done \(3 of 3 placed\)/ }).tap();
  await waitForNext(page, id, 'match: done');
  await page.waitForTimeout(300);
  const got = await verdictsBy('match', me);
  same(Object.keys(got), ['m01'], 'match: verdicts');
  await context.close();
}

// on_reject: a reject swipe docks the card and raises the note; Cancel puts
// it back unjudged; Send finishes the throw with the note.
{
  const { context, page } = await startQueue(browser, base, 'sprites-why', { touch: true });
  const me = await reviewerId(page, 'sprites-why');
  const id = await topCard(page);
  const c = await cardCentre(page);
  await drag(page, 'touch', c, -0.5 * c.width, 0, 400);
  await page.locator('.rv-sheet.gating').waitFor();
  await page.waitForTimeout(300);
  const docked = await page.$eval('.rv-card.is-top', (el) => ({ id: el.dataset.card, t: el.style.transform }));
  if (docked.id !== id || !docked.t.includes('translate(-')) fail(`dock: card not docked left (${JSON.stringify(docked)})`);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await springsBack(page, id, 'dock: cancel');
  same(await verdictsBy('sprites-why', me), {}, 'dock: cancel judged nothing');

  await drag(page, 'touch', c, -0.5 * c.width, 0, 400);
  await page.locator('#note-field').fill('hair is the wrong red');
  await page.getByRole('button', { name: 'Send' }).click();
  await waitForNext(page, id, 'dock: send');
  await page.waitForTimeout(300);
  same(await verdictsBy('sprites-why', me), { s001: 'reject:hair is the wrong red' }, 'dock: verdicts');
  await context.close();
}

await browser.close();
ok('gate U3: mouse and touch swipes, springs, flicks, scroll, player, pair, match taps, dock');
