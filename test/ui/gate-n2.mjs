/**
 * Gate N2 (plan-note §5, §6): the way back.
 *
 * Thirty seconds after a swipe, Undo in the row under the card takes it back
 * and the same card is on top with no judgment behind it. Three verdicts then
 * three undos leave no judgments and the first card on top, and the control
 * names the verdict before after each one. A reject with a note, undone,
 * comes back docked with the note in the sheet; editing it and pressing Send
 * records the edited note once. An optional note comes back with the card at
 * rest and the sheet open. Undo from the Done screen brings the last card
 * back. A closed queue answers "Can't undo that one" and changes nothing.
 */
import { execFileSync } from 'node:child_process';
import {
  cardCentre,
  drag,
  fail,
  launch,
  ok,
  reviewerId,
  same,
  settle,
  startQueue,
  topCard,
  typeNote,
  verdictsBy,
  waitForNext,
  waitForTop,
} from './harness.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4797';
const browser = await launch();

const control = (page) => page.locator('.rv-below .rv-undo');
const undoButton = (page) => control(page).getByRole('button', { name: /undo/i });
async function word(page) {
  return (await control(page).locator('.rv-undo-word').textContent()) ?? '';
}

// --- no clock; back, back, back ---------------------------------------------
{
  const slug = 'back';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const ids = [await topCard(page)];

  const c = await cardCentre(page);
  await drag(page, 'touch', c, 0.5 * c.width, 0, 400);
  await waitForNext(page, ids[0], 'first swipe');
  same(await word(page), 'Accepted', 'the row names the verdict');
  await page.waitForTimeout(30_000);
  if (!(await undoButton(page).isVisible())) fail('thirty seconds on, the undo is gone');
  await undoButton(page).click();
  await waitForTop(page, ids[0], 'undo after thirty seconds');
  await page.waitForTimeout(200);
  same(await verdictsBy(slug, me), {}, 'undo after thirty seconds: verdicts');

  // three verdicts, three undos
  await page.getByRole('button', { name: 'Accept' }).click();
  await waitForNext(page, ids[0], 'verdict 1');
  ids.push(await topCard(page));
  await page.getByRole('button', { name: 'Skip' }).click();
  await waitForNext(page, ids[1], 'verdict 2');
  ids.push(await topCard(page));
  await page.getByRole('button', { name: 'Accept' }).click();
  await waitForNext(page, ids[2], 'verdict 3');
  await page.waitForTimeout(300);
  same(Object.keys(await verdictsBy(slug, me)).length, 3, 'three verdicts recorded');

  same(await word(page), 'Accepted', 'before undo 1');
  await undoButton(page).click();
  await waitForTop(page, ids[2], 'undo 1');
  same(await word(page), 'Skipped', 'after undo 1, the control names the one before');
  await undoButton(page).click();
  await waitForTop(page, ids[1], 'undo 2');
  same(await word(page), 'Accepted', 'after undo 2');
  await undoButton(page).click();
  await waitForTop(page, ids[0], 'undo 3');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), {}, 'three undos: verdicts');
  if ((await undoButton(page).count()) !== 0) fail('nothing left to undo, but the control still offers it');

  // a reject with a note comes back docked, note and all
  const first = ids[0];
  await drag(page, 'touch', await cardCentre(page), -0.5 * c.width, 0, 400);
  await page.locator('.rv-sheet.gating').waitFor();
  await typeNote(page, 'hair is the wrong red');
  await page.locator('.rv-sheet .btn-send').click();
  await waitForNext(page, first, 'reject with a note');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), { s001: 'reject:hair is the wrong red' }, 'reject with a note');
  same(await word(page), 'Rejected', 'the row names the reject');
  await undoButton(page).click();
  await waitForTop(page, first, 'undo the reject');
  await page.locator('.rv-sheet.gating').waitFor({ timeout: 3000 }).catch(() => fail('undo the reject: the sheet did not come back'));
  await settle(page, '.rv-card, .rv-sheet');
  same(await page.inputValue('#note-field'), 'hair is the wrong red', 'undo the reject: the note is refilled');
  const label = await page.locator('.note-label').textContent();
  if (!/^Rejecting/.test(label ?? '')) fail(`undo the reject: label "${label}"`);
  const transform = await page.evaluate(() => document.querySelector('.rv-card.is-top')?.style.transform ?? '');
  if (!/translate\(-/.test(transform)) fail(`undo the reject: the card is not docked left: "${transform}"`);
  same(await verdictsBy(slug, me), {}, 'undo the reject: verdicts');
  await page.fill('#note-field', 'hair is the wrong red, and the boots');
  await page.locator('.rv-sheet .btn-send').click();
  await waitForNext(page, first, 'send the edited note');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), { s001: 'reject:hair is the wrong red, and the boots' }, 'the edited note, once');
  await context.close();
}

// --- an optional note comes back at rest with the sheet open ---------------
{
  const slug = 'back-opt';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const first = await topCard(page);
  await page.getByRole('button', { name: 'Add a note' }).click();
  await typeNote(page, 'boots');
  await page.getByRole('button', { name: 'Accept' }).click();
  await waitForNext(page, first, 'optional note');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), { s001: 'accept:boots' }, 'optional note rode along');
  await undoButton(page).click();
  await waitForTop(page, first, 'undo the optional note');
  await page.locator('.rv-sheet').waitFor();
  if ((await page.locator('.rv-sheet.gating').count()) !== 0) fail('optional undo: the sheet is gating');
  same(await page.inputValue('#note-field'), 'boots', 'optional undo: the note');
  await settle(page, '.rv-card');
  const transform = await page.evaluate(() => document.querySelector('.rv-card.is-top')?.style.transform ?? '');
  if (transform !== '' && transform !== 'none') fail(`optional undo: the card is not at rest: "${transform}"`);
  same(await verdictsBy(slug, me), {}, 'optional undo: verdicts');
  await context.close();
}

// --- from the Done screen, by the control -----------------------------------
{
  const { context, page } = await startQueue(browser, base, 'tpairs', { touch: true });
  const who = await reviewerId(page, 'tpairs');
  const last = await topCard(page);
  await page.getByRole('button', { name: 'A', exact: true }).click();
  await page.locator('.done').waitFor();
  await page.locator('.done .rv-undo').getByRole('button', { name: /undo/i }).click();
  await waitForTop(page, last, 'undo from Done');
  same(await verdictsBy('tpairs', who), {}, 'undo from Done: verdicts');
  await context.close();
}

// --- a closed queue says no and changes nothing -----------------------------
{
  const slug = 'shut';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const first = await topCard(page);
  await page.getByRole('button', { name: 'Accept' }).click();
  await waitForNext(page, first, 'shut: accept');
  await page.waitForTimeout(300);
  execFileSync('node', ['dist/cli.js', 'close', slug], { encoding: 'utf8' });
  await undoButton(page).click();
  await page.getByText('Can’t undo that one').waitFor({ timeout: 3000 }).catch(() => fail('closed: no "Can’t undo that one"'));
  if ((await topCard(page)) === first) fail('closed: the card came back');
  same(await verdictsBy(slug, me), { s001: 'accept' }, 'closed: verdicts');
  await page.waitForTimeout(2300);
  if ((await control(page).count()) === 1 && (await control(page).textContent()) !== '') fail('closed: the message did not clear');
  await context.close();
}

await browser.close();
ok('gate N2: no clock, back three steps, the reject back docked with its note, optional note back open, from Done, closed says no');
