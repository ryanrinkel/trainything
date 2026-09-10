/**
 * A TunnelProvider that starts nothing. Integration tests need `share` to
 * behave (a URL, and a second URL when the tunnel is replaced) without
 * spawning cloudflared.
 */
import type { TunnelProvider } from '../../src/core/tunnel.js';

export class FakeTunnel implements TunnelProvider {
  starts = 0;
  stops = 0;
  lastLocalUrl: string | undefined;
  private running: { public_url: string } | undefined;

  constructor(private url = 'https://fake.trycloudflare.com') {}

  async start(localUrl: string): Promise<{ public_url: string }> {
    this.starts++;
    this.lastLocalUrl = localUrl;
    this.running = { public_url: this.url };
    return this.running;
  }

  current(): { public_url: string } | undefined {
    return this.running;
  }

  async stop(): Promise<void> {
    this.stops++;
    this.running = undefined;
  }

  /** Simulates a daemon restart handing out a different quick-tunnel URL. */
  setUrl(url: string): void {
    this.url = url;
    if (this.running !== undefined) this.running = { public_url: url };
  }
}
