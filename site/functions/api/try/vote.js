// POST /api/try/vote — one anonymous vote on the demo's survey card, answered with both totals.
// Body: {"card": "survey-1", "answer": "accept" | "reject"}. Nothing else is accepted or stored:
// no free text, no IP address, no cookie. There is no GET; totals go only to someone who just voted.
const CARD = 'survey-1';
const ANSWERS = ['accept', 'reject'];

const reply = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function onRequestPost({ request, env }) {
  // Only the site's own pages may vote: another website cannot cast votes through its visitors' browsers.
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply(403, { error: 'forbidden' });

  let body;
  try {
    const text = await request.text();
    if (text.length > 200) return reply(400, { error: 'bad request' });
    body = JSON.parse(text);
  } catch {
    return reply(400, { error: 'bad request' });
  }
  if (body === null || typeof body !== 'object' || body.card !== CARD || !ANSWERS.includes(body.answer)) {
    return reply(400, { error: 'bad request' });
  }

  // One atomic write, and the totals in the same round trip.
  const [, totals] = await env.TRY.batch([
    env.TRY.prepare(
      'INSERT INTO tally (card, answer, n) VALUES (?1, ?2, 1) ON CONFLICT (card, answer) DO UPDATE SET n = n + 1',
    ).bind(CARD, body.answer),
    env.TRY.prepare('SELECT answer, n FROM tally WHERE card = ?1').bind(CARD),
  ]);
  const out = { accept: 0, reject: 0 };
  for (const row of totals.results) if (ANSWERS.includes(row.answer)) out[row.answer] = row.n;
  return reply(200, out);
}

export function onRequest() {
  return new Response('POST only', { status: 405, headers: { allow: 'POST' } });
}
