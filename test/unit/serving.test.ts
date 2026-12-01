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
    outro: null,
    mode: 'single',
    feedback: 'optional',
    identity: 'name_email',
    order: 'coverage',
    completion: {},
    options: null,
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
  options: null,
  meta: {},
  items: [],
};

const judge = (over: Partial<JudgeRequest> = {}): JudgeRequest => ({
  card_id: 'c_1',
  verdict: 'accept',
  ...over,
});

describe('allowedVerdicts', () => {
  it('is null for the modes whose verdicts come from the card', () => {
    for (const mode of ['choose', 'select', 'match'] as const) expect(allowedVerdicts(mode)).toBeNull();
  });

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

// ---------------------------------------------------------------------------
// The three modes added by plan-modes §2.3. What is legal is decided by the
// card, not by a constant, so every case below hands one in.
// ---------------------------------------------------------------------------

const EMOTIONS = [
  { id: 'happy', label: 'Happy' },
  { id: 'angry', label: 'Angry' },
  { id: 'smug', label: 'Smug' },
];

const BEATS = [
  { id: 'joke', label: 'A joke' },
  { id: 'taunt', label: 'A taunt' },
];

function matchCard(): { options: null; items: Array<{ ref: string; side: 'left' | 'right' }> } {
  return {
    options: null,
    items: [
      { ref: 'left-1', side: 'left' },
      { ref: 'left-2', side: 'left' },
      { ref: 'right-1', side: 'right' },
      { ref: 'right-2', side: 'right' },
    ],
  };
}

describe('validateJudgment — choose', () => {
  const queue = makeQueue({ mode: 'choose', options: EMOTIONS });
  const card = { options: null, items: [] };

  it('takes one id from the list in force', () => {
    expect(validateJudgment(queue, { card_id: 'c', verdict: 'smug' }, card).verdict).toBe('smug');
  });

  it('names the offending id, and what was allowed', () => {
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: 'sad' }, card)).toThrow(
      /"sad" is not one of this card's options \(expected happy \| angry \| smug\)/,
    );
  });

  it('rejects a list where one answer was asked for', () => {
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: ['happy'] }, card)).toThrow(
      /choose mode takes one option id/,
    );
  });

  it("prefers the card's own list over the queue's", () => {
    const own = { options: [{ id: 'worried', label: 'Worried' }, { id: 'tender', label: 'Tender' }], items: [] };
    expect(validateJudgment(queue, { card_id: 'c', verdict: 'worried' }, own).verdict).toBe('worried');
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: 'happy' }, own)).toThrow(/not one of this card/);
  });

  it('skip is legal and is never an option id', () => {
    expect(validateJudgment(queue, { card_id: 'c', verdict: 'skip' }, card).verdict).toBe('skip');
  });
});

describe('validateJudgment — select', () => {
  const queue = makeQueue({ mode: 'select', options: BEATS });
  const card = { options: null, items: [] };

  it('takes a set of ids, and an empty set for "none of these"', () => {
    expect(validateJudgment(queue, { card_id: 'c', verdict: ['taunt', 'joke'] }, card).verdict).toEqual([
      'taunt',
      'joke',
    ]);
    expect(validateJudgment(queue, { card_id: 'c', verdict: [] }, card).verdict).toEqual([]);
  });

  it('rejects an unknown id, naming it', () => {
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: ['joke', 'lie'] }, card)).toThrow(
      /"lie" is not one of this card's options/,
    );
  });

  it('rejects the same id twice', () => {
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: ['joke', 'joke'] }, card)).toThrow(
      /"joke" appears twice/,
    );
  });

  it('rejects a bare string: the gesture is a set', () => {
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: 'joke' }, card)).toThrow(
      /select mode takes a list of option ids/,
    );
  });
});

describe('validateJudgment — match', () => {
  const queue = makeQueue({ mode: 'match' });

  it('takes pairs over this card, and an empty list', () => {
    const verdict = validateJudgment(
      queue,
      { card_id: 'c', verdict: [['left-1', 'right-2'], ['left-2', 'right-2']] },
      matchCard(),
    ).verdict;
    expect(verdict).toEqual([
      ['left-1', 'right-2'],
      ['left-2', 'right-2'],
    ]);
    expect(validateJudgment(queue, { card_id: 'c', verdict: [] }, matchCard()).verdict).toEqual([]);
  });

  it('a right item may serve several left items', () => {
    expect(
      validateJudgment(
        queue,
        { card_id: 'c', verdict: [['left-1', 'right-1'], ['left-2', 'right-1']] },
        matchCard(),
      ).verdict,
    ).toHaveLength(2);
  });

  it('refuses a right ref on the left, and says which side it is on', () => {
    expect(() =>
      validateJudgment(queue, { card_id: 'c', verdict: [['right-1', 'right-2']] }, matchCard()),
    ).toThrow(/"right-1" is on the right of this card and cannot be placed/);
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: [['left-1', 'left-2']] }, matchCard())).toThrow(
      /"left-2" is on the left of this card and cannot be a target/,
    );
  });

  it('refuses a ref from another card', () => {
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: [['left-9', 'right-1']] }, matchCard())).toThrow(
      /"left-9" is not an item on this card/,
    );
  });

  it('refuses the same left item placed twice', () => {
    expect(() =>
      validateJudgment(
        queue,
        { card_id: 'c', verdict: [['left-1', 'right-1'], ['left-1', 'right-2']] },
        matchCard(),
      ),
    ).toThrow(/"left-1" is placed twice/);
  });
});

describe('feedback across the modes (plan-modes §2.8)', () => {
  it('on_reject requires nothing where there is no reject', () => {
    const queue = makeQueue({ mode: 'choose', feedback: 'on_reject', options: EMOTIONS });
    expect(validateJudgment(queue, { card_id: 'c', verdict: 'happy' }, { options: null, items: [] })).toEqual({
      verdict: 'happy',
      note: null,
    });
  });

  it('required still means every judgment carries a note, skips included', () => {
    const queue = makeQueue({ mode: 'select', feedback: 'required', options: BEATS });
    expect(() => validateJudgment(queue, { card_id: 'c', verdict: [] }, { options: null, items: [] })).toThrow(
      /a note is required/,
    );
  });
});
