import { describe, expect, it } from 'vitest';
import { allowedVerdicts, nextDecision, validateJudgment } from '../../src/core/serving.js';
import {
  ValidationError,
  type CardWithItems,
  type Feedback,
  type JudgeRequest,
  type Mode,
  type Queue,
  type QueueCounts,
  type Verdict,
} from '../../src/core/model.js';

const NOW = new Date('2026-09-09T12:00:00.000Z');

function makeQueue(over: Partial<Queue> = {}): Queue {
  return {
    id: 'q_1',
    owner_id: 'ow_1',
    project: 'vn-sprites',
    title: 'Batch 07 sprites',
    intro: null,
    mode: 'single',
    feedback: 'optional',
    identity: 'name_email',
    order: 'coverage',
    completion: {},
    prompt: null,
    target: null,
    status: 'open',
    share_token: null,
    public_url: null,
    created_at: '2026-09-09T09:00:00.000Z',
    closed_at: null,
    ...over,
  };
}

function makeCounts(over: Partial<QueueCounts> = {}): QueueCounts {
  return { cards: 8, judged: 4, judgments: 9, reviewers: 2, min_per_card: 0, mean_per_card: 1.125, ...over };
}

const CARD: CardWithItems = {
  id: 'c_1',
  queue_id: 'q_1',
  position: 1,
  ref: 's001',
  prompt: null,
  label: null,
  meta: {},
  items: [],
};

const judge = (over: Partial<JudgeRequest> = {}): JudgeRequest => ({
  card_id: 'c_1',
  verdict: 'accept',
  ...over,
});

describe('allowedVerdicts', () => {
  it('single mode', () => {
    expect(allowedVerdicts('single')).toEqual(['accept', 'reject', 'skip']);
  });
  it('pair mode', () => {
    expect(allowedVerdicts('pair')).toEqual(['a', 'b', 'skip']);
  });
});

describe('nextDecision', () => {
  it('serves the candidate when the queue is open and unfinished', () => {
    expect(nextDecision({ queue: makeQueue(), counts: makeCounts(), now: NOW, candidate: CARD })).toEqual({
      kind: 'serve',
      card: CARD,
    });
  });

  it('done: seen_all when the reviewer has judged everything', () => {
    expect(nextDecision({ queue: makeQueue(), counts: makeCounts(), now: NOW, candidate: undefined })).toEqual({
      kind: 'done',
      reason: 'seen_all',
    });
  });

  it('done: closed', () => {
    expect(
      nextDecision({ queue: makeQueue({ status: 'closed' }), counts: makeCounts(), now: NOW, candidate: CARD }),
    ).toEqual({ kind: 'done', reason: 'closed' });
  });

  it('done: deadline', () => {
    const queue = makeQueue({ completion: { deadline: '2026-09-09T11:00:00.000Z' } });
    expect(nextDecision({ queue, counts: makeCounts(), now: NOW, candidate: CARD })).toEqual({
      kind: 'done',
      reason: 'deadline',
    });
  });

  it('done: min_reviews', () => {
    const queue = makeQueue({ completion: { min_reviews_per_card: 2 } });
    expect(
      nextDecision({ queue, counts: makeCounts({ min_per_card: 2 }), now: NOW, candidate: CARD }),
    ).toEqual({ kind: 'done', reason: 'min_reviews' });
  });

  it('completion wins over a card still waiting for this reviewer', () => {
    const queue = makeQueue({ status: 'closed' });
    const decision = nextDecision({ queue, counts: makeCounts(), now: NOW, candidate: CARD });
    expect(decision.kind).toBe('done');
  });
});

describe('validateJudgment', () => {
  const q = (mode: Mode, feedback: Feedback, status: Queue['status'] = 'open') => ({ mode, feedback, status });

  it('rejects any judgment on a closed queue', () => {
    expect(() => validateJudgment(q('single', 'optional', 'closed'), judge())).toThrow(ValidationError);
  });

  it('rejects a pair verdict in single mode and vice versa', () => {
    expect(() => validateJudgment(q('single', 'optional'), judge({ verdict: 'a' }))).toThrow(ValidationError);
    expect(() => validateJudgment(q('pair', 'optional'), judge({ verdict: 'accept' }))).toThrow(ValidationError);
  });

  it('accepts every verdict allowed by the mode', () => {
    for (const verdict of ['accept', 'reject', 'skip'] as Verdict[]) {
      expect(validateJudgment(q('single', 'optional'), judge({ verdict })).verdict).toBe(verdict);
    }
    for (const verdict of ['a', 'b', 'skip'] as Verdict[]) {
      expect(validateJudgment(q('pair', 'optional'), judge({ verdict })).verdict).toBe(verdict);
    }
  });

  describe('feedback = off', () => {
    it('drops a note that was sent anyway', () => {
      expect(validateJudgment(q('single', 'off'), judge({ note: 'hair went orange' }))).toEqual({
        verdict: 'accept',
        note: null,
      });
    });
    it('is fine with no note', () => {
      expect(validateJudgment(q('single', 'off'), judge()).note).toBeNull();
    });
  });

  describe('feedback = optional', () => {
    it('trims a note', () => {
      expect(validateJudgment(q('single', 'optional'), judge({ note: '  scarf missing \n' })).note).toBe(
        'scarf missing',
      );
    });
    it('turns whitespace into null', () => {
      expect(validateJudgment(q('single', 'optional'), judge({ note: '   ' })).note).toBeNull();
    });
    it('allows no note on any verdict', () => {
      for (const verdict of ['accept', 'reject', 'skip'] as Verdict[]) {
        expect(validateJudgment(q('single', 'optional'), judge({ verdict })).note).toBeNull();
      }
    });
  });

  describe('feedback = on_reject', () => {
    it('may be submitted empty after a reject', () => {
      expect(validateJudgment(q('single', 'on_reject'), judge({ verdict: 'reject', note: '' })).note).toBeNull();
      expect(validateJudgment(q('single', 'on_reject'), judge({ verdict: 'reject' })).note).toBeNull();
    });
    it('keeps a note when one is given', () => {
      expect(validateJudgment(q('single', 'on_reject'), judge({ verdict: 'reject', note: 'hair' })).note).toBe('hair');
    });
  });

  describe('feedback = required', () => {
    it('demands a note on every verdict, skip included', () => {
      for (const verdict of ['accept', 'reject', 'skip'] as Verdict[]) {
        expect(() => validateJudgment(q('single', 'required'), judge({ verdict }))).toThrow(ValidationError);
        expect(() => validateJudgment(q('single', 'required'), judge({ verdict, note: '  ' }))).toThrow(
          ValidationError,
        );
        expect(validateJudgment(q('single', 'required'), judge({ verdict, note: ' why ' })).note).toBe('why');
      }
    });
    it('demands a note in pair mode too', () => {
      expect(() => validateJudgment(q('pair', 'required'), judge({ verdict: 'b' }))).toThrow(ValidationError);
      expect(validateJudgment(q('pair', 'required'), judge({ verdict: 'b', note: 'B is sharper' })).note).toBe(
        'B is sharper',
      );
    });
  });

  it('checks the closed queue before anything else', () => {
    expect(() => validateJudgment(q('single', 'required', 'closed'), judge({ note: 'x' }))).toThrow(/closed/);
  });
});
