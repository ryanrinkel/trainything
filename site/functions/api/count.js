// GET /api/count — {total, cloud} for gate G. Needs "Authorization: Bearer <COUNT_TOKEN>" (a Pages secret).
export async function onRequestGet({ request, env }) {
  const auth = request.headers.get('authorization') || '';
  if (!env.COUNT_TOKEN || auth !== `Bearer ${env.COUNT_TOKEN}`) return new Response('Unauthorized', { status: 401 });
  let total = 0, cloud = 0, cursor;
  do {
    const page = await env.WAITLIST.list({ prefix: 'email:', cursor, limit: 1000 });
    for (const k of page.keys) { total += 1; if (k.metadata && k.metadata.cloud) cloud += 1; }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return Response.json({ total, cloud, as_of: new Date().toISOString() });
}
