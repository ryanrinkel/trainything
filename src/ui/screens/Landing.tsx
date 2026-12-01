/**
 * Landing (design 7.1). Title, the owner's intro, and one button.
 *
 * A stranger has to understand the job before the first card, so the button is
 * followed by a single plain sentence naming the controls -- design 3, goal 2:
 * zero training, like a CAPTCHA.
 *
 * Two quiet lines come from the queue itself: its default question, so nobody
 * meets it for the first time on a card, and its target, phrased as an amount
 * of work rather than a quota -- it never blocks anything.
 */
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { JoinRequest, Mode, ReviewerQueueMeta } from '../../core/model.js';
import choose from '../gestures/choose.svg?raw';
import match from '../gestures/match.svg?raw';
import pair from '../gestures/pair.svg?raw';
import select from '../gestures/select.svg?raw';
import single from '../gestures/single.svg?raw';
import { IntroBody } from './Intro.js';

/** The website's drawing of each mode's gesture (site/public/media/gestures), inlined so it takes our colours. */
const GESTURES: Record<Mode, string> = { single, pair, choose, select, match };

/** Rough seconds a card takes, by mode: enough for "about N minutes", no more. */
const SECONDS_PER_CARD: Record<Mode, number> = { single: 5, pair: 6, choose: 6, select: 9, match: 20 };

/** "12 cards · about 2 minutes" -- what is left for this reviewer, never a promise. */
export function workLine(mode: Mode, cards: number): string | null {
  if (cards <= 0) return null;
  const minutes = Math.round((cards * SECONDS_PER_CARD[mode]) / 60);
  const count = cards === 1 ? '1 card' : `${cards.toLocaleString()} cards`;
  const time = minutes < 1 ? 'under a minute' : minutes === 1 ? 'about a minute' : `about ${minutes} minutes`;
  return `${count} · ${time}`;
}

export function Landing({
  meta,
  busy,
  error,
  onJoin,
}: {
  meta: ReviewerQueueMeta;
  busy: boolean;
  error: string | null;
  onJoin: (body: JoinRequest) => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');

  const closed = meta.status === 'closed';
  const returning = meta.reviewer !== null;
  const needsForm = meta.identity === 'name_email' && !returning;

  const howTo =
    meta.mode === 'pair'
      ? 'Pick A or B for each one. \u2190 \u2192 on a keyboard.'
      : meta.mode === 'choose'
        ? 'Tap one answer for each card.'
      : 'Accept or reject each one: swipe right or left, tap the buttons, or \u2190 \u2192 on a keyboard.';

  const target = meta.target !== null && meta.target > 0 ? meta.target : null;
  const judged = meta.reviewer?.judged ?? 0;
  const targetLine =
    target === null
      ? null
      : judged >= target
        ? `You're past ${target}. Stop whenever you like.`
        : judged > 0
          ? `About ${target - judged} more to go through. Stop whenever you like.`
          : `About ${target} to go through. Stop whenever you like.`;

  const left = Math.max(0, (target ?? meta.total) - judged);
  const work = closed ? null : workLine(meta.mode, left);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy || closed) return;
    if (needsForm) {
      onJoin({ name: name.trim(), email: email.trim() });
      return;
    }
    onJoin({});
  };

  return (
    <main className="screen landing">
      <div className="landing-inner rv-surface">
        <div
          className="rv-gesture"
          // Our own drawing, bundled at build time: no outside input reaches it.
          dangerouslySetInnerHTML={{ __html: GESTURES[meta.mode] }}
        />
        <h1 className="title">{meta.title}</h1>
        {work ? <p className="rv-work">{work}</p> : null}

        {closed ? (
          <p className="notice">This queue is closed. Nothing left to review here.</p>
        ) : null}

        <IntroBody intro={meta.intro} />

        {meta.prompt ? <p className="ask">{`You'll be asked: ${meta.prompt}`}</p> : null}

        {closed ? null : (
          <form className="join" onSubmit={submit}>
            {needsForm ? (
              <>
                <label className="field">
                  <span>Name</span>
                  <input
                    name="name"
                    autoComplete="name"
                    required
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={busy}
                  />
                </label>
                <label className="field">
                  <span>Email</span>
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    disabled={busy}
                  />
                </label>
              </>
            ) : null}

            {error ? <p className="form-error">{error}</p> : null}

            <button type="submit" className="btn btn-primary btn-start" disabled={busy}>
              {returning ? 'Continue' : 'Start'}
            </button>

            {returning && meta.reviewer ? (
              <p className="muted">
                {`You've judged ${meta.reviewer.judged} of ${meta.total}.`}
              </p>
            ) : null}

            <p className="howto">{howTo}</p>
            {targetLine ? <p className="howto">{targetLine}</p> : null}
          </form>
        )}
      </div>
    </main>
  );
}
