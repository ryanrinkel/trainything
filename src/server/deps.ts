/**
 * Everything the Hono app needs, injected. The app factory never reaches for
 * a global: that is what makes `createApp` testable in-process against an
 * in-memory store (plan §7).
 */
import type { BlobStore } from '../core/blobs.js';
import type { Store } from '../core/store.js';
import type { TunnelProvider } from '../core/tunnel.js';

export interface AppDeps {
  store: Store;
  blobs: BlobStore;
  /** null when no tunnel provider is wired (P0) or none is running. */
  tunnel: TunnelProvider | null;
  /** Owner bearer token from ~/.trainything/config.json. */
  ownerToken: string;
  /** HMAC key for reviewer cookies. */
  cookieSecret: string;
  /** Absolute path to the built SPA (dist/ui), or null when it is not present. */
  uiDir: string | null;
  version: string;
  /** e.g. http://127.0.0.1:4747 */
  localUrl: string;
  /** Injectable clock; defaults to `() => new Date()`. */
  now?: () => Date;
}
