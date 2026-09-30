/**
 * Gate N1 (plan-note §4, §6): the keyboard's key only types.
 *
 * At 390 × 844 with touch, on batch-07's shape (single, on_reject): swipe
 * left, type a note, press Enter -- no judgment is recorded, the text is
 * intact, the card is still docked and focus is on Send; Enter again and the
 * reject lands with its note. From the field Ctrl+Enter sends and Shift+Enter
 * adds a line. On a required queue the same holds after Accept, and Send
 * wears the accept. On an optional queue Enter leaves the sheet open; hiding
 * it shows the note's first words on the button, and the note rides with the
 * next swipe. In select, Enter in the note field does not send the draft.
 */
import {
  cardCentre,
  drag,
  fail,
  focused,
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
} from './harness.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4797';
const browser = await launch();

async function swipeLeft(page) {
  const c = await cardCentre(page);
  await drag(page, 'touch', c, -0.5 * c.width, 0, 400);
  await page.locator('.rv-sheet.gating').waitFor({ timeout: 3000 }).catch(() => fail('swipe left: no note gate'));
  await settle(page, '.rv-sheet, .rv-card');
}

async function docked(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.rv-card.is-top');
    return el !== null && el.style.transform !== '' && el.style.transform !== 'none';
  });
}

// --- on_reject: Enter finishes typing, Enter again sends -------------------
{
  const slug = 'note-why';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const first = await topCard(page);
  await swipeLeft(page);

  same(await page.getAttribute('#note-field', 'enterkeyhint'), 'done', 'on_reject: enterkeyhint');
  const label = await page.locator('.note-label').textContent();
  if (!/^Rejecting/.test(label ?? '')) fail(`on_reject: the label does not name the verdict: "${label}"`);
  const send = page.locator('.rv-sheet .btn-send');
  if (!(await send.getAttribute('class')).includes('btn-send-reject')) fail('on_reject: Send does not wear the reject');

  await typeNote(page, 'hair is the wrong red');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  same(await verdictsBy(slug, me), {}, 'on_reject: Enter recorded a judgment');
  same(await page.inputValue('#note-field'), 'hair is the wrong red', 'on_reject: text after Enter');
  if ((await topCard(page)) !== first) fail('on_reject: Enter moved the card on');
  if (!(await docked(page))) fail('on_reject: the card is not docked after Enter');
  if ((await page.locator('.rv-sheet.gating').count()) !== 1) fail('on_reject: the sheet went away on Enter');
  const f = await focused(page);
  if (f?.tag !== 'BUTTON' || !f.cls.includes('btn-send')) fail(`on_reject: focus is not on Send: ${JSON.stringify(f)}`);

  await page.keyboard.press('Enter');
  await waitForNext(page, first, 'on_reject: Enter on Send');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), { s001: 'reject:hair is the wrong red' }, 'on_reject: Enter on Send');

  // Shift+Enter is a newline, Ctrl+Enter sends from the field.
  const second = await topCard(page);
  await swipeLeft(page);
  await typeNote(page, 'one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('two');
  same(await page.inputValue('#note-field'), 'one\ntwo', 'Shift+Enter: newline');
  await page.keyboard.press('Control+Enter');
  await waitForNext(page, second, 'Ctrl+Enter');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), { s001: 'reject:hair is the wrong red', s002: 'reject:one\ntwo' }, 'Ctrl+Enter sends');
  await context.close();
}

// --- required: the same after Accept, and Send wears the accept -------------
{
  const slug = 'note-req';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const first = await topCard(page);
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.locator('.rv-sheet.gating').waitFor();
  const label = await page.locator('.note-label').textContent();
  if (!/^Accepting · add a note \(required\)/.test(label ?? '')) fail(`required: label "${label}"`);
  if (!(await page.locator('.rv-sheet .btn-send').getAttribute('class')).includes('btn-send-accept')) fail('required: Send does not wear the accept');
  await typeNote(page, 'on model');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  same(await verdictsBy(slug, me), {}, 'required: Enter recorded a judgment');
  if ((await topCard(page)) !== first) fail('required: Enter moved the card on');
  const f = await focused(page);
  if (f?.tag !== 'BUTTON' || !f.cls.includes('btn-send')) fail(`required: focus is not on Send: ${JSON.stringify(f)}`);
  await page.keyboard.press('Enter');
  await waitForNext(page, first, 'required: Enter on Send');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), { s001: 'accept:on model' }, 'required: Enter on Send');
  await context.close();
}

// --- optional: Enter keeps the sheet; a hidden note shows and rides along --
{
  const slug = 'note-opt';
  const { context, page } = await startQueue(browser, base, slug, { touch: true });
  const me = await reviewerId(page, slug);
  const first = await topCard(page);
  await page.getByRole('button', { name: 'Add a note' }).click();
  await typeNote(page, 'wrong red');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  if ((await page.locator('.rv-sheet').count()) !== 1) fail('optional: Enter closed the sheet');
  same(await page.inputValue('#note-field'), 'wrong red', 'optional: text after Enter');
  same(await verdictsBy(slug, me), {}, 'optional: Enter recorded a judgment');
  const f = await focused(page);
  if (f?.tag !== 'BUTTON' || f.text !== 'Hide') fail(`optional: focus is not on Hide: ${JSON.stringify(f)}`);
  await page.getByRole('button', { name: 'Hide' }).click();
  const shown = await page.locator('.rv-addnote').textContent();
  if (!shown?.includes('wrong red')) fail(`optional: the hidden note is not on the button: "${shown}"`);
  const c = await cardCentre(page);
  await drag(page, 'touch', c, 0.5 * c.width, 0, 400);
  await waitForNext(page, first, 'optional: swipe right');
  await page.waitForTimeout(300);
  same(await verdictsBy(slug, me), { s001: 'accept:wrong red' }, 'optional: the note rode along');
  await context.close();
}

// --- select: Enter in the note field does not send the draft ---------------
{
  const slug = 'note-select';
  const { context, page } = await startQueue(browser, base, slug, { touch: false });
  const me = await reviewerId(page, slug);
  await page.locator('.rv-card.is-top [data-option="joke"]').click();
  await page.getByRole('button', { name: 'Add a note' }).click();
  await typeNote(page, 'half a joke');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  same(await verdictsBy(slug, me), {}, 'select: Enter in the note sent the draft');
  // the desktop keycap on Send's chord is a gated-sheet thing; here Hide has focus
  const f = await focused(page);
  if (f?.text !== 'Hide') fail(`select: focus is not on Hide: ${JSON.stringify(f)}`);
  await context.close();
}

// --- desktop: Send shows its chord -----------------------------------------
{
  const { context, page } = await startQueue(browser, base, 'note-why', { touch: false });
  await page.keyboard.press('ArrowLeft');
  await page.locator('.rv-sheet.gating').waitFor();
  const cap = page.locator('.rv-sheet .btn-send .rv-keycap');
  if (!(await cap.isVisible())) fail('desktop: no keycap on Send');
  const word = await cap.textContent();
  if (!/Enter/.test(word ?? '')) fail(`desktop: keycap "${word}"`);
  await context.close();
}

await browser.close();
ok('gate N1: Enter only types (on_reject, required, optional, select); Shift+Enter, Ctrl+Enter; Send wears the verdict');
