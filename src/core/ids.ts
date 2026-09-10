/**
 * Identifiers. Prefixed ids for rows; 128-bit URL-safe share tokens
 * (design §11.4). Uses Web Crypto so this file stays Node-agnostic.
 */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randomString(length: number): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i]! % ALPHABET.length];
  return out;
}

export type IdPrefix = 'q' | 'c' | 'i' | 'rv' | 'j';

/** e.g. q_k3m9x2p7q1w4 */
export function newId(prefix: IdPrefix): string {
  return `${prefix}_${randomString(12)}`;
}

/** 128 bits, base64url, 22 chars, no padding. */
export function newShareToken(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return base64url(bytes);
}

/** 256 bits hex — owner token / cookie secret. */
export function newSecret(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function nowIso(): string {
  return new Date().toISOString();
}
