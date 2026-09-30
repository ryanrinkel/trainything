/** Shared bits for the reviewer UI gates (test/ui/*.mjs). */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

/** PLAYWRIGHT_CHROMIUM, else the newest Chromium in Playwright's cache. */
export function chromiumPath() {
  if (process.env.PLAYWRIGHT_CHROMIUM) return process.env.PLAYWRIGHT_CHROMIUM;
  const cache = path.join(homedir(), '.cache', 'ms-playwright');
  const dirs = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort() : [];
  for (const dir of dirs.reverse()) {
    const exe = path.join(cache, dir, 'chrome-linux64', 'chrome');
    if (existsSync(exe)) return exe;
  }
  throw new Error('no Chromium: set PLAYWRIGHT_CHROMIUM, or run `npx playwright-core install chromium`');
}

export function launch() {
  return chromium.launch({ executablePath: chromiumPath() });
}

export function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

export function ok(message) {
  console.log(`ok: ${message}`);
}

/** Wait for the running animations on the elements matching `selector` (the sheet slides in). */
export async function settle(page, selector) {
  await page.evaluate(
    (sel) => Promise.all([...document.querySelectorAll(sel)].flatMap((el) => el.getAnimations().map((a) => a.finished.catch(() => null)))),
    selector,
  );
}

/** Start a queue in a fresh context (a fresh anonymous reviewer). */
export async function startQueue(browser, base, slug, { width = 390, height = 844, touch = true, scheme = 'light', reducedMotion } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: touch,
    colorScheme: scheme,
    ...(reducedMotion ? { reducedMotion } : {}),
  });
  const page = await context.newPage();
  page.on('pageerror', (err) => fail(`${slug}: page error: ${err.message}`));
  await page.goto(`${base}/r/${slug}`);
  await page.getByRole('button', { name: /^(start|continue)$/i }).click();
  await page.locator('.rv-card.is-top').waitFor();
  return { context, page };
}

export function topCard(page) {
  return page.getAttribute('.rv-card.is-top', 'data-card');
}

/** Wait until the top card is no longer `id` (a verdict landed). */
export async function waitForNext(page, id, what) {
  try {
    await page.waitForFunction((old) => document.querySelector('.rv-card.is-top')?.dataset.card !== old, id, { timeout: 3000 });
  } catch {
    fail(`${what}: the card did not move on`);
  }
}

/** This page's reviewer id, from the queue meta its cookie unlocks. */
export async function reviewerId(page, slug) {
  return page.evaluate(async (s) => (await (await fetch(`/api/r/${s}`)).json()).reviewer.id, slug);
}

/** The card's centre. */
export async function cardCentre(page) {
  const box = await page.locator('.rv-card.is-top').boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
}

/**
 * Drag from `from` by (dx, dy) over `ms` in `steps` moves, with a mouse or a
 * finger (touch through the Chrome DevTools Protocol, as a phone sends it).
 */
export async function drag(page, pointer, from, dx, dy, ms, steps = 12) {
  const at = (i) => ({ x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps });
  const pause = ms / steps;
  if (pointer === 'mouse') {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i += 1) {
      const p = at(i);
      await page.mouse.move(p.x, p.y);
      if (pause >= 1) await page.waitForTimeout(pause);
    }
    await page.mouse.up();
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, p) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: p.x, y: p.y, id: 1 }] });
  await touch('touchStart', from);
  for (let i = 1; i <= steps; i += 1) {
    await touch('touchMove', at(i));
    if (pause >= 1) await page.waitForTimeout(pause);
  }
  await touch('touchEnd', at(steps));
  await cdp.detach();
}

/** `trainything results <slug> --format json`, from the daemon the gates run against. */
export async function results(slug) {
  const { execFileSync } = await import('node:child_process');
  // Never the owner's real daemon: the gates only read a throwaway home.
  if (!process.env.TRAINYTHING_HOME || !process.env.TRAINYTHING_URL) fail('set TRAINYTHING_HOME and TRAINYTHING_URL (test/ui/run.sh does)');
  return JSON.parse(execFileSync('node', ['dist/cli.js', 'results', slug, '--format', 'json'], { encoding: 'utf8' }));
}

/** Every judgment one reviewer made in a queue, as { ref: verdict }. */
export async function verdictsBy(slug, reviewer) {
  const r = await results(slug);
  const out = {};
  for (const card of r.cards) {
    const ref = card.ref.replace(/\.[a-z0-9]+$/i, '');
    for (const j of card.judgments) if (j.reviewer === reviewer) out[ref] = j.note ? `${j.verdict}:${j.note}` : j.verdict;
  }
  return out;
}

export function same(actual, expected, what) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) fail(`${what}: got ${a}, wanted ${e}`);
}

/** Type a note into the open note field, as a reviewer would (plan-note gate N1). */
export async function typeNote(page, text) {
  const field = page.locator('#note-field');
  await field.waitFor();
  await field.focus();
  await page.keyboard.type(text);
}

/** The element that has focus: its tag, its classes and its text. */
export function focused(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    return el ? { tag: el.tagName, cls: el.className, text: el.textContent ?? '' } : null;
  });
}

/** Wait until the card `id` is on top again (an undo landed). */
export async function waitForTop(page, id, what) {
  try {
    await page.waitForFunction((want) => document.querySelector('.rv-card.is-top')?.dataset.card === want, id, { timeout: 3000 });
  } catch {
    fail(`${what}: card ${id} is not on top`);
  }
}
