/**
 * Gate T1: the demo's tally, under `wrangler pages dev` with a local D1.
 *
 *   node test/ui/gate-t1.mjs        # needs `pnpm build:try` first; fetches wrangler through npx
 *
 * A vote answers with the totals, and 30 at once count exactly 30. A wrong
 * answer, an unknown card, a body that is not JSON, a foreign Origin and a GET
 * are each refused and write nothing. In the browser, the first visitor reads
 * "100% of 1 vote"; with the tally seeded the stat is a percentage of "votes".
 * Taking the survey card back from Done and answering the other way changes
 * the JSONL and not the tally. When the vote never answers, Done still shows
 * within two seconds, with no stat. The waitlist still takes an email.
 *
 * Not part of `pnpm test:ui`: it needs wrangler, which the repo does not depend on.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail, launch, ok, same } from './harness.mjs';

const SITE = fileURLToPath(new URL('../../site/', import.meta.url));
const state = mkdtempSync(path.join(tmpdir(), 'trainything-t1-'));
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;

const wrangler = (args) => execFileSync('npx', ['-y', 'wrangler', ...args], { cwd: SITE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const sql = (command) =>
  JSON.parse(wrangler(['d1', 'execute', 'trainything-try', '--local', '--persist-to', state, '--json', '--command', command]))[0].results;
const tally = () => Object.fromEntries(sql('SELECT answer, n FROM tally ORDER BY answer').map((r) => [r.answer, r.n]));

wrangler(['d1', 'execute', 'trainything-try', '--local', '--persist-to', state, '--file', 'schema.sql']);
// Bindings by flag: `pages dev` does not take them from wrangler.toml here.
// `d1 execute` does, so the flag names the same database id it wrote to.
const d1 = /database_id = "([^"]+)"/.exec(readFileSync(path.join(SITE, 'wrangler.toml'), 'utf8'))?.[1];
if (!d1) fail('no D1 database_id in site/wrangler.toml');
const dev = spawn(
  'npx',
  ['-y', 'wrangler', 'pages', 'dev', 'public', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state, '--d1', `TRY=${d1}`, '--kv', 'WAITLIST'],
  { cwd: SITE, stdio: 'ignore', detached: true },
);
const stop = () => {
  try {
    process.kill(-dev.pid);
  } catch {
    // already gone
  }
  rmSync(state, { recursive: true, force: true });
};
process.on('exit', stop);

for (let i = 0; ; i += 1) {
  try {
    if ((await fetch(`${base}/try/`)).ok) break;
  } catch {
    // not up yet
  }
  if (i > 120) fail('wrangler pages dev did not start');
  await new Promise((r) => setTimeout(r, 500));
}

const post = (body, headers = {}) =>
  fetch(`${base}/api/try/vote`, {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

// --- the endpoint ---------------------------------------------------------------
{
  const first = await post({ card: 'survey-1', answer: 'accept' });
  same(first.status, 200, 'a vote');
  same(await first.json(), { accept: 1, reject: 0 }, 'the totals a vote answers with');

  const many = await Promise.all(Array.from({ length: 30 }, () => post({ card: 'survey-1', answer: 'reject' })));
  if (many.some((r) => r.status !== 200)) fail('one of 30 parallel votes failed');
  same(tally(), { accept: 1, reject: 30 }, '30 parallel votes');

  same((await post({ card: 'survey-1', answer: 'maybe' })).status, 400, 'answer "maybe"');
  same((await post({ card: 'other', answer: 'accept' })).status, 400, 'an unknown card');
  same((await post('not json')).status, 400, 'a body that is not JSON');
  same((await post({ card: 'survey-1', answer: 'accept', note: 'x'.repeat(500) })).status, 400, 'an oversized body');
  same((await post({ card: 'survey-1', answer: 'accept' }, { origin: 'https://example.com' })).status, 403, 'a foreign Origin');
  same((await fetch(`${base}/api/try/vote`)).status, 405, 'a GET');
  same(tally(), { accept: 1, reject: 30 }, 'the refused requests wrote nothing');
  ok('a vote returns totals; 30 parallel votes count 30; bad requests are refused and write nothing');
}

// --- the stat in the browser -------------------------------------------------------
const browser = await launch();

/** Judge the card on top with a key, and wait for the one after it (or Done) to be there. */
async function key(page, id, name) {
  await page.locator(`.rv-card.is-top[data-card="${id}"]`).waitFor();
  await page.waitForTimeout(250);
  await page.keyboard.press(name);
  await page.waitForFunction(
    (old) => {
      const top = document.querySelector('.rv-card.is-top');
      return document.querySelector('.done') !== null || (top !== null && top.dataset.card !== old);
    },
    id,
  );
}

