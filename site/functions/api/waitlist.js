// POST /api/waitlist — one row per email in KV: key "email:<addr>", value {ts, cloud, updated}, metadata {cloud}.
// Honeypot field "website"; 10 tries per IP per hour. Accepts JSON (the page's fetch) or a plain form post (no JS).
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

export async function onRequestPost({ request, env }) {
  const ct = request.headers.get('content-type') || '';
  const wantsJson = ct.includes('application/json') || (request.headers.get('accept') || '').includes('application/json');
  const reply = (status, message) => wantsJson
    ? Response.json({ ok: status < 400, message }, { status })
    : new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

  let email = '', cloud = false, trap = '';
  try {
    if (ct.includes('application/json')) {
      const b = await request.json();
      email = String(b.email || ''); cloud = b.cloud === true || b.cloud === 'on'; trap = String(b.website || '');
    } else {
      const f = await request.formData();
      email = String(f.get('email') || ''); cloud = f.get('cloud') === 'on'; trap = String(f.get('website') || '');
    }
  } catch { return reply(400, 'That did not look like a form.'); }

  if (trap) return reply(200, 'Thanks for your feedback.'); // a bot filled the hidden field: say thanks, store nothing
  email = email.trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return reply(400, 'That email does not look right.');

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const hour = new Date().toISOString().slice(0, 13);
  const rlKey = `rl:${ip}:${hour}`;
  const tries = Number((await env.WAITLIST.get(rlKey)) || '0');
  if (tries >= 10) return reply(429, 'Too many tries. Later, please.');
  await env.WAITLIST.put(rlKey, String(tries + 1), { expirationTtl: 3600 });

  const key = `email:${email}`;
  const prev = await env.WAITLIST.get(key, 'json');
  const now = new Date().toISOString();
  const row = { ts: prev?.ts || now, cloud: Boolean(prev?.cloud) || cloud, updated: now };
  await env.WAITLIST.put(key, JSON.stringify(row), { metadata: { cloud: row.cloud } });
  return reply(200, 'Thanks for your feedback.');
}

export function onRequest({ request }) {
  return new Response('POST only', { status: 405, headers: { allow: 'POST' } });
}
