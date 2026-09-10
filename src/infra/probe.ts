/**
 * Media probing (plan §5 P1 "Probe"; plan §3: image-size instead of sharp).
 *
 * Both probes are best-effort. Dimensions and durations are display hints for
 * the reviewer surface — a queue must still ingest when a file is exotic or
 * ffprobe is missing, so nothing here throws and everything degrades to null.
 */
import { execFile } from 'node:child_process';
import { imageSize } from 'image-size';

/**
 * Design §14 q3 ("large media over a tunnel"): warn rather than refuse.
 * A free quick tunnel makes anything past this size painful to review.
 */
export const LARGE_ITEM_BYTES = 20 * 1024 * 1024;

const FFPROBE_TIMEOUT_MS = 10_000;

export function probeImage(bytes: Uint8Array): { width: number; height: number } | null {
  try {
    const size = imageSize(bytes);
    if (typeof size.width !== 'number' || typeof size.height !== 'number') return null;
    if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return null;
    return { width: size.width, height: size.height };
  } catch {
    return null;
  }
}

function run(cmd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: FFPROBE_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
        resolve({ ok: err === null, stdout: typeof stdout === 'string' ? stdout : '' });
      });
    } catch {
      resolve({ ok: false, stdout: '' });
    }
  });
}

/**
 * Duration via ffprobe when it is on PATH (design §11.1: "ffprobe when
 * present"). `kind` is accepted so audio/video can diverge later; today the
 * container-level duration answers both.
 */
export async function probeMedia(
  path: string,
  kind: 'audio' | 'video',
): Promise<{ duration_ms: number | null }> {
  void kind;
  const { ok, stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    path,
  ]);
  if (!ok) return { duration_ms: null };
  const seconds = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(seconds) || seconds < 0) return { duration_ms: null };
  return { duration_ms: Math.round(seconds * 1000) };
}

export async function ffprobeAvailable(): Promise<boolean> {
  const { ok } = await run('ffprobe', ['-version']);
  return ok;
}
