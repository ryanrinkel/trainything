/**
 * Gate L1 (plan-lightbox §4 step 6): a tap on an image opens the light box.
 *
 * A tap on the card's image opens it over the whole screen, focus on its ✕,
 * the sprite still pixelated and bigger than on the card. A tap on the image
 * inside keeps it open; a tap on the backdrop, Escape, the ✕ and the back
 * button each close it, on the same card, with no verdict and no history
 * entry left behind. The verdict keys (arrows, S, Z) do nothing while it is
 * open. A swipe still judges afterwards, and a mouse swipe that starts on the
 * image does not open it on release. In a side-by-side pair a tap opens it and
 * nothing inside picks a side; in a stacked pair a tap on the image still
 * picks that side. Then the recorded verdicts must be exactly the ones
 * intended.
 */
import { cardCentre, drag, fail, focused, launch, ok, reviewerId, same, startQueue, topCard, verdictsBy, waitForNext } from './harness.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4797';
const browser = await launch();

const box = (page) => page.locator('.lightbox');
const stage = (page) => page.locator('.rv-card.is-top .fit-stage').first();

async function opens(page, what) {
  await stage(page).tap();
  try {
    await box(page).waitFor({ timeout: 2000 });
  } catch {
    fail(`${what}: the tap did not open the light box`);
  }
}

async function closed(page, id, what) {
  try {
    await box(page).waitFor({ state: 'detached', timeout: 2000 });
  } catch {
    fail(`${what}: the light box is still open`);
  }
  // Our own history.back() lands a beat later.
  await page.waitForTimeout(150);
  if ((await topCard(page)) !== id) fail(`${what}: the card changed`);
  const state = await page.evaluate(() => window.history.state);
  if (state !== null && typeof state === 'object' && state.trainythingLightbox) fail(`${what}: the light box's history entry is still current`);
}

/** Tap the backdrop: the bottom-left corner, outside the image. */
async function tapBackdrop(page) {
  const vp = page.viewportSize();
  await page.touchscreen.tap(6, vp.height - 6);
}

// --- single: open, look, and every way out -----------------------------------
{
  const slug = 'lightbox';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const url = page.url();
  const historyAtStart = await page.evaluate(() => window.history.length);
  const first = await topCard(page);

  same(await stage(page).getAttribute('title'), 'Tap to inspect', 'the tooltip');
  same(await stage(page).evaluate((el) => getComputedStyle(el).cursor), 'zoom-in', 'the cursor');
  const onCard = await stage(page).locator('img').boundingBox();

  await opens(page, 'first tap');
  const vp = page.viewportSize();
  const overlay = await box(page).boundingBox();
  if (overlay.x !== 0 || overlay.y !== 0 || overlay.width !== vp.width || overlay.height !== vp.height) {
    fail(`the light box is not full screen: ${JSON.stringify(overlay)} in ${vp.width}x${vp.height}`);
  }
  same(await box(page).getAttribute('role'), 'dialog', 'role');
  same(await box(page).getAttribute('aria-modal'), 'true', 'aria-modal');
  if ((await page.evaluate(() => document.querySelector('.lightbox')?.parentElement === document.body)) !== true) {
    fail('the light box is not a child of <body>');
  }
  const img = box(page).locator('img');
  if (!(await img.evaluate((el) => el.classList.contains('pixelated') && getComputedStyle(el).imageRendering === 'pixelated'))) {
    fail('the sprite is not pixelated in the light box');
  }
  const big = await img.boundingBox();
  // The 64 px sprite at the largest whole number that fits the screen: as big
  // as on the card at least, and one step more would not fit.
  if (big.width % 64 !== 0) fail(`the sprite is not scaled by a whole number: ${big.width}px`);
  if (!(big.width >= onCard.width && big.width <= vp.width && big.height <= vp.height && big.width + 64 > Math.min(vp.width, vp.height) - 32)) {
    fail(`the image is not fitted to the screen: ${JSON.stringify(big)}, on the card ${onCard.width}px wide`);
  }
  const f = await focused(page);
  if (!(f?.tag === 'BUTTON' && /lightbox-close/.test(f.cls))) fail(`focus is not on the ✕: ${JSON.stringify(f)}`);
  same(await page.evaluate(() => window.history.length), historyAtStart + 1, 'opening pushes one history entry');
  ok('a tap opens the image full screen, pixelated, fitted, focus on ✕');

  // a tap on the image itself keeps it open
  await img.tap();
  await page.waitForTimeout(200);
  if ((await box(page).count()) !== 1) fail('a tap on the image closed the light box');

  // the verdict keys do nothing while it is open
  for (const key of ['ArrowRight', 'ArrowLeft', 's', 'z', 'n', '?']) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  if ((await box(page).count()) !== 1) fail('a verdict key closed the light box');
  if ((await topCard(page)) !== first) fail('a key judged the card under the light box');
  if ((await page.locator('.sheet, .rv-sheet').count()) !== 0) fail('a key opened a sheet under the light box');

  // backdrop
  await tapBackdrop(page);
  await closed(page, first, 'backdrop tap');
  ok('a tap on the image keeps it open; the keys stand down; the backdrop closes it');

  // Escape
  await opens(page, 'second tap');
  await page.keyboard.press('Escape');
  await closed(page, first, 'Escape');
  if ((await page.locator('.sheet, .rv-sheet').count()) !== 0) fail('Escape did more than close the light box');

  // the ✕
  await opens(page, 'third tap');
  await box(page).getByRole('button', { name: 'Close' }).tap();
  await closed(page, first, '✕');

  // the back button
  await opens(page, 'fourth tap');
  await page.goBack();
  await closed(page, first, 'back button');
  same(page.url(), url, 'the back button left the queue');
  same(await page.evaluate(() => window.history.length), historyAtStart + 1, 'no stray history entries after four closes');
  ok('backdrop, Escape, ✕ and the back button close it on the same card');

  // the keys are back
  await page.keyboard.press('ArrowRight');
  await waitForNext(page, first, 'ArrowRight after the light box');
  const second = await topCard(page);

  // Z does not undo under an open light box
  await opens(page, 'tap on the second card');
  await page.keyboard.press('z');
  await page.waitForTimeout(400);
  if ((await topCard(page)) !== second) fail('Z undid under the light box');
  await page.keyboard.press('Escape');
  await closed(page, second, 'Escape on the second card');

  // a swipe still judges
  const c = await cardCentre(page);
  await drag(page, 'touch', c, -0.5 * c.width, 0, 400);
  await waitForNext(page, second, 'swipe after the light box');
  if ((await box(page).count()) !== 0) fail('the swipe opened the light box');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), { s001: 'accept', s002: 'reject' }, 'single: verdicts');
  ok('a swipe still judges afterwards; Z waits; nothing was judged under the light box');
  await context.close();
}

