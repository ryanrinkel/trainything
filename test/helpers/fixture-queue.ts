/**
 * Deterministic fixtures for the results golden files.
 *
 * Every id, timestamp and sha is fixed: the golden files under test/golden
 * are compared byte for byte, so nothing here may depend on the clock, the
 * filesystem or randomness.
 */
import type {
  CardWithItems,
  Item,
  ItemKind,
  Judgment,
  Mode,
  Option,
  Queue,
  Reviewer,
  Side,
  Verdict,
} from '../../src/core/model.js';

export interface Fixture {
  queue: Queue;
  cards: CardWithItems[];
  judgments: Judgment[];
  reviewers: Reviewer[];
}

const DAY = '2026-09-09';

/** '10:00:00' → '2026-09-09T10:00:00.000Z' */
function at(time: string): string {
  return `${DAY}T${time}.000Z`;
}

/** A stable, sha256-shaped stand-in for card `n`'s blob. */
function sha(n: number): string {
  return n.toString(16).padStart(2, '0').repeat(32);
}

const EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
};

/** What the CLI does with `--out`: relative blobs/ path, null for inline text. */
export function fixtureItemSrc(item: Item): string | null {
  if (item.blob_sha === null) return null;
  return `blobs/${item.blob_sha}${EXT[item.mime ?? ''] ?? ''}`;
}

function imageItem(cardId: string, index: number, ref: string, blobSha: string): Item {
  return {
    id: `i_${ref.replace(/\W/g, '')}`,
    card_id: cardId,
    position: index,
    kind: 'image' as ItemKind,
    ref,
    side: null,
    meta: {},
    blob_sha: blobSha,
    text: null,
    mime: 'image/png',
    width: 64,
    height: 64,
    duration_ms: null,
  };
}

function textItem(cardId: string, index: number, ref: string, text: string): Item {
  return {
    id: `i_${ref.replace(/\W/g, '')}`,
    card_id: cardId,
    position: index,
    kind: 'text' as ItemKind,
    ref,
    side: null,
    meta: {},
    blob_sha: null,
    text,
    mime: null,
    width: null,
    height: null,
    duration_ms: null,
  };
}

function reviewer(queueId: string, id: string, name: string, email: string, seen: string): Reviewer {
  return {
    id,
    queue_id: queueId,
    name,
    email,
    email_hash: `hash_${id}`,
    token_hash: null,
    created_at: at('09:59:00'),
    last_seen_at: at(seen),
  };
}

interface JudgmentSpec {
  card: string;
  reviewer: string;
  verdict: Verdict;
  note?: string;
  time: string;
}

function judgments(specs: JudgmentSpec[], cardIds: Map<string, string>): Judgment[] {
  return specs.map((spec, i) => ({
    id: `j_${String(i + 1).padStart(3, '0')}`,
    card_id: cardIds.get(spec.card) ?? spec.card,
    reviewer_id: spec.reviewer,
    verdict: spec.verdict,
    note: spec.note ?? null,
    ms: 1200 + i * 40,
    created_at: at(spec.time),
  }));
}

/**
 * Single mode. 8 cards, 3 reviewers:
 *   s001–s003 unanimous accept (one accept note on s002)
 *   s004–s005 unanimous reject (one note each)
 *   s006      contested — 1 accept / 1 reject with a note
 *   s007      judged, but only skipped
 *   s008      unjudged
 */
