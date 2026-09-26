/**
 * Gate U2 (plan-queue-ui §6.1): over a throttled connection (Chromium's "Fast
 * 4G"), the next card is fully drawn by the time the previous one has
 * finished leaving -- twelve cards in a row, at a brisk reviewer's pace, on a
 * coverage-order queue, where `upcoming` is only a hint. And the card on
 * screen is never swapped under the reviewer: `prefer` makes the server serve
 * the card already drawn.
 */
import { fail, launch, ok, startQueue, topCard } from './harness.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4797';
const PACE_MS = 700;
const browser = await launch();
const { context, page } = await startQueue(browser, base, 'cover', { touch: true });

const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');
// DevTools' "Fast 4G" preset
await cdp.send('Network.emulateNetworkConditions', {
  offline: false,
  latency: 165,
  downloadThroughput: (9 * 1024 * 1024) / 8,
  uploadThroughput: (1.5 * 1024 * 1024) / 8,
});

// Let the first card's `upcoming` arrive, as it would while the reviewer reads.
await page.waitForTimeout(PACE_MS);

const seen = new Set();
for (let i = 0; i < 12; i += 1) {
  const id = await topCard(page);
  if (id === null) fail(`card ${i + 1}: nothing on the stack`);
  seen.add(id);
  await page.keyboard.press(i % 2 === 0 ? 'ArrowRight' : 'ArrowLeft');
  if (i === 11) break;
  // the moment the leaving card is gone
  await page.waitForFunction(() => document.querySelector('.rv-card.is-leaving') === null, null, { timeout: 2000 });
  const drawn = await page.evaluate(() => {
    const img = document.querySelector('.rv-card.is-top img');
    return img !== null && img.complete && img.naturalWidth > 0;
  });
  if (!drawn) fail(`card ${i + 2}: not drawn when card ${i + 1} finished leaving`);
  const shown = await topCard(page);
  await page.waitForTimeout(PACE_MS);
  const still = await topCard(page);
  if (still !== shown) fail(`card ${i + 2}: swapped under the reviewer (${shown} -> ${still})`);
}
if (seen.size !== 12) fail(`saw ${seen.size} distinct cards, wanted 12`);
await page.waitForFunction(() => document.querySelector('.done') !== null, null, { timeout: 5000 });
await context.close();
await browser.close();
ok('gate U2: twelve cards over Fast 4G, each drawn before it was uncovered, none swapped');
