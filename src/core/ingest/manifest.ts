/**
 * JSONL manifest ingest (design §8.6, "Manifest (JSONL)") — the universal
 * path. One card per line, short or long form. Errors name the line, because
 * a manifest is usually machine-generated and the line number is the only
 * thing that maps back to the generator.
 */
import { z } from 'zod';
import { CardInputSchema, ValidationError, type CardInput } from '../model.js';

function issueSummary(err: z.ZodError): string {
  return err.issues
    .map((issue) => {
      const where = issue.path.map(String).join('.');
      return where === '' ? issue.message : `${where}: ${issue.message}`;
    })
    .join('; ');
}

/**
 * Parses JSONL into CardInputs. Blank lines are skipped. The first line that
 * is not valid JSON, or not a valid card, throws
 * `<filename>:<line>: <reason>` — reporting only the first failure keeps the
 * message actionable.
 */
export function parseManifest(text: string, opts?: { filename?: string }): CardInput[] {
  const name = opts?.filename ?? 'manifest';
  const cards: CardInput[] = [];

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    if (raw.trim() === '') continue;

    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new ValidationError(`${name}:${i + 1}: ${reason}`);
    }

    const parsed = CardInputSchema.safeParse(value);
    if (!parsed.success) {
      throw new ValidationError(`${name}:${i + 1}: ${issueSummary(parsed.error)}`, parsed.error.issues);
    }
    cards.push(parsed.data);
  }

  return cards;
}
