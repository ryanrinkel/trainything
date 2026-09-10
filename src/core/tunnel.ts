/**
 * TunnelProvider: exposes the local server on a public URL (design §11.2).
 * Local: cloudflared quick tunnel. Hosted later: none.
 * Tunnel lifetime = daemon lifetime (design §14 q5, plan P4).
 */
export interface TunnelProvider {
  /** Starts a tunnel to `localUrl` (idempotent: returns the live one if running). */
  start(localUrl: string): Promise<{ public_url: string }>;
  /** The live public URL, if any. */
  current(): { public_url: string } | undefined;
  stop(): Promise<void>;
}
