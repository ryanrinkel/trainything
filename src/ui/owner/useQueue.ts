/**
 * One queue's data, with the live poll (plan §12 D1, "Live").
 *
 * The three shapes the queue page draws from — the row itself, the status
 * counters and the results document — are loaded together and refreshed
 * together, because they are always shown together.
 *
 * The poll is deliberately cheap: `status` every 3 seconds while the queue is
 * open and the tab is in front, and the results document (the expensive one)
 * only when the judgment count in that status actually moved. A hidden tab
 * polls nothing at all.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Queue, QueueStatusResponse, ResultsDocument } from '../../core/model.js';
import { describeError, getQueue, getResults, getStatus, type QueueDetail } from './api.js';
import { useVisible } from './router.js';

const POLL_MS = 3000;

export interface QueueState {
  detail: QueueDetail | null;
  status: QueueStatusResponse | null;
  results: ResultsDocument | null;
  loading: boolean;
  error: string | null;
  /** true while the poll is running, which is what the "live" dot means */
  live: boolean;
  /** re-read everything now (after a save, an upload, a close) */
  refresh: () => Promise<void>;
  /** swap in the row a PATCH / close / reopen just returned */
  setDetail: (detail: QueueDetail) => void;
  setQueue: (queue: Queue) => void;
}

export function useQueue(handle: string): QueueState {
  const [detail, setDetailState] = useState<QueueDetail | null>(null);
  const [status, setStatus] = useState<QueueStatusResponse | null>(null);
  const [results, setResults] = useState<ResultsDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const visible = useVisible();
  const judgmentsSeen = useRef<number>(-1);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const [nextDetail, nextStatus] = await Promise.all([getQueue(handle), getStatus(handle)]);
      setDetailState(nextDetail);
      setStatus(nextStatus);
      const doc = await getResults(handle);
      setResults(doc);
      judgmentsSeen.current = nextStatus.judgments;
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  }, [handle]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // What is already on screen stays there while the new handle loads. A
    // rename (plan §12 D2) changes the handle for the same queue, and blanking
    // the page would take the "your link changed" notice down with it.
    judgmentsSeen.current = -1;
    void refresh().finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const open = status !== null && status.status === 'open';
  const live = open && visible;

  useEffect(() => {
    if (!live) return;
    let stopped = false;

    const tick = async (): Promise<void> => {
      try {
        const next = await getStatus(handle);
        if (stopped) return;
        setStatus(next);
        setError(null);
        if (next.judgments !== judgmentsSeen.current) {
          judgmentsSeen.current = next.judgments;
          const doc = await getResults(handle);
          if (!stopped) setResults(doc);
        }
      } catch (err) {
        if (!stopped) setError(describeError(err));
      }
    };

    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [handle, live]);

  const setDetail = useCallback((next: QueueDetail): void => setDetailState(next), []);
  const setQueue = useCallback(
    (queue: Queue): void =>
      setDetailState((current) => (current === null ? current : { ...current, queue })),
    [],
  );

  return { detail, status, results, loading, error, live, refresh, setDetail, setQueue };
}