export function singleFixture(): Fixture {
  const queue: Queue = {
    id: 'q_batch07',
    owner_id: 'ow_local',
    project: 'vn-sprites',
    title: 'Batch 07 sprites',
    intro: 'Sprites from batch 07. Reject anything off-model.',
    outro: null,
    mode: 'single',
    feedback: 'on_reject',
    identity: 'name_email',
    order: 'coverage',
    completion: { min_reviews_per_card: 2 },
    options: null,
    prompt: null,
    target: null,
    status: 'closed',
    share_token: null,
    public_url: null,
    created_at: at('09:00:00'),
    closed_at: at('12:00:00'),
  };

  const refs = ['s001', 's002', 's003', 's004', 's005', 's006', 's007', 's008'];
  const cardIds = new Map<string, string>();
  const cards: CardWithItems[] = refs.map((ref, i) => {
    const id = `c_${ref}`;
    cardIds.set(ref, id);
    return {
      id,
      queue_id: queue.id,
      position: i + 1,
      ref,
      prompt: 'Does the hair match the reference?',
      label: null,
      options: null,
      meta: i === 0 ? { pixel_art: true } : {},
      items: [imageItem(id, 1, `${ref}.png`, sha(i + 1))],
    };
  });

  const reviewers: Reviewer[] = [
    // Deliberately not in first-judgment order: buildResults must sort them.
    reviewer(queue.id, 'rv_ana', 'Ana', 'ana@example.com', '10:07:30'),
    reviewer(queue.id, 'rv_bo', 'Bo', 'bo@example.com', '10:12:00'),
    reviewer(queue.id, 'rv_ryan', 'Ryan', 'ryan@example.com', '10:03:00'),
  ];

  const specs: JudgmentSpec[] = [
    { card: 's001', reviewer: 'rv_ryan', verdict: 'accept', time: '10:00:00' },
    { card: 's002', reviewer: 'rv_ryan', verdict: 'accept', time: '10:00:30' },
    { card: 's003', reviewer: 'rv_ryan', verdict: 'accept', time: '10:01:00' },
    { card: 's004', reviewer: 'rv_ryan', verdict: 'reject', note: 'hair went orange again', time: '10:01:30' },
    { card: 's005', reviewer: 'rv_ryan', verdict: 'reject', time: '10:02:00' },
    { card: 's006', reviewer: 'rv_ryan', verdict: 'accept', time: '10:02:30' },
    { card: 's007', reviewer: 'rv_ryan', verdict: 'skip', time: '10:03:00' },

    { card: 's001', reviewer: 'rv_ana', verdict: 'accept', time: '10:05:00' },
    { card: 's002', reviewer: 'rv_ana', verdict: 'accept', note: 'nice pose', time: '10:05:30' },
    { card: 's003', reviewer: 'rv_ana', verdict: 'accept', time: '10:06:00' },
    { card: 's004', reviewer: 'rv_ana', verdict: 'reject', time: '10:06:30' },
    { card: 's005', reviewer: 'rv_ana', verdict: 'reject', note: 'scarf missing', time: '10:07:00' },
    { card: 's006', reviewer: 'rv_ana', verdict: 'reject', note: 'reads as the narrator', time: '10:07:30' },

    { card: 's001', reviewer: 'rv_bo', verdict: 'accept', time: '10:10:00' },
    { card: 's002', reviewer: 'rv_bo', verdict: 'accept', time: '10:10:30' },
    { card: 's003', reviewer: 'rv_bo', verdict: 'accept', time: '10:11:00' },
    { card: 's004', reviewer: 'rv_bo', verdict: 'reject', time: '10:11:30' },
    { card: 's005', reviewer: 'rv_bo', verdict: 'reject', time: '10:12:00' },
  ];

  return { queue, cards, judgments: judgments(specs, cardIds), reviewers };
}

/**
 * Pair mode. 3 cards:
 *   p01 consensus a, n = 3, agreement 0.667
 *   p02 consensus b, n = 1 (plus a skip)
 *   p03 contested, text items, no prompt
 */
