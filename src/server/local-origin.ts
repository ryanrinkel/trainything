/**
 * "Did this request come from a browser on this machine, talking to this
 * daemon?" — the question the owner dashboard's cookie auth rests on
 * (plan §12 "Auth — the part with weight", design §11.4).
 *
 * Three independent checks, all of which must pass:
 *
 *  1. the remote address is loopback — the tunnel's own connection is not,
 *     because cloudflared dials in from somewhere else;
 *  2. no proxy-added headers are present — a tunnel that *did* land on
 *     loopback still announces itself with `X-Forwarded-*` / `CF-*`;
 *  3. the `Host` is loopback — this is the DNS-rebinding defence. A page
 *     served from `evil.example:4747`, whose name resolves to 127.0.0.1,
 *     arrives with a loopback remote address and no forwarded headers, and
 *     only the Host gives it away.
 *
 * Everything here is pure: a header lookup and a string compare. The remote
 * address arrives through `AppDeps.remoteAddress`, which server/main.ts wires
 * to the node adapter's conninfo helper, so `createApp` stays testable.
 */
import type { Context } from 'hono';
import { headerValue, type HeaderSource } from './cookies.js';
import type { AppDeps } from './deps.js';

/**
 * Headers a reverse proxy or tunnel adds. Any one of them means the request
 * reached us through something, so it is not a local browser however loopback
 * the socket looks.
 */
export const FORWARDED_HEADERS = [
  'X-Forwarded-For',
  'X-Forwarded-Proto',
  'X-Forwarded-Host',
  'Forwarded',
  'CF-Connecting-IP',
  'CF-Ray',
  'CF-Visitor',
  'X-Real-IP',
  'True-Client-IP',
] as const;

/** Hostnames that name this machine and nothing else. */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);

export function hasForwardedHeaders(headers: HeaderSource): boolean {
  return FORWARDED_HEADERS.some((name) => headerValue(headers, name) !== undefined);
}

function isIpv4Loopback(addr: string): boolean {
  // 127.0.0.0/8 — the whole /8 is loopback, not just 127.0.0.1.
  const parts = addr.split('.');
  if (parts.length !== 4) return false;
  if (!parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return false;
  return parts[0] === '127';
}

/**
 * A remote address node reported. IPv4 arrives as `127.0.0.1`; on a dual-stack
 * listener the same connection arrives as the IPv4-mapped `::ffff:127.0.0.1`,
 * and a real IPv6 client as `::1` (sometimes with a zone id).
 */
export function isLoopbackAddress(addr: string | undefined): boolean {
  if (addr === undefined) return false;
  let a = addr.trim().toLowerCase();
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1);
  const zone = a.indexOf('%');
  if (zone >= 0) a = a.slice(0, zone);
  if (a === '::1' || a === '0:0:0:0:0:0:0:1') return true;
  if (a.startsWith('::ffff:')) a = a.slice('::ffff:'.length);
  return isIpv4Loopback(a);
}

/** The hostname part of a `Host` header, or undefined when it is malformed. */
function hostnameOf(hostHeader: string): string | undefined {
  const host = hostHeader.trim().toLowerCase();
  if (host === '') return undefined;
  if (host.startsWith('[')) {
    // `[::1]:4747`
    const end = host.indexOf(']');
    if (end <= 1) return undefined;
    const rest = host.slice(end + 1);
    if (rest !== '' && !/^:\d+$/.test(rest)) return undefined;
    return host.slice(1, end);
  }
  // A bare IPv6 literal is not legal in a Host header, but clients do send it;
  // more than one colon can only be that, so take it whole.
  if (host.split(':').length > 2) return host;
  const colon = host.indexOf(':');
  if (colon < 0) return host;
  if (!/^\d+$/.test(host.slice(colon + 1))) return undefined;
  return host.slice(0, colon);
}

export function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined) return false;
  const hostname = hostnameOf(hostHeader);
  return hostname !== undefined && LOOPBACK_HOSTNAMES.has(hostname);
}

/**
 * The host this request was addressed to. The node adapter builds `c.req.url`
 * from the `Host` header, so the two agree in production; the header is read
 * first because it is the thing a rebinding attack has to lie about.
 */
function hostOf(c: Context): string | undefined {
  const header = c.req.header('Host');
  if (header !== undefined && header !== '') return header;
  try {
    return new URL(c.req.url).host;
  } catch {
    return undefined;
  }
}

/**
 * Fails closed: without a wired `remoteAddress` there is no way to tell a
 * local browser from the tunnel, so nothing is local.
 */
export function requestIsLocal(c: Context, deps: Pick<AppDeps, 'remoteAddress'>): boolean {
  if (!isLoopbackAddress(deps.remoteAddress?.(c))) return false;
  if (hasForwardedHeaders((name) => c.req.header(name))) return false;
  return isLoopbackHost(hostOf(c));
}

/**
 * Was this request issued by a page the daemon itself served? `Origin` answers
 * it for fetch/XHR; a plain navigation or a download link clicked on the
 * dashboard sends no Origin at all, and `Sec-Fetch-Site: same-origin` is what
 * stands in for it. Anything else — including a missing pair of both — is not
 * same-origin, so a page on another site cannot drive the daemon with the
 * cookie the browser would happily attach.
 */
export function isSameOrigin(c: Context): boolean {
  const origin = c.req.header('Origin');
  if (origin !== undefined && origin !== '') {
    try {
      return new URL(origin).origin === new URL(c.req.url).origin;
    } catch {
      return false;
    }
  }
  return (c.req.header('Sec-Fetch-Site') ?? '').trim().toLowerCase() === 'same-origin';
}