async function finish(page, last) {
  await page.goto(`${base}/try/`);
  await page.getByRole('button', { name: /^start$/i }).click();
  await key(page, 'mira-01', 'ArrowRight');
  await key(page, 'mira-02', 'ArrowLeft');
  await key(page, 'blurb-03', 'ArrowRight');
  await key(page, 'mira-04', 'ArrowLeft');
  await key(page, 'survey-1', last);
  await page.locator('.done').waitFor();
}

async function visitor() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.on('pageerror', (err) => fail(`page error: ${err.message}`));
  return { context, page };
}

{
  sql('DELETE FROM tally');
  const { context, page } = await visitor();
  await finish(page, 'ArrowRight');
  const stat = page.locator('.try-stat');
  await stat.waitFor({ timeout: 3000 }).catch(() => fail('no stat on an empty tally'));
  if (!/^100% of 1 vote said the same/.test((await stat.textContent()) ?? '')) fail(`the first vote reads: "${await stat.textContent()}"`);

  // Take the survey card back and answer the other way: the line changes, the tally does not.
  await page.locator('.done .rv-undo').getByRole('button', { name: /undo/i }).click();
  await key(page, 'survey-1', 'ArrowLeft');
  await page.locator('.done').waitFor();
  const last = (await page.locator('.try-jsonl code').allTextContents()).at(-1) ?? '';
  if (!/"verdict":"reject"/.test(last)) fail(`the JSONL did not follow the changed answer: ${last}`);
  await page.waitForTimeout(500);
  same(tally(), { accept: 1 }, 'the tally after a changed answer');
  await context.close();
  ok('the first visitor reads "100% of 1 vote"; a changed answer shows in the JSONL and is not counted twice');
}

{
  sql("DELETE FROM tally; INSERT INTO tally (card, answer, n) VALUES ('survey-1', 'accept', 280), ('survey-1', 'reject', 131)");
  const { context, page } = await visitor();
  await finish(page, 'ArrowRight');
  const stat = page.locator('.try-stat');
  await stat.waitFor({ timeout: 3000 }).catch(() => fail('no stat on a seeded tally'));
  same(await stat.textContent(), '68% of 412 votes said the same. You’re in good company.', 'the majority line');
  await context.close();

  const minority = await visitor();
  await finish(minority.page, 'ArrowLeft');
  await minority.page.locator('.try-stat').waitFor({ timeout: 3000 });
  same(await minority.page.locator('.try-stat').textContent(), '32% of 413 votes said the same. You’re one of the few.', 'the minority line');
  await minority.context.close();
  ok('a seeded tally shows a percentage of "votes", one line for each side');
}

{
  // The function never answers: Done is there at once, and no stat ever shows.
  const { context, page } = await visitor();
  await page.route('**/api/try/vote', () => {});
  const before = Date.now();
  await finish(page, 'ArrowRight');
  await page.locator('.try-cmd').waitFor({ timeout: 2000 }).catch(() => fail('Done did not show without the tally'));
  if (Date.now() - before > 6000) fail('the demo waited on the tally');
  await page.waitForTimeout(2500);
  if ((await page.locator('.try-stat').count()) !== 0) fail('a stat appeared with no answer behind it');
  await context.close();
  ok('with the tally silent, Done shows at once and the stat is left out');
}

await browser.close();

// --- the waitlist is untouched ----------------------------------------------------
{
  const response = await fetch(`${base}/api/waitlist`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ email: 'gate-t1@example.com', cloud: true, website: '' }),
  });
  same(response.status, 200, 'the waitlist');
  same((await response.json()).ok, true, 'the waitlist answer');
}
ok('gate T1: the tally counts, refuses, degrades; the waitlist still takes an email');
process.exit(0);