export function pairFixture(): Fixture {
  const queue: Queue = {
    id: 'q_pairs',
    owner_id: 'ow_local',
    project: 'vn-sprites',
    title: 'Portrait pairs',
    intro: null,
    outro: null,
    mode: 'pair',
    feedback: 'optional',
    identity: 'name_email',
    order: 'fixed',
    completion: {},
    options: null,
    prompt: null,
    target: null,
    status: 'open',
    share_token: null,
    public_url: null,
    created_at: at('09:30:00'),
    closed_at: null,
  };

  const cardIds = new Map<string, string>();
  const mk = (ref: string, position: number, prompt: string | null, items: (id: string) => Item[]): CardWithItems => {
    const id = `c_${ref}`;
    cardIds.set(ref, id);
    return { id, queue_id: queue.id, position, ref, prompt, label: null, options: null, meta: {}, items: items(id) };
  };

  const cards: CardWithItems[] = [
    mk('p01', 1, 'Which is more on-model?', (id) => [
      imageItem(id, 1, 'p01a.png', sha(17)),
      imageItem(id, 2, 'p01b.png', sha(18)),
    ]),
    mk('p02', 2, 'Which is more on-model?', (id) => [
      imageItem(id, 1, 'p02a.png', sha(19)),
      imageItem(id, 2, 'p02b.png', sha(20)),
    ]),
    mk('p03', 3, null, (id) => [
      textItem(id, 1, 'p03a', 'Ellis leans on the railing and says nothing.'),
      textItem(id, 2, 'p03b', 'Ellis, leaning on the railing, said nothing at all.'),
    ]),
  ];

  const reviewers: Reviewer[] = [
    reviewer(queue.id, 'rv_ryan', 'Ryan', 'ryan@example.com', '11:02:00'),
    reviewer(queue.id, 'rv_ana', 'Ana', 'ana@example.com', '11:06:00'),
    reviewer(queue.id, 'rv_bo', 'Bo', 'bo@example.com', '11:10:00'),
  ];

  const specs: JudgmentSpec[] = [
    { card: 'p01', reviewer: 'rv_ryan', verdict: 'a', time: '11:00:00' },
    { card: 'p02', reviewer: 'rv_ryan', verdict: 'b', time: '11:01:00' },
    { card: 'p03', reviewer: 'rv_ryan', verdict: 'a', time: '11:02:00' },

    { card: 'p01', reviewer: 'rv_ana', verdict: 'a', time: '11:04:00' },
    { card: 'p02', reviewer: 'rv_ana', verdict: 'skip', time: '11:05:00' },
    { card: 'p03', reviewer: 'rv_ana', verdict: 'b', note: 'B reads as the narrator', time: '11:06:00' },

    { card: 'p01', reviewer: 'rv_bo', verdict: 'b', time: '11:10:00' },
  ];

  return { queue, cards, judgments: judgments(specs, cardIds), reviewers };
}

// ---------------------------------------------------------------------------
// The three modes added by plan-modes. Peter Pan shaped, because the demo is
// what these were built for, and a fixture that reads like real data catches
// what {"a": 1} does not.
// ---------------------------------------------------------------------------

const EMOTIONS: Option[] = [
  { id: 'neutral', label: 'Neutral' },
  { id: 'happy', label: 'Happy', hint: 'playful, teasing, delighted' },
  { id: 'smug', label: 'Smug', hint: 'proud, nonchalant' },
  { id: 'angry', label: 'Angry' },
];

const BEATS: Option[] = [
  { id: 'joke', label: 'A joke' },
  { id: 'taunt', label: 'A taunt' },
  { id: 'question', label: 'A question' },
  { id: 'promise', label: 'A promise' },
];

function baseQueue(over: Partial<Queue> & { id: string; title: string; mode: Mode }): Queue {
  return {
    owner_id: 'ow_local',
    project: 'peter-pan',
    intro: null,
    outro: null,
    feedback: 'optional',
    identity: 'name_email',
    order: 'fixed',
    completion: {},
    options: null,
    prompt: null,
    target: null,
    status: 'open',
    share_token: null,
    public_url: null,
    created_at: at('13:00:00'),
    closed_at: null,
    ...over,
  };
}

function sideItem(cardId: string, index: number, ref: string, text: string, side: Side): Item {
  return { ...textItem(cardId, index, ref, text), side };
}

