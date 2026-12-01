/**
 * The reviewer SPA (design 7). Three screens and one loop:
 *
 *   loading -> invalid            the token is not a queue
 *   loading -> landing            title + intro + Start / Continue
 *   landing -> review             one card at a time
 *   review  -> done               nothing left, or the queue ended
 *
 * The share token comes out of `/r/<token>`; every request is same-origin and
 * carries the HttpOnly cookie the server sets at join.
 */
import { useCallback, useEffect, useState } from 'react';
import type { JoinRequest, ReviewerQueueMeta } from '../core/model.js';
import { ApiError, getMeta, join as apiJoin, tokenFromLocation } from './api.js';
import { useLightboxOpen } from './media/Lightbox.js';
import { Done } from './screens/Done.js';
import { howItWorks, IntroSheet } from './screens/Intro.js';
import { Landing } from './screens/Landing.js';
import { UndoControl } from './review/UndoControl.js';
import { Review } from './screens/Review.js';
import { useJudgeFlow } from './useJudgeFlow.js';
import { useKeys } from './useKeys.js';
import { useViewportBox } from './useViewportBox.js';

export function App() {
  const [token] = useState(tokenFromLocation);
  const [meta, setMeta] = useState<ReviewerQueueMeta | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [started, setStarted] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [introOpen, setIntroOpen] = useState(false);

  const loadMeta = useCallback(async (): Promise<ReviewerQueueMeta | null> => {
    if (token === '') {
      setInvalid(true);
      setLoadingMeta(false);
      return null;
    }
    setLoadingMeta(true);
    try {
      const next = await getMeta(token);
      setMeta(next);
      setInvalid(false);
      setMetaError(null);
      return next;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setInvalid(true);
        return null;
      }
      const message = err instanceof Error ? err.message : 'Something went wrong.';
      setMetaError(message);
      setJoinError(message);
      return null;
    } finally {
      setLoadingMeta(false);
    }
  }, [token]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    if (meta) document.title = `${meta.title} - TrainyThing`;
  }, [meta]);

  // The cookie went away mid-loop: back to the landing screen, which will show
  // the join form again (or Continue, if the cookie is merely stale).
  const onUnauthorized = useCallback((): void => {
    setStarted(false);
    setJoinError('Your session expired. Start again to keep reviewing.');
    void loadMeta();
  }, [loadMeta]);

  const flow = useJudgeFlow({
    token,
    mode: meta?.mode ?? 'single',
    feedback: meta?.feedback ?? 'optional',
    total: meta?.total ?? 0,
    initialJudged: meta?.reviewer?.judged ?? 0,
    target: meta?.target ?? null,
    active: started && meta !== null,
    onUnauthorized,
  });

  // Undo lives up here, not in the review screen, so the last card of a queue
  // can be taken back from the Done screen too.
  const [refused, setRefused] = useState(0);
  const undo = useCallback((): void => {
    void flow.undo().then((outcome) => {
      if (outcome === 'refused') setRefused((n) => n + 1);
    });
  }, [flow]);
  const lightboxOpen = useLightboxOpen();
  useKeys(
    {
      z: (event) => {
        if (flow.noteGating) return;
        event.preventDefault();
        undo();
      },
    },
    started && !lightboxOpen,
  );

  useViewportBox();

  const onJoin = useCallback(
    (body: JoinRequest): void => {
      if (!meta || joinBusy) return;
      setJoinError(null);
      // A returning reviewer already holds a valid cookie: Continue is a
      // screen change, not a request.
      if (meta.reviewer !== null) {
        setStarted(true);
        return;
      }
      setJoinBusy(true);
      void (async () => {
        try {
          const response = await apiJoin(token, body);
          setMeta({ ...meta, reviewer: response.reviewer });
          setStarted(true);
        } catch (err) {
          setJoinError(err instanceof Error ? err.message : 'Something went wrong.');
        } finally {
          setJoinBusy(false);
        }
      })();
    },
    [joinBusy, meta, token],
  );

  if (loadingMeta && meta === null && !invalid) {
    return (
      <main className="screen center">
        <p className="muted">Loading...</p>
      </main>
    );
  }

  if (!invalid && meta === null) {
    return (
      <main className="screen center">
        <div className="landing-inner">
          <h1 className="title">Couldn&rsquo;t load this queue</h1>
          <p className="muted">{metaError ?? 'The server did not answer.'}</p>
          <button type="button" className="btn btn-primary" onClick={() => void loadMeta()}>
            Try again
          </button>
        </div>
      </main>
    );
  }

  if (invalid || meta === null) {
    return (
      <main className="screen center">
        <div className="landing-inner">
          <h1 className="title">This link isn&rsquo;t valid</h1>
          <p className="muted">
            The queue may have been removed, or the link was copied incompletely. Ask whoever sent it
            for a fresh one.
          </p>
        </div>
      </main>
    );
  }

  const banner = flow.error;

  return (
    <>
      {banner ? (
        <div className="banner" role="alert">
          <span>{banner}</span>
          <button type="button" className="btn btn-quiet" onClick={flow.clearError}>
            Dismiss
          </button>
        </div>
      ) : null}

      {!started ? (
        <Landing meta={meta} busy={joinBusy} error={joinError} onJoin={onJoin} />
      ) : flow.done !== null || flow.stoppedAtTarget ? (
        // A server reason is final; stopping at the target is the reviewer's
        // own call, so that one keeps a way back into the loop.
        <Done
          reason={flow.done ?? 'target'}
          judged={flow.progress.judged}
          title={meta.title}
          outro={meta.outro}
          onKeepGoing={flow.done === null ? flow.resumeFromTarget : undefined}
          undo={<UndoControl recent={flow.recent} refused={refused} onUndo={undo} />}
        />
      ) : (
        <Review
          meta={meta}
          flow={flow}
          introOpen={introOpen}
          onOpenIntro={() => setIntroOpen(true)}
          onCloseIntro={() => setIntroOpen(false)}
          undoControl={<UndoControl recent={flow.recent} refused={refused} onUndo={undo} />}
        />
      )}

      {introOpen && started ? (
        <IntroSheet
          title={meta.title}
          intro={meta.intro}
          howTo={howItWorks(meta)}
          onClose={() => setIntroOpen(false)}
        />
      ) : null}
    </>
  );
}
