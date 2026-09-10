/**
 * The four result formats (design §10): one canonical document plus three
 * derived views. `renderResults` is what the CLI, the HTTP route and the MCP
 * tool all call, so a format is described in exactly one place.
 */
import type { ResultFormat, ResultsDocument } from '../model.js';
import { labelsJsonl } from './labels.js';
import { preferencesJsonl } from './preferences.js';
import { summaryMarkdown } from './summary.js';

export { buildResults, type BuildResultsInput } from './json.js';
export { labelsJsonl, toLabels } from './labels.js';
export { preferencesJsonl, toPreferences, type PreferenceOptions } from './preferences.js';
export { summaryMarkdown } from './summary.js';

export interface RenderedResults {
  body: string;
  contentType: string;
  /** Suggested filename for `--out` and for Content-Disposition. */
  filename: string;
}

export function renderResults(
  doc: ResultsDocument,
  format: ResultFormat,
  opts?: { includeContested?: boolean },
): RenderedResults {
  switch (format) {
    case 'json':
      return {
        body: `${JSON.stringify(doc, null, 2)}\n`,
        contentType: 'application/json',
        filename: 'results.json',
      };
    case 'labels':
      return {
        body: labelsJsonl(doc),
        contentType: 'application/x-ndjson',
        filename: 'labels.jsonl',
      };
    case 'preferences':
      return {
        body: preferencesJsonl(doc, opts),
        contentType: 'application/x-ndjson',
        filename: 'preferences.jsonl',
      };
    case 'summary':
      return {
        body: summaryMarkdown(doc),
        contentType: 'text/markdown; charset=utf-8',
        filename: 'summary.md',
      };
  }
}