// --- a mouse swipe that starts on the image does not open it ----------------
{
  const slug = 'lightbox-mouse';
  const { context, page } = await startQueue(browser, base, slug, { touch: false, width: 1280, height: 800 });
  const me = await reviewerId(page, slug);
  const first = await topCard(page);
  const img = await page.locator('.rv-card.is-top .fit-stage img').boundingBox();
  const from = { x: img.x + img.width / 2, y: img.y + img.height / 2 };
  const c = await cardCentre(page);
  await drag(page, 'mouse', from, 0.5 * c.width, 0, 400);
  await waitForNext(page, first, 'mouse swipe from the image');
  await page.waitForTimeout(300);
  if ((await box(page).count()) !== 0) fail('the click that ended a mouse swipe opened the light box');
  // a plain click does open it
  const next = await topCard(page);
  await page.locator('.rv-card.is-top .fit-stage').click();
  await box(page).waitFor({ timeout: 2000 }).catch(() => fail('a click did not open the light box'));
  await page.mouse.click(4, 796);
  await closed(page, next, 'mouse: backdrop click');
  same(await verdictsBy(slug, me), { s001: 'accept' }, 'mouse: verdicts');
  ok('a mouse swipe from the image judges and opens nothing; a click opens it');
  await context.close();
}

// --- a side-by-side pair: a tap opens it, nothing inside picks ---------------
{
  const slug = 'lightbox-pairs';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const first = await topCard(page);
  for (const side of ['A', 'B']) {
    await page.locator(`.rv-card.is-top .pair-side[data-side="${side}"] .fit-stage`).tap();
    await box(page).waitFor({ timeout: 2000 }).catch(() => fail(`pair ${side}: the tap did not open the light box`));
    await box(page).locator('img').tap();
    await page.waitForTimeout(200);
    if ((await box(page).count()) !== 1) fail(`pair ${side}: a tap on the image closed it`);
    // Were the backdrop's click to bubble on to the card, the image box under
    // it would open the light box again on the same tap.
    await tapBackdrop(page);
    await closed(page, first, `pair ${side}: backdrop tap`);
  }
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), {}, 'side-by-side pair: no verdicts');
  ok('side-by-side pair: a tap opens it, taps inside pick nothing, the backdrop closes it');
  await context.close();
}

// --- a stacked pair: the tap on the image still picks ------------------------
{
  const slug = 'lightbox-stacked';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const first = await topCard(page);
  const side = page.locator('.rv-card.is-top .pair-side[data-side="A"] .fit-stage');
  if ((await side.getAttribute('title')) !== null) fail('stacked pair: the image offers to inspect');
  await side.tap();
  await page.waitForTimeout(300);
  if ((await box(page).count()) !== 0) fail('stacked pair: the tap opened the light box');
  await page.locator('.done').waitFor({ timeout: 3000 }).catch(async () => {
    if ((await topCard(page)) === first) fail('stacked pair: the tap on the image did not pick');
  });
  same(await verdictsBy(slug, me), { ip01: 'a' }, 'stacked pair: verdicts');
  ok('stacked pair: a tap on the image picks it, as before');
  await context.close();
}

await browser.close();
ok('gate L1 passed');
