/**
 * Gate T0: the website's demo queue runs in the browser, with no server.
 *
 * Against the built `site/public/try/`, served statically, at 390 x 844 with
 * touch: five cards; a swipe right accepts and a swipe left rejects; the text
 * card is accepted by its button; a tap on a sprite opens the light box; a
 * verdict on card four is undone and the card comes back; a note is typed and
 * rides with its reject; the survey card shows its own prompt. Done then shows
 * exactly five JSONL lines, equal to what `labelsJsonl` gives for those
 * verdicts and that note, and no stat (a static host has no tally). Taking the
 * survey card back from Done and answering the other way changes its line.
 * The page's title and preview image are the demo's own and it is not
 * `noindex`. The bundle scan passes, and fails on a planted token.
 */
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cardCentre, drag, fail, launch, ok, same, topCard, typeNote, waitForNext, waitForTop } from './harness.mjs';
import { PUBLIC, serve } from './static.mjs';
import { expectedLines } from './try-deck.mjs';

const site = await serve();
const browser = await launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
const page = await context.newPage();
page.on('pageerror', (err) => fail(`page error: ${err.message}`));

await page.goto(`${site.base}/try/`);

// --- the page is the demo's own, not the reviewer's ---------------------------
if (!/TrainyThing queue/.test(await page.title())) fail(`the title is not the demo's: "${await page.title()}"`);
if (!/\/media\/og\.jpg$/.test((await page.getAttribute('meta[property="og:image"]', 'content')) ?? '')) fail('og:image is not the site image');
if ((await page.locator('meta[name="robots"]').count()) !== 0) fail('the demo page carries a robots tag');
ok('the demo page has its own title and preview image, and no noindex');

await page.getByRole('button', { name: /^start$/i }).click();
await page.locator('.rv-card.is-top').waitFor();
const counter = async () => (await page.locator('.rv-count, .rv-progress-count, header').first().textContent()) ?? '';
if (!/5/.test(await counter())) fail(`the header does not count five cards: "${await counter()}"`);

async function swipe(direction, what) {
  const id = await topCard(page);
  const c = await cardCentre(page);
  await drag(page, 'touch', c, direction * 0.5 * c.width, 0, 400);
  await waitForNext(page, id, what);
  return id;
}

// 1: swipe right accepts. 2: swipe left rejects.
same(await swipe(+1, 'swipe right'), 'mira-01', 'the first card');
same(await swipe(-1, 'swipe left'), 'mira-02', 'the second card');

// 3: the text card, by its button.
same(await topCard(page), 'blurb-03', 'the third card');
if (!/AquaPure/.test((await page.locator('.rv-card.is-top .text-body').textContent()) ?? '')) fail('the third card is not the text card');
await page.getByRole('button', { name: 'Accept', exact: true }).click();
await waitForNext(page, 'blurb-03', 'Accept on the text card');

// 4: a tap opens the light box; a verdict is undone; a note rides with the reject.
same(await topCard(page), 'mira-04', 'the fourth card');
await page.locator('.rv-card.is-top .fit-stage').first().tap();
await page.locator('.lightbox').waitFor({ timeout: 2000 }).catch(() => fail('a tap on the sprite did not open the light box'));
await page.keyboard.press('Escape');
await page.locator('.lightbox').waitFor({ state: 'detached', timeout: 2000 }).catch(() => fail('the light box did not close'));
await page.waitForTimeout(200);

await page.getByRole('button', { name: 'Accept', exact: true }).click();
await waitForNext(page, 'mira-04', 'Accept on the fourth card');
await page.locator('.rv-below .rv-undo').getByRole('button', { name: /undo/i }).click();
await waitForTop(page, 'mira-04', 'undo on the fourth card');

await page.locator('.rv-addnote').click();
await typeNote(page, 'hair is orange');
await page.getByRole('button', { name: 'Reject', exact: true }).click();
await waitForNext(page, 'mira-04', 'Reject with a note');
ok('swipe right, swipe left, the text card, the light box, undo and a note');

// 5: the survey card asks its own question.
same(await topCard(page), 'survey-1', 'the fifth card');
const prompt = (await page.locator('#rv-prompt').textContent()) ?? '';
if (!/True for you\?/.test(prompt)) fail(`the survey card does not show its own prompt: "${prompt}"`);
await page.getByRole('button', { name: 'Accept', exact: true }).click();
await page.locator('.done').waitFor({ timeout: 3000 }).catch(() => fail('no Done screen after the fifth card'));

// --- Done: the agent's readback, by the real labelsJsonl ------------------------
const verdicts = {
  'mira-01.png': 'accept',
  'mira-02.png': 'reject',
  'blurb-03.txt': 'accept',
  'mira-04.png': ['reject', 'hair is orange'],
  'survey-1': 'accept',
};
const shown = () => page.locator('.try-jsonl code').allTextContents();
same(await shown(), expectedLines(verdicts), 'the JSONL on Done');
await page.waitForTimeout(2300);
if ((await page.locator('.try-stat').count()) !== 0) fail('a stat is shown with no tally behind it');
if (!/npx trainything/.test((await page.locator('.try-cmd').textContent()) ?? '')) fail('Done does not show the install command');
ok('Done shows five lines equal to labelsJsonl, the install command, and no stat');

// --- the survey card, taken back from Done and answered the other way -----------
await page.locator('.done .rv-undo').getByRole('button', { name: /undo/i }).click();
await waitForTop(page, 'survey-1', 'undo from Done');
await page.getByRole('button', { name: 'Reject', exact: true }).click();
await page.locator('.done').waitFor({ timeout: 3000 }).catch(() => fail('no Done screen after the second answer'));
same(await shown(), expectedLines({ ...verdicts, 'survey-1': 'reject' }), 'the JSONL after the answer changed');

// --- a reload keeps the session; Start again clears it ---------------------------
await page.reload();
await page.getByRole('button', { name: /^continue$/i }).click();
await page.locator('.done').waitFor({ timeout: 3000 }).catch(() => fail('a reload lost the finished deck'));
await page.getByRole('button', { name: 'Start again' }).click();
await page.getByRole('button', { name: /^start$/i }).waitFor({ timeout: 3000 }).catch(() => fail('Start again did not go back to the start'));
ok('the changed answer shows; a reload keeps the deck; Start again clears it');

await browser.close();
await site.close();

// --- the bundle scan ------------------------------------------------------------
const scan = () => {
  try {
    execFileSync('bash', ['site/scan.sh'], { stdio: 'pipe' });
    return 0;
  } catch (err) {
    return err.status ?? 1;
  }
};
if (scan() !== 0) fail('the bundle scan found something in site/public/');
const planted = path.join(PUBLIC, 'try', 'planted.txt');
writeFileSync(planted, 'Authorization: Bearer x\n');
try {
  if (scan() === 0) fail('the bundle scan passed a planted token');
} finally {
  rmSync(planted);
}
ok('gate T0: the demo deck runs with no server; the bundle scan is clean and catches a plant');