/**
 * choose mode. 4 cards over four emotions:
 *   l01 unanimous happy (3 votes, one note)
 *   l02 plurality smug, 2-1 against angry
 *   l03 contested: 1 happy / 1 angry
 *   l04 judged, but only skipped
 */
export function chooseFixture(): Fixture {
  const queue = baseQueue({
    id: 'q_pan_emotion',
    title: 'What is Peter feeling?',
    mode: 'choose',
    prompt: 'What is Peter feeling here?',
    options: EMOTIONS,
  });

  const cardIds = new Map<string, string>();
  const lines: Array<[ref: string, text: string, label: string | null]> = [
    ['l01', '"Second to the right, and straight on till morning."', null],
    ['l02', '"I\'m youth, I\'m joy, I\'m a little bird that has broken out of the egg."', null],
    ['l03', '"To die will be an awfully big adventure."', null],
    ['l04', '"I forget them after I kill them."', null],
  ];
  const cards: CardWithItems[] = lines.map(([ref, text, label], i) => {
    const id = `c_${ref}`;
    cardIds.set(ref, id);
    return {
      id,
      queue_id: queue.id,
      position: i + 1,
      ref,
      prompt: null,
      label,
      // l03 overrides the queue's list: a card may bring its own.
      options: ref === 'l03' ? [...EMOTIONS, { id: 'worried', label: 'Worried' }] : null,
      meta: { narrative_order: i + 1 },
      items: [textItem(id, 1, ref, text)],
    };
  });

  const reviewers: Reviewer[] = [
    reviewer(queue.id, 'rv_ryan', 'Ryan', 'ryan@example.com', '13:06:00'),
    reviewer(queue.id, 'rv_ana', 'Ana', 'ana@example.com', '13:08:00'),
    reviewer(queue.id, 'rv_bo', 'Bo', 'bo@example.com', '13:10:00'),
  ];

  const specs: JudgmentSpec[] = [
    { card: 'l01', reviewer: 'rv_ryan', verdict: 'happy', time: '13:00:00' },
    { card: 'l02', reviewer: 'rv_ryan', verdict: 'smug', note: 'pure swagger', time: '13:01:00' },
    { card: 'l03', reviewer: 'rv_ryan', verdict: 'happy', time: '13:02:00' },
    { card: 'l04', reviewer: 'rv_ryan', verdict: 'skip', time: '13:03:00' },

    { card: 'l01', reviewer: 'rv_ana', verdict: 'happy', note: 'reads as delight', time: '13:06:00' },
    { card: 'l02', reviewer: 'rv_ana', verdict: 'smug', time: '13:07:00' },
    { card: 'l03', reviewer: 'rv_ana', verdict: 'angry', note: 'defiant, not happy', time: '13:08:00' },
    { card: 'l04', reviewer: 'rv_ana', verdict: 'skip', time: '13:08:30' },

    { card: 'l01', reviewer: 'rv_bo', verdict: 'happy', time: '13:10:00' },
    { card: 'l02', reviewer: 'rv_bo', verdict: 'angry', time: '13:11:00' },
  ];

  return { queue, cards, judgments: judgments(specs, cardIds), reviewers };
}

/**
 * select mode. 3 cards over four beats:
 *   b01 joke + taunt agreed by 2 of 2
 *   b02 "none of these" from one reviewer, a taunt from the other — taunt sits
 *       at exactly half, which is what contested means for a tag
 *   b03 one reviewer only
 */
