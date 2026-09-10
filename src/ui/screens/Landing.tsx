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
import type { JoinRequest, ReviewerQueueMeta } from '../../core/model.js';
import { IntroBody } from './Intro.js';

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
      : 'Accept or reject each one. \u2190 \u2192 on a keyboard.';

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
      <div className="landing-inner">
        <h1 className="title">{meta.title}</h1>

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
