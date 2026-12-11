/**
 * The demo's Done: the reviewer's real Done screen, and under its Undo
 * control what a visitor came to see -- the lines their agent would read
 * back, how everyone else answered the survey card, and the install command.
 *
 * Framed by the landing page (`?embed=1`) the lines are left out: the page
 * shows them beside the frame as they are made.
 */
import { useEffect, useState } from 'react';
import { Done as ReviewerDone } from '../../src/ui/screens/Done.js';
import { EMBED, judgedLines, reset, surveyAnswer } from './state.js';
import { statLine, vote, type Totals } from './vote.js';

export type { DoneView } from '../../src/ui/screens/Done.js';

const COMMAND = 'npx trainything';

function After() {
  const [totals, setTotals] = useState<Totals | null>(null);
  const [copied, setCopied] = useState(false);
  const answer = surveyAnswer();
  const lines = judgedLines();

  useEffect(() => {
    if (answer === null) return;
    let live = true;
    void vote(answer).then((result) => {
      if (live) setTotals(result);
    });
    return () => {
      live = false;
    };
  }, [answer]);

  const copy = (): void => {
    void navigator.clipboard.writeText(COMMAND).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const stat = totals !== null && answer !== null ? statLine(totals, answer) : null;

  return (
    <div className="try-after">
      {EMBED ? null : (
        <section className="try-block" aria-labelledby="try-agent">
          <h2 id="try-agent" className="try-h">
            What your agent gets back
          </h2>
          <p className="try-sub">Your agent reads this and carries on.</p>
          <pre className="try-jsonl" tabIndex={0}>
            {lines.map((l) => (
              <code key={l.ref}>{l.line}</code>
            ))}
          </pre>
        </section>
      )}

      {stat ? (
        <p className="try-stat">
          <b>{stat.figure}</b> {stat.rest}
        </p>
      ) : null}

      <div className="try-cmd">
        <code>
          <span aria-hidden="true">$ </span>
          {COMMAND}
        </code>
        <button type="button" className="btn btn-quiet try-copy" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      <p className="try-links">
        <button
          type="button"
          className="try-link"
          onClick={() => {
            reset();
            window.location.reload();
          }}
        >
          Start again
        </button>
        {EMBED ? null : (
          <>
            {' · '}
            <a className="try-link" href="/#pricing">
              Have us host it
            </a>
          </>
        )}
      </p>
    </div>
  );
}

export function Done(props: Parameters<typeof ReviewerDone>[0]) {
  return (
    <ReviewerDone
      {...props}
      undo={
        <div className="try-under">
          {props.undo}
          <After />
        </div>
      }
    />
  );
}