export function selectFixture(): Fixture {
  const queue = baseQueue({
    id: 'q_pan_beats',
    title: 'What is Peter doing?',
    mode: 'select',
    prompt: 'What is Peter doing here? Pick any that apply.',
    options: BEATS,
  });

  const cardIds = new Map<string, string>();
  const lines: Array<[ref: string, text: string]> = [
    ['b01', '"Old, alone, done for."'],
    ['b02', '"I taught you to fight and to fly. What more could there be?"'],
    ['b03', '"I shall come back for you."'],
  ];
  const cards: CardWithItems[] = lines.map(([ref, text], i) => {
    const id = `c_${ref}`;
    cardIds.set(ref, id);
    return {
      id,
      queue_id: queue.id,
      position: i + 1,
      ref,
      prompt: null,
      label: null,
      options: null,
      meta: {},
      items: [textItem(id, 1, ref, text)],
    };
  });

  const reviewers: Reviewer[] = [
    reviewer(queue.id, 'rv_ryan', 'Ryan', 'ryan@example.com', '14:02:00'),
    reviewer(queue.id, 'rv_ana', 'Ana', 'ana@example.com', '14:06:00'),
  ];

  const specs: JudgmentSpec[] = [
    { card: 'b01', reviewer: 'rv_ryan', verdict: ['taunt', 'joke'], note: 'both at once', time: '14:00:00' },
    { card: 'b02', reviewer: 'rv_ryan', verdict: ['taunt', 'question'], time: '14:01:00' },
    { card: 'b03', reviewer: 'rv_ryan', verdict: ['promise'], time: '14:02:00' },

    { card: 'b01', reviewer: 'rv_ana', verdict: ['joke', 'taunt'], time: '14:05:00' },
    { card: 'b02', reviewer: 'rv_ana', verdict: [], note: 'none of these, really', time: '14:06:00' },
  ];

  return { queue, cards, judgments: judgments(specs, cardIds), reviewers };
}

/**
 * match mode. 2 cards, three lines against three speakers:
 *   m01 two reviewers, agreeing on two of three placements and splitting the third
 *   m02 one reviewer who left one line unplaced
 */
export function matchFixture(): Fixture {
  const queue = baseQueue({
    id: 'q_pan_whosaid',
    title: 'Who said which line?',
    mode: 'match',
    prompt: 'Who said each of these?',
  });

  const cardIds = new Map<string, string>();
  const scenes: Array<[ref: string, lines: string[], cast: string[]]> = [
    [
      'm01',
      ['"Second to the right, and straight on till morning."', '"Boy, why are you crying?"', '"Pan, who and what art thou?"'],
      ['Peter', 'Wendy', 'Hook'],
    ],
    [
      'm02',
      ['"I do believe in fairies, I do!"', '"You mustn\'t touch me. No one must ever touch me."'],
      ['Peter', 'Wendy'],
    ],
  ];
  const cards: CardWithItems[] = scenes.map(([ref, lines, cast], i) => {
    const id = `c_${ref}`;
    cardIds.set(ref, id);
    const items: Item[] = [
      ...lines.map((text, n) => sideItem(id, n + 1, `left-${n + 1}`, text, 'left')),
      ...cast.map((name, n) => sideItem(id, lines.length + n + 1, `right-${n + 1}`, name, 'right')),
    ];
    return {
      id,
      queue_id: queue.id,
      position: i + 1,
      ref,
      prompt: null,
      label: null,
      options: null,
      meta: {},
      items,
    };
  });

  const reviewers: Reviewer[] = [
    reviewer(queue.id, 'rv_ryan', 'Ryan', 'ryan@example.com', '15:01:00'),
    reviewer(queue.id, 'rv_ana', 'Ana', 'ana@example.com', '15:05:00'),
  ];

  const specs: JudgmentSpec[] = [
    {
      card: 'm01',
      reviewer: 'rv_ryan',
      verdict: [
        ['left-1', 'right-1'],
        ['left-2', 'right-2'],
        ['left-3', 'right-3'],
      ],
      time: '15:00:00',
    },
    { card: 'm02', reviewer: 'rv_ryan', verdict: [['left-1', 'right-2']], note: 'the second one is Peter, surely', time: '15:01:00' },

    {
      card: 'm01',
      reviewer: 'rv_ana',
      verdict: [
        ['left-1', 'right-1'],
        ['left-2', 'right-2'],
        ['left-3', 'right-1'],
      ],
      time: '15:05:00',
    },
  ];

  return { queue, cards, judgments: judgments(specs, cardIds), reviewers };
}
