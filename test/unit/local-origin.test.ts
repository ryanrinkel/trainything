/**
 * The three checks the owner cookie rests on (plan §12, design §11.4), one at
 * a time. Each is a pure function, so this file never starts a server: the
 * integration side of the same rules lives in test/integration/dashboard.test.ts.
 */
import type { Context } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  FORWARDED_HEADERS,
  hasForwardedHeaders,
  isLoopbackAddress,
  isLoopbackHost,
  isSameOrigin,
  requestIsLocal,
} from '../../src/server/local-origin.js';

/** Enough of a Hono context for the two helpers that take one. */
function fakeContext(url: string, headers: Record<string, string> = {}): Context {
  const h = new Headers(headers);
  return { req: { url, header: (name: string) => h.get(name) ?? undefined } } as unknown as Context;
}

const LOCAL = 'http://127.0.0.1:4747/api/queues';

describe('hasForwardedHeaders', () => {
  it('names every header a proxy or tunnel adds', () => {
    expect([...FORWARDED_HEADERS]).toEqual([
      'X-Forwarded-For',
      'X-Forwarded-Proto',
      'X-Forwarded-Host',
      'Forwarded',
      'CF-Connecting-IP',
      'CF-Ray',
      'CF-Visitor',
      'X-Real-IP',
      'True-Client-IP',
    ]);
  });

  it('is false for a bare request and true for any one of them', () => {
    expect(hasForwardedHeaders(new Headers({ Accept: '*/*' }))).toBe(false);
    for (const name of FORWARDED_HEADERS) {
      expect(hasForwardedHeaders(new Headers({ [name]: 'anything' })), name).toBe(true);
      // Header lookup is case-insensitive, which is how they actually arrive.
      expect(hasForwardedHeaders(new Headers({ [name.toLowerCase()]: 'x' })), name).toBe(true);
    }
  });

  it('accepts a lookup function as well as a Headers object', () => {
    const lookup = (name: string): string | undefined =>
      name.toLowerCase() === 'cf-ray' ? '7f1a-LHR' : undefined;
    expect(hasForwardedHeaders(lookup)).toBe(true);
  });
});

describe('isLoopbackAddress', () => {
  it('accepts the whole 127/8, ::1, and the IPv4-mapped forms node reports', () => {
    for (const addr of [
      '127.0.0.1',
      '127.0.0.53',
      '127.1.2.3',
      '::1',
      '[::1]',
      '::1%lo0',
      '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1',
      '::FFFF:127.0.0.1',
    ]) {
      expect(isLoopbackAddress(addr), addr).toBe(true);
    }
  });

  it('refuses everything else, including an absent address', () => {
    for (const addr of [
      undefined,
      '',
      '192.168.1.5',
      '10.0.0.1',
      '1.2.3.4',
      '128.0.0.1',
      '::ffff:192.168.1.5',
      'localhost',
      '127.0.0.1.evil.example',
      '1270.0.0.1',
      '127.0.0.999',
    ]) {
      expect(isLoopbackAddress(addr), String(addr)).toBe(false);
    }
  });
});

describe('isLoopbackHost', () => {
  it('accepts the loopback names with and without a port', () => {
    for (const host of [
      '127.0.0.1',
      '127.0.0.1:4747',
      'localhost',
      'localhost:4747',
      'LOCALHOST:4747',
      '[::1]',
      '[::1]:4747',
      '::1',
    ]) {
      expect(isLoopbackHost(host), host).toBe(true);
    }
  });

  it('refuses a foreign name that happens to resolve here — the rebinding case', () => {
    for (const host of [
      undefined,
      '',
      'evil.example',
      'evil.example:4747',
      'localhost.evil.example',
      '127.0.0.1.evil.example',
      'trainything.evil.example:4747',
      '127.0.0.1:notaport',
      '[::1',
    ]) {
      expect(isLoopbackHost(host), String(host)).toBe(false);
    }
  });
});

describe('requestIsLocal', () => {
  const deps = { remoteAddress: (): string => '127.0.0.1' };

  it('passes a loopback request to a loopback host with no proxy headers', () => {
    expect(requestIsLocal(fakeContext(LOCAL), deps)).toBe(true);
    expect(requestIsLocal(fakeContext('http://localhost:4747/'), deps)).toBe(true);
  });

  it('fails closed when no remoteAddress is wired at all', () => {
    expect(requestIsLocal(fakeContext(LOCAL), {})).toBe(false);
    expect(requestIsLocal(fakeContext(LOCAL), { remoteAddress: () => undefined })).toBe(false);
  });

  it('refuses a non-loopback peer', () => {
    expect(requestIsLocal(fakeContext(LOCAL), { remoteAddress: () => '203.0.113.7' })).toBe(false);
  });

  it('refuses a request carrying any forwarded header, however loopback it looks', () => {
    for (const name of FORWARDED_HEADERS) {
      expect(requestIsLocal(fakeContext(LOCAL, { [name]: 'x' }), deps), name).toBe(false);
    }
  });

  it('refuses a foreign Host that resolved here (DNS rebinding)', () => {
    expect(requestIsLocal(fakeContext('http://evil.example:4747/api/queues'), deps)).toBe(false);
    // The header wins over the URL: that is the value the browser chose.
    expect(requestIsLocal(fakeContext(LOCAL, { Host: 'evil.example:4747' }), deps)).toBe(false);
    expect(requestIsLocal(fakeContext('http://evil.example/', { Host: '127.0.0.1:4747' }), deps)).toBe(true);
  });
});

describe('isSameOrigin', () => {
  it('accepts an Origin equal to the request origin', () => {
    expect(isSameOrigin(fakeContext(LOCAL, { Origin: 'http://127.0.0.1:4747' }))).toBe(true);
  });

  it('refuses any other Origin, including a bad one and the string null', () => {
    for (const origin of [
      'http://evil.example',
      'http://127.0.0.1:4848',
      'https://127.0.0.1:4747',
      'http://localhost:4747',
      'null',
      'not a url',
    ]) {
      expect(isSameOrigin(fakeContext(LOCAL, { Origin: origin })), origin).toBe(false);
    }
  });

  it('falls back to Sec-Fetch-Site when there is no Origin — a clicked download link', () => {
    expect(isSameOrigin(fakeContext(LOCAL, { 'Sec-Fetch-Site': 'same-origin' }))).toBe(true);
    expect(isSameOrigin(fakeContext(LOCAL, { 'Sec-Fetch-Site': 'Same-Origin' }))).toBe(true);
    for (const site of ['none', 'cross-site', 'same-site', '']) {
      expect(isSameOrigin(fakeContext(LOCAL, { 'Sec-Fetch-Site': site })), site).toBe(false);
    }
    expect(isSameOrigin(fakeContext(LOCAL))).toBe(false);
  });

  it('prefers Origin over Sec-Fetch-Site when both are present', () => {
    const c = fakeContext(LOCAL, { Origin: 'http://evil.example', 'Sec-Fetch-Site': 'same-origin' });
    expect(isSameOrigin(c)).toBe(false);
  });
});
