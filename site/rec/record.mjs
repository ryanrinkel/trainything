// Record the reviewer's phone for the site's loop (PLAN-SITE §5.2), re-cut
// for the card UI (PLAN-QUEUE-UI U5): real touch swipes, one docked reject
// with a typed reason, the stack moving up.
// usage: node record.mjs <reviewer-url> <out-dir>
import { chromium } from 'playwright-core';
import { chromiumPath } from '../../test/ui/harness.mjs';
import fs from 'node:fs';
import path from 'node:path';

const [url, outDir] = process.argv.slice(2);
const exe = chromiumPath();
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ executablePath: exe, headless: true });
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  colorScheme: 'light', recordVideo: { dir: outDir, size: { width: 390, height: 844 } },
});
const page = await ctx.newPage();
const t0 = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(2), ...a);
const cdp = await ctx.newCDPSession(page);

async function swipe(dir) {
  const box = await page.locator('.rv-card.is-top').boundingBox();
  const x0 = box.x + box.width / 2 + (dir > 0 ? -20 : 20), y0 = box.y + box.height * 0.62;
  const steps = 16, dx = dir * box.width * 0.62;
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
  await touch('touchStart', x0, y0);
  for (let i = 1; i <= steps; i++) {
    const k = i / steps, ease = k * k * (3 - 2 * k);
    await touch('touchMove', x0 + dx * ease, y0 - 18 * Math.sin(Math.PI * k));
    await sleep(22);
  }
  await touch('touchEnd', 0, 0);
}

await page.goto(url, { waitUntil: 'networkidle' });
log('landing');
await sleep(600);
await page.getByRole('button', { name: /^(start|continue)$/i }).click();
await page.locator('.rv-card.is-top img').waitFor();
log('review screen');
await sleep(1500); // the first-card nudge plays

const plan = ['accept', 'accept', 'reject:hair drifted to orange', 'accept', 'accept', 'accept', 'reject:scarf missing', 'accept', 'accept'];
for (const step of plan) {
  if (step === 'accept') {
    await swipe(1); log('accept');
    await sleep(650);
  } else {
    const why = step.split(':')[1];
    await swipe(-1); log('reject, docked');
    const field = page.locator('#note-field');
    await field.waitFor({ state: 'visible', timeout: 5000 });
    await sleep(300);
    await field.pressSequentially(why, { delay: 45 });
    await sleep(250);
    await page.getByRole('button', { name: 'Send' }).click(); log('note sent:', why);
    await sleep(700);
  }
}
await sleep(600);
const video = page.video();
await ctx.close();
const dst = path.join(outDir, 'raw.webm');
fs.renameSync(await video.path(), dst);
log('video', dst, fs.statSync(dst).size, 'bytes');
await browser.close();
