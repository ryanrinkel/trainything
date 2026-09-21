/**
 * Add cards by drag-and-drop (plan §12 D2).
 *
 * The mapping from a drop to `CardInput[]` lives in `cards.ts` and is tested
 * there; this component is the upload loop and the copy around it. The
 * sequence is the CLI's: blobs first (`POST /api/blobs`), then one
 * `POST /cards` with inline `blob:<sha256>` sources, so a half-finished upload
 * never leaves half a queue behind.
 *
 * A `.jsonl` in the drop is a manifest and defines the cards; the files beside
 * it are its blobs. That is what makes "drag the folder and its items.jsonl"
 * work, and it is the only way to add to a pair queue, which needs two items
 * per card.
 */
import { useRef, useState } from 'react';
import type { CardInput } from '../../../core/model.js';
import { parseManifest } from '../../../core/ingest/manifest.js';
import { addCards, describeError, uploadBlob } from '../api.js';
import { basename, cardsFromTexts, cardsFromUploads, planDrop, rewriteSources } from '../cards.js';
import { groupDigits } from '../format.js';
import type { QueueState } from '../useQueue.js';

export function AddCards({ handle, state }: { handle: string; state: QueueState }) {
  const { detail, refresh } = state;
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);

  if (detail === null) return null;
  const queue = detail.queue;
  const closed = queue.status === 'closed';

  const run = async (files: File[]): Promise<void> => {
    setWarnings([]);
    setErrors([]);
    setProgress(null);

    const plan = planDrop(files, queue.mode);
    if (plan.errors.length > 0) {
      setErrors(plan.errors);
      setWarnings(plan.warnings);
      return;
    }
    setWarnings(plan.warnings);

    setBusy(true);
    try {
      // 1. Blobs, one at a time, so the progress line means something.
      const uploaded: Array<{ file: File; sha256: string }> = [];
      const shaByName = new Map<string, string>();
      for (let i = 0; i < plan.uploads.length; i += 1) {
        const file = plan.uploads[i];
        if (file === undefined) continue;
        setProgress(`Uploading ${i + 1} of ${plan.uploads.length}...`);
        const blob = await uploadBlob(file);
        uploaded.push({ file, sha256: blob.sha256 });
        shaByName.set(basename(file.name), blob.sha256);
      }

      // 2. The cards: a manifest when there is one, otherwise one per file.
      let cards: CardInput[] = [];
      if (plan.manifests.length > 0) {
        setProgress('Reading the manifest...');
        for (const manifest of plan.manifests) {
          const text = await manifest.text();
          cards = cards.concat(
            rewriteSources(parseManifest(text, { filename: manifest.name }), shaByName),
          );
        }
      } else {
        const texts: Array<{ file: File; text: string }> = [];
        for (const file of plan.texts) texts.push({ file, text: await file.text() });
        cards = [...cardsFromUploads(uploaded), ...cardsFromTexts(texts)];
      }

      if (cards.length === 0) {
        setErrors(['Nothing to add from that drop.']);
        return;
      }

      // 3. One request, so the queue grows all at once.
      setProgress(`Adding ${groupDigits(cards.length)} ${cards.length === 1 ? 'card' : 'cards'}...`);
      const response = await addCards(handle, cards);
      setProgress(`Added ${groupDigits(response.added)} · total ${groupDigits(response.total)}`);
      if (response.warnings.length > 0) setWarnings((current) => [...current, ...response.warnings]);
      await refresh();
    } catch (err) {
      setErrors([describeError(err)]);
      setProgress(null);
    } finally {
      setBusy(false);
    }
  };

  const onFiles = (list: FileList | null): void => {
    if (list === null || closed || busy) return;
    void run([...list]);
  };

  return (
    <section className="o-card">
      <h2 className="o-card-title">Add cards</h2>
      {closed ? (
        <p className="muted">This queue is closed. Reopen it to add cards.</p>
      ) : (
        <>
          <div
            className={`o-drop${over ? ' o-drop-over' : ''}${busy ? ' o-drop-busy' : ''}`}
            onDragOver={(event) => {
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setOver(false);
              onFiles(event.dataTransfer.files);
            }}
          >
            <p className="o-drop-copy">Drop files here</p>
            <p className="muted">
              {queue.mode === 'pair'
                ? 'Pair queues take a .jsonl manifest with two items per card, plus the files it names.'
                : 'Images, audio, video, text. A .jsonl manifest works too, with the files it names.'}
            </p>
            <button
              type="button"
              className="btn"
              onClick={() => inputRef.current?.click()}
              disabled={busy}
            >
              Choose files
            </button>
            <input
              ref={inputRef}
              className="o-sr"
              type="file"
              multiple
              aria-label="Files to add as cards"
              onChange={(event) => {
                onFiles(event.target.files);
                event.target.value = '';
              }}
            />
          </div>

          <p className="o-status" aria-live="polite">
            {progress ?? ''}
          </p>

          {warnings.length === 0 ? null : (
            <ul className="o-warnings">
              {warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          )}

          {errors.length === 0 ? null : (
            <ul className="o-errors" role="alert">
              {errors.map((message, index) => (
                <li key={index}>{message}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
