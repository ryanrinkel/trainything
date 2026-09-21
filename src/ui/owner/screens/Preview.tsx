/**
 * What the reviewer will see (plan §12 D2): a live preview of the landing
 * screen beside the settings form, so "You'll be asked: ..." is read once by
 * the owner before it is read fifty times by a stranger.
 *
 * The copy is deliberately duplicated from `src/ui/screens/Landing.tsx` rather
 * than imported: that component takes a `ReviewerQueueMeta` and drives the
 * join flow, and wiring the dashboard into the reviewer flow to show a
 * paragraph would be the wrong dependency. The strings below must stay in step
 * with it by hand; they are four lines.
 */
import { useMemo } from 'react';
import type { Feedback, Identity, Mode } from '../../../core/model.js';
import { renderMarkdown } from '../../markdown.js';

export interface PreviewValues {
  title: string;
  intro: string;
  prompt: string;
  mode: Mode;
  identity: Identity;
  feedback: Feedback;
  /** the form's raw string; blank means no target */
  target: string;
}

/** One line saying what the gesture is; the reviewer's landing screen says the same. */
const HOW_TO: Record<Mode, string> = {
  single: 'Accept or reject each one. \u2190 \u2192 on a keyboard.',
  pair: 'Pick A or B for each one. \u2190 \u2192 on a keyboard.',
  choose: 'Pick one answer for each one. 1\u20139 on a keyboard.',
  select: 'Pick any answers that apply, then Done. 1\u20139 to tick, Enter for Done.',
  match: 'Pair each item on the left with one on the right, then Done.',
};

const FEEDBACK_PREVIEW: Record<Feedback, string> = {
  off: 'No note box.',
  optional: 'A note box they can use if they want to.',
  on_reject: 'The note box opens when they reject one.',
  required: 'Every judgment needs a note before it goes through.',
};

export function Preview({ values }: { values: PreviewValues }) {
  const html = useMemo(
    () => (values.intro.trim() === '' ? '' : renderMarkdown(values.intro)),
    [values.intro],
  );

  const howTo = HOW_TO[values.mode];

  const target = Number(values.target.trim());
  const targetLine =
    values.target.trim() !== '' && Number.isFinite(target) && target > 0
      ? `About ${target} to go through. Stop whenever you like.`
      : null;

  return (
    <section className="o-card o-preview">
      <h2 className="o-card-title">What the reviewer sees</h2>
      <div className="o-preview-screen">
        <h3 className="o-preview-title">{values.title.trim() === '' ? 'Untitled' : values.title}</h3>

        {html === '' ? null : (
          // Safe: markdown.ts escapes the source before it transforms anything.
          <div className="intro" dangerouslySetInnerHTML={{ __html: html }} />
        )}

        {values.prompt.trim() === '' ? null : (
          <p className="ask">{`You'll be asked: ${values.prompt.trim()}`}</p>
        )}

        {values.identity === 'name_email' ? (
          <div className="o-preview-form">
            <span className="o-preview-field">Name</span>
            <span className="o-preview-field">Email</span>
          </div>
        ) : (
          <p className="muted">No name or email is asked for.</p>
        )}

        <span className="btn btn-primary o-preview-start">Start</span>

        <p className="howto">{howTo}</p>
        {targetLine === null ? null : <p className="howto">{targetLine}</p>}
      </div>
      <p className="o-hint">{FEEDBACK_PREVIEW[values.feedback]}</p>
    </section>
  );
}
